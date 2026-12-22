//! The audio controller: one thread that owns the running [`Duplex`].
//!
//! cpal's streams must stay on the thread that opened them, so the commands do not touch the
//! audio themselves: they send a [`Request`] to the controller and wait for its reply. Between
//! requests the controller sends the meters and what analyzer nodes hear (30 times a second) and
//! the latency figures (once a second) to the webview, flushes parameter changes the audio thread could not take yet and
//! collects measurement results. When the driver asks to be restarted (an ASIO driver does
//! after its buffer size was changed in its control panel), it opens the devices again with
//! the same request and tells the webview what runs now.

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

use klirr_dsp::{CustomIr, Param, Rhythm};
use klirr_native::duplex::Stats;
use klirr_native::host::{Duplex, MeasureError, Options};
use klirr_native::probe::Failure;
use klirr_native::{devices, setup};
use klirr_rig::{Description, ModelStore, Recording, Rig, RigControl};
use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel, InvokeResponseBody};

use crate::log;

/// How often meters are sent while audio runs.
const METER_PERIOD: Duration = Duration::from_millis(33);
/// How often the latency figures are sent while audio runs.
const STATUS_PERIOD: Duration = Duration::from_secs(1);
/// Sample rate custom IRs are checked at while no audio runs (they are prepared again, at
/// the real rate, when audio starts).
const CHECK_RATE: f32 = 48_000.0;

/// What the webview asks for when it engages the amp.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartRequest {
    /// Host id (see [`klirr_native::devices::hosts`]); empty for the default host.
    pub host: String,
    /// Input device name; empty for the default input.
    pub input: String,
    /// Output device name; empty for the default output.
    pub output: String,
    /// Input channel, from 0.
    pub channel: usize,
    /// Buffer size to ask the driver for, in frames; None for the driver's own.
    #[serde(default)]
    pub buffer: Option<u32>,
    /// Sample rate to ask for, in Hz; None for the device's own. Only where the rate is
    /// Klirr's to choose (WASAPI exclusive): on ASIO it would change the interface's rate for
    /// every program.
    #[serde(default)]
    pub rate: Option<u32>,
    /// Every parameter, by index.
    pub params: Vec<f32>,
}

/// What was opened.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Started {
    host: String,
    input: String,
    output: String,
    sample_rate: u32,
    input_channels: u16,
    /// Buffer sizes the backend reports, in frames.
    input_buffer: Option<u32>,
    output_buffer: Option<u32>,
    /// The buffer size that was asked for (None: the driver's own).
    requested_buffer: Option<u32>,
    /// Why the requested size or rate was not used, if the devices would not open with them
    /// and opened with the driver's own instead.
    buffer_refused: Option<String>,
    /// The sample rate that was asked for (None: the device's own).
    requested_rate: Option<u32>,
    /// The engine's own latency, in samples.
    engine_latency: usize,
}

/// Controller → webview, while audio runs.
#[derive(Clone, Debug, Serialize)]
#[serde(
    tag = "type",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum Event {
    /// Levels since the last meters, linear peaks, and the tuner's reading.
    Meters {
        input_peak: f32,
        output_peak: f32,
        gate_open: bool,
        limiter_db: f32,
        /// The tuner's pitch in Hz; 0 while it is off or hears no clear note.
        pitch_hz: f32,
        pitch_clarity: f32,
        /// Where in the bar the metronome is, in beats from 1 on; 0 while it is off.
        beat: f32,
    },
    /// Latency as the backend reports it, and the dropouts since audio started.
    Status {
        input_ms: f64,
        output_ms: f64,
        engine_ms: f64,
        dropouts: u32,
        added_ms: f64,
    },
    /// The backend reported an error (often: the device was unplugged).
    DeviceError,
    /// The driver asked for a restart and the devices were opened again: what runs now.
    Restarted { started: Started },
    /// The driver asked for a restart, and the devices would not open again: audio stopped.
    RestartFailed { message: String },
}

/// The result of a loopback measurement, shaped like the web app's `Measurement`.
#[derive(Clone, Debug, Serialize)]
#[serde(untagged, rename_all_fields = "camelCase")]
pub enum MeasureReply {
    /// A figure.
    Done {
        ok: bool,
        round_trip_ms: f64,
        total_ms: f64,
        hits: usize,
    },
    /// No figure, and why.
    Failed { ok: bool, reason: &'static str },
}

impl MeasureReply {
    fn failed(reason: &'static str) -> Self {
        Self::Failed { ok: false, reason }
    }
}

/// What analyzer nodes hear, as raw bytes (see [`Rig::take_taps`]).
pub type Taps = Channel<InvokeResponseBody>;

type Reply<T> = mpsc::Sender<T>;

enum Request {
    Start(
        Box<StartRequest>,
        Channel<Event>,
        Taps,
        Reply<Result<Started, String>>,
    ),
    Stop(Reply<()>),
    Params(Vec<(Param, f32)>),
    /// The key cabinets have for it, the samples and their rate.
    Ir(String, Vec<f32>, f32, Reply<Result<(), String>>),
    /// The key sample players have for it, and the recording.
    Recording(String, Recording, Reply<Result<(), String>>),
    Measure(Reply<MeasureReply>),
    TestTone(bool),
    Tuner {
        on: bool,
        mute: bool,
    },
    Metronome {
        on: bool,
        rhythm: Rhythm,
    },
    Topology(String, Reply<Result<(), String>>),
    Node(NodeChange),
    /// Node ids, action.
    NodeAction(Vec<String>, String),
    HardwareSetup(Option<String>, Option<String>, Reply<Result<(), String>>),
}

/// A change to one node of the rig graph.
#[derive(Clone, Debug)]
pub enum NodeChange {
    /// Node id, parameter name, value.
    Param(String, String, f32),
    /// Node id, bypassed.
    Bypass(String, bool),
}

/// The handle the commands use: sends requests to the controller thread.
pub struct Audio {
    requests: mpsc::Sender<Request>,
    models: ModelStore,
}

impl Audio {
    /// Starts the controller thread.
    pub fn spawn() -> Self {
        let (requests, rx) = mpsc::channel();
        let models = ModelStore::default();
        let controller = Controller {
            models: models.clone(),
            ..Controller::default()
        };
        std::thread::Builder::new()
            .name("klirr-audio-control".to_owned())
            .spawn(move || controller.run(&rx))
            .expect("could not start the audio controller thread");
        Self { requests, models }
    }

    /// The NAM models that rig graphs set from now on can use.
    pub fn models(&self) -> &ModelStore {
        &self.models
    }

    fn call<T>(&self, request: impl FnOnce(Reply<T>) -> Request) -> Result<T, String> {
        let (tx, rx) = mpsc::channel();
        self.requests
            .send(request(tx))
            .map_err(|_| "the audio controller has stopped")?;
        rx.recv()
            .map_err(|_| "the audio controller has stopped".to_owned())
    }

    /// Opens the devices and starts the amp; stops what ran before.
    pub fn start(
        &self,
        request: StartRequest,
        events: Channel<Event>,
        taps: Taps,
    ) -> Result<Started, String> {
        self.call(|reply| Request::Start(Box::new(request), events, taps, reply))?
    }

    /// Stops the amp.
    pub fn stop(&self) -> Result<(), String> {
        self.call(Request::Stop)
    }

    /// Sets parameters (kept for the next start as well).
    pub fn set_params(&self, changes: Vec<(Param, f32)>) -> Result<(), String> {
        self.requests
            .send(Request::Params(changes))
            .map_err(|_| "the audio controller has stopped".to_owned())
    }

    /// Loads a custom IR (mono samples at `rate`) for the cabinets whose setting is `key`, now if
    /// audio runs and on every start.
    pub fn load_ir(&self, key: String, samples: Vec<f32>, rate: f32) -> Result<(), String> {
        self.call(|reply| Request::Ir(key, samples, rate, reply))?
    }

    /// Loads a recording for the sample players whose setting is `key`, now if audio runs and on
    /// every start.
    pub fn load_recording(&self, key: String, recording: Recording) -> Result<(), String> {
        self.call(|reply| Request::Recording(key, recording, reply))?
    }

    /// Runs a loopback measurement. Takes one to three seconds.
    pub fn measure(&self) -> Result<MeasureReply, String> {
        self.call(Request::Measure)
    }

    /// Fades the test tone in or out while audio runs (it is off after every start).
    pub fn test_tone(&self, on: bool) -> Result<(), String> {
        self.requests
            .send(Request::TestTone(on))
            .map_err(|_| "the audio controller has stopped".to_owned())
    }

    /// Switches the tuner, now if audio runs and on every start, until it is switched off.
    pub fn tuner(&self, on: bool, mute: bool) -> Result<(), String> {
        self.requests
            .send(Request::Tuner { on, mute })
            .map_err(|_| "the audio controller has stopped".to_owned())
    }

    /// Starts, changes or stops the metronome, now if audio runs and on every start.
    pub fn metronome(&self, on: bool, rhythm: Rhythm) -> Result<(), String> {
        self.requests
            .send(Request::Metronome { on, rhythm })
            .map_err(|_| "the audio controller has stopped".to_owned())
    }

    /// Replaces the rig graph with a JSON description (see `klirr_graph::Description`), now
    /// if audio runs and on every start.
    pub fn set_topology(&self, json: String) -> Result<(), String> {
        self.call(|reply| Request::Topology(json, reply))?
    }

    /// Changes a node's parameter or bypass, now if audio runs and on every start.
    pub fn change_node(&self, change: NodeChange) -> Result<(), String> {
        self.requests
            .send(Request::Node(change))
            .map_err(|_| "the audio controller has stopped".to_owned())
    }

    /// Has nodes do an action, such as a looper's `press`, if audio runs: one right after the other,
    /// so that the audio thread gets them together.
    pub fn node_action(&self, nodes: Vec<String>, action: String) -> Result<(), String> {
        self.requests
            .send(Request::NodeAction(nodes, action))
            .map_err(|_| "the audio controller has stopped".to_owned())
    }

    /// Opens the hardware setup of `host` for `output` (None: the defaults): the ASIO
    /// driver's control panel, or the system's audio settings. An ASIO panel may only return
    /// once the user closes it.
    pub fn hardware_setup(
        &self,
        host: Option<String>,
        output: Option<String>,
    ) -> Result<(), String> {
        self.call(|reply| Request::HardwareSetup(host, output, reply))?
    }
}

/// The amp while audio runs.
struct Running {
    duplex: Duplex,
    events: Channel<Event>,
    taps: Taps,
    /// What was asked for, to open the same again when the driver asks for a restart.
    request: StartRequest,
    /// Whether the test tone is on.
    tone: bool,
    /// The tone command did not fit in the queue yet.
    tone_unsent: bool,
    /// Reset requests already handled (or there before audio settled).
    resets_seen: u32,
    /// The margin between the streams at start; what it grew by since is added latency.
    initial_margin: u32,
    /// Underruns while the streams found their rhythm, which are not dropouts. Taken at the
    /// first status, a second after start.
    startup_underruns: Option<u32>,
    backend_errors: u32,
    /// The dropout count last logged.
    logged_dropouts: u32,
    measurement: Option<Reply<MeasureReply>>,
    last_meters: Instant,
    last_status: Instant,
}

#[derive(Default)]
struct Controller {
    running: Option<Running>,
    /// Every parameter's latest value, for the next start.
    params: Vec<(Param, f32)>,
    /// Parameters the audio thread has not taken yet.
    unsent: Vec<(Param, f32)>,
    /// The custom IRs and their sample rates by key, for the next start.
    irs: HashMap<String, (Vec<f32>, f32)>,
    /// The recordings for sample players by key, for the next start.
    recordings: HashMap<String, Arc<Recording>>,
    /// Whether the tuner is on, and whether it mutes the amp.
    tuner: (bool, bool),
    /// The tuner command did not fit in the queue yet.
    tuner_unsent: bool,
    /// Whether the metronome runs, and what it plays.
    metronome: (bool, Rhythm),
    /// The metronome command did not fit in the queue yet.
    metronome_unsent: bool,
    /// The rig graph, if one was set (otherwise the default rig), with the node changes
    /// made since, for the next start.
    topology: Option<Description>,
    /// Node changes the audio thread has not taken yet.
    unsent_nodes: Vec<NodeChange>,
    /// The NAM models for rig graphs (see [`Audio::models`]).
    models: ModelStore,
}

impl Controller {
    fn run(mut self, requests: &mpsc::Receiver<Request>) {
        loop {
            match requests.recv_timeout(METER_PERIOD) {
                Ok(request) => self.handle(request),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
            self.tick();
        }
        self.stop();
    }

    fn handle(&mut self, request: Request) {
        match request {
            Request::Start(request, events, taps, reply) => {
                log::info(format!("start: {}", describe_request(&request)));
                let result = self.start(&request, events, taps);
                log_started(&result);
                let _ = reply.send(result);
            }
            Request::Stop(reply) => {
                if self.running.is_some() {
                    log::info("stop");
                }
                self.stop();
                let _ = reply.send(());
            }
            Request::Params(changes) => {
                for (param, value) in changes {
                    remember(&mut self.params, param, value);
                    remember(&mut self.unsent, param, value);
                }
            }
            Request::Ir(key, samples, rate, reply) => {
                let result = match &mut self.running {
                    Some(r) => r
                        .duplex
                        .load_ir(&key, &samples, rate)
                        .map_err(|e| e.to_string()),
                    None => CustomIr::new(&samples, rate, CHECK_RATE)
                        .map(drop)
                        .map_err(|e| e.to_string()),
                };
                match &result {
                    Ok(()) => log::info(format!(
                        "IR {key:?} loaded: {} samples at {rate} Hz",
                        samples.len()
                    )),
                    Err(e) => log::error(format!("IR refused: {e}")),
                }
                if result.is_ok() {
                    self.irs.insert(key, (samples, rate));
                }
                let _ = reply.send(result);
            }
            Request::Recording(key, recording, reply) => {
                log::info(format!("recording {key:?} loaded: {recording:?}"));
                let recording = Arc::new(recording);
                self.recordings.insert(key.clone(), recording.clone());
                let result = match &mut self.running {
                    Some(r) => r
                        .duplex
                        .load_recording(&key, recording)
                        .map_err(|e| e.to_string()),
                    None => Ok(()),
                };
                let _ = reply.send(result);
            }
            Request::TestTone(on) => {
                if let Some(r) = &mut self.running {
                    r.tone = on;
                    // A full command queue only means the audio thread is behind; the next
                    // tick sends it again.
                    r.tone_unsent = !r.duplex.set_test_tone(on);
                }
            }
            Request::Tuner { on, mute } => {
                self.tuner = (on, mute);
                self.tuner_unsent = match &mut self.running {
                    Some(r) => !r.duplex.set_tuner(on, mute),
                    None => false, // set up with the engine on the next start
                };
            }
            Request::Metronome { on, rhythm } => {
                self.metronome = (on, rhythm);
                self.metronome_unsent = match &mut self.running {
                    Some(r) => !r.duplex.set_metronome(on, rhythm),
                    None => false,
                };
            }
            Request::Topology(json, reply) => {
                let result = self.set_topology(&json);
                match &result {
                    Ok(()) => log::info("rig graph set"),
                    Err(e) => log::error(format!("rig graph refused: {e}")),
                }
                let _ = reply.send(result);
            }
            Request::Node(change) => {
                let description = self
                    .topology
                    .get_or_insert_with(klirr_rig::default_description);
                record(description, &change);
                if let Some(r) = &mut self.running
                    && send_node(&mut r.duplex, &change) == Some(false)
                {
                    self.unsent_nodes.push(change);
                }
            }
            Request::NodeAction(nodes, action) => {
                // One that does not get through is not sent later, when it would surprise.
                if let Some(r) = &mut self.running {
                    for node in &nodes {
                        r.duplex.node_action(node, &action);
                    }
                }
            }
            Request::HardwareSetup(host, output, reply) => {
                let running = self.running.as_ref().map(|r| &r.duplex);
                let result = setup::open(host.as_deref(), output.as_deref(), running)
                    .map_err(|e| e.to_string());
                match &result {
                    Ok(()) => log::info(format!("hardware setup opened for {host:?}")),
                    Err(e) => log::error(format!("hardware setup for {host:?}: {e}")),
                }
                let _ = reply.send(result);
            }
            Request::Measure(reply) => match &mut self.running {
                Some(r) => {
                    if r.duplex.start_measure().is_ok() {
                        // A measurement already running starts over; its caller hears "stopped".
                        if let Some(old) = r.measurement.replace(reply) {
                            let _ = old.send(MeasureReply::failed("stopped"));
                        }
                    } else {
                        let _ = reply.send(MeasureReply::failed("stopped"));
                    }
                }
                None => {
                    let _ = reply.send(MeasureReply::failed("stopped"));
                }
            },
        }
    }

    fn start(
        &mut self,
        request: &StartRequest,
        events: Channel<Event>,
        taps: Taps,
    ) -> Result<Started, String> {
        self.stop();
        for (index, &value) in request.params.iter().enumerate() {
            if let Some(param) = u32::try_from(index).ok().and_then(Param::from_index) {
                remember(&mut self.params, param, value);
            }
        }
        self.unsent.clear();
        let non_empty = |s: &str| (!s.is_empty()).then(|| s.to_owned());
        let requested_buffer = request.buffer.filter(|&frames| frames > 0);
        // Never on a host where the rate belongs to every program.
        let requested_rate = request
            .rate
            .filter(|&rate| rate > 0 && devices::chooses_rate(non_empty(&request.host).as_deref()));
        let mut options = Options {
            host: non_empty(&request.host),
            input: non_empty(&request.input),
            output: non_empty(&request.output),
            channel: request.channel,
            buffer: requested_buffer,
            rate: requested_rate,
            ..Options::default()
        };
        self.tuner_unsent = false;
        self.metronome_unsent = false;
        let params = &self.params;
        let irs = &self.irs;
        let recordings = &self.recordings;
        let (tuner_on, tuner_mute) = self.tuner;
        let (metronome_on, rhythm) = self.metronome;
        let topology = &self.topology;
        let models = &self.models;
        let setup = |engine: &mut Rig, control: &mut RigControl| {
            // First the parameters of the default rig: a graph of its own brings its nodes'
            // values along, which count.
            for &(param, value) in params {
                engine.set_param(param, value);
            }
            control.models().add_all(models);
            for (key, recording) in recordings {
                engine.load_recording(control, key, recording.clone());
            }
            if let Some(description) = topology {
                // Checked when it was set.
                if let Ok(patch) = control.compile(description) {
                    engine.install(patch);
                }
            }
            engine.set_tuner(tuner_on, tuner_mute);
            engine.set_metronome(metronome_on, rhythm);
            for (key, (samples, rate)) in irs {
                // Checked when it was loaded; it can only fail for a broken sample rate.
                let _ = engine.load_custom_ir(control, key, samples, *rate);
            }
        };
        let mut buffer_refused = None;
        let duplex = match Duplex::open(&options, setup) {
            Ok(duplex) => duplex,
            // The driver would not take the size or rate: open with its own rather than not
            // at all. If that fails too, the first error is the one to show.
            Err(e) if requested_buffer.is_some() || requested_rate.is_some() => {
                options.buffer = None;
                options.rate = None;
                let duplex = Duplex::open(&options, setup).map_err(|_| e.to_string())?;
                buffer_refused = Some(e.to_string());
                duplex
            }
            Err(e) => return Err(e.to_string()),
        };

        let i = &duplex.info;
        let started = Started {
            host: i.host.to_owned(),
            input: i.input.clone(),
            output: i.output.clone(),
            sample_rate: i.sample_rate,
            input_channels: i.input_channels,
            input_buffer: i.input_buffer,
            output_buffer: i.output_buffer,
            requested_buffer,
            buffer_refused,
            requested_rate,
            engine_latency: i.engine_latency,
        };
        let now = Instant::now();
        self.running = Some(Running {
            initial_margin: duplex.stats.margin_frames.load(Ordering::Relaxed),
            resets_seen: duplex.stats.reset_requests.load(Ordering::Relaxed),
            duplex,
            events,
            taps,
            request: request.clone(),
            tone: false,
            tone_unsent: false,
            startup_underruns: None,
            backend_errors: 0,
            logged_dropouts: 0,
            measurement: None,
            last_meters: now,
            last_status: now,
        });
        Ok(started)
    }

    /// Checks a graph description and remembers it; while audio runs, the rig switches to it.
    fn set_topology(&mut self, json: &str) -> Result<(), String> {
        let description = Description::from_json(json).map_err(|e| e.to_string())?;
        match &mut self.running {
            Some(r) => {
                r.duplex.models().add_all(&self.models);
                r.duplex.set_topology(json).map_err(|e| e.to_string())?;
            }
            None => {
                let mut control = RigControl::new(CHECK_RATE);
                control.models().add_all(&self.models);
                control.compile(&description).map_err(|e| e.to_string())?;
            }
        }
        // Changes made to the old graph's nodes do not carry over.
        self.unsent_nodes.clear();
        self.topology = Some(description);
        Ok(())
    }

    fn stop(&mut self) {
        if let Some(reply) = self.running.take().and_then(|r| r.measurement) {
            let _ = reply.send(MeasureReply::failed("stopped"));
        }
    }

    /// Opens the devices again with what ran, because the driver asked for it (its buffer
    /// size or sample rate changed). The test tone stays as it was.
    fn restart(&mut self) {
        let Some(old) = self.running.take() else {
            return;
        };
        if let Some(reply) = old.measurement {
            let _ = reply.send(MeasureReply::failed("stopped"));
        }
        let Running {
            duplex,
            events,
            taps,
            request,
            tone,
            ..
        } = old;
        // The old streams close before the driver is opened again.
        drop(duplex);
        log::info("the driver asked for a restart");
        let result = self.start(&request, events.clone(), taps);
        log_started(&result);
        match result {
            Ok(started) => {
                if let Some(r) = &mut self.running {
                    r.tone = tone;
                    r.tone_unsent = tone;
                }
                let _ = events.send(Event::Restarted { started });
            }
            Err(message) => {
                let _ = events.send(Event::RestartFailed { message });
            }
        }
    }

    fn tick(&mut self) {
        // An ASIO control panel opened on this thread without waiting for it to close.
        setup::pump_messages();
        let Some(r) = &mut self.running else {
            return;
        };
        if r.duplex.stats.reset_requests.load(Ordering::Relaxed) > r.resets_seen {
            self.restart();
            return;
        }
        self.unsent
            .retain(|&(param, value)| !r.duplex.set_param(param, value));
        self.unsent_nodes
            .retain(|change| send_node(&mut r.duplex, change) == Some(false));
        if r.tone_unsent {
            r.tone_unsent = !r.duplex.set_test_tone(r.tone);
        }
        if self.tuner_unsent {
            let (on, mute) = self.tuner;
            self.tuner_unsent = !r.duplex.set_tuner(on, mute);
        }
        if self.metronome_unsent {
            let (on, rhythm) = self.metronome;
            self.metronome_unsent = !r.duplex.set_metronome(on, rhythm);
        }

        if let Some(result) = r.duplex.poll_measure() {
            let reply = match result {
                Ok(m) => MeasureReply::Done {
                    ok: true,
                    round_trip_ms: m.round_trip_ms,
                    total_ms: m.total_ms,
                    hits: m.hits,
                },
                Err(MeasureError::Failed(Failure::NoSignal)) => MeasureReply::failed("no-signal"),
                Err(MeasureError::Failed(Failure::Noisy)) => MeasureReply::failed("noisy"),
                Err(MeasureError::Failed(Failure::Inconsistent)) => {
                    MeasureReply::failed("inconsistent")
                }
                Err(MeasureError::Stalled) => MeasureReply::failed("stopped"),
            };
            log::info(format!("measurement: {reply:?}"));
            if let Some(tx) = r.measurement.take() {
                let _ = tx.send(reply);
            }
        }

        let stats = r.duplex.stats.clone();
        let now = Instant::now();
        if now - r.last_meters >= METER_PERIOD {
            r.last_meters = now;
            let _ = r.events.send(Event::Meters {
                input_peak: Stats::take(&stats.input_peak),
                output_peak: Stats::take(&stats.output_peak),
                gate_open: stats.gate_open.load(Ordering::Relaxed),
                limiter_db: Stats::take(&stats.limiter_db),
                pitch_hz: f32::from_bits(stats.pitch_hz.load(Ordering::Relaxed)),
                pitch_clarity: f32::from_bits(stats.pitch_clarity.load(Ordering::Relaxed)),
                beat: f32::from_bits(stats.beat.load(Ordering::Relaxed)),
            });
            let taps = r.duplex.take_taps();
            if !taps.is_empty() {
                let _ = r.taps.send(InvokeResponseBody::Raw(taps));
            }
        }
        if now - r.last_status >= STATUS_PERIOD {
            r.last_status = now;
            r.startup_underruns
                .get_or_insert_with(|| stats.underruns.load(Ordering::Relaxed));
            let status = status(r);
            if let Event::Status {
                dropouts, added_ms, ..
            } = status
                && dropouts != r.logged_dropouts
            {
                r.logged_dropouts = dropouts;
                log::info(format!(
                    "dropouts: {dropouts} since start, {added_ms:.1} ms added"
                ));
            }
            let _ = r.events.send(status);
        }
        let errors = stats.backend_errors.load(Ordering::Relaxed);
        if errors > r.backend_errors {
            // Once per run: a flaky device would otherwise repeat it every tick.
            if r.backend_errors == 0 {
                log::error("the audio device reported an error (unplugged?)");
                let _ = r.events.send(Event::DeviceError);
            }
            r.backend_errors = errors;
        }
    }
}

/// What a start asks for, for the log (without the parameters).
fn describe_request(r: &StartRequest) -> String {
    let or_default = |s: &str| {
        if s.is_empty() {
            "default".to_owned()
        } else {
            format!("{s:?}")
        }
    };
    format!(
        "host {}, input {}, output {}, channel {}, buffer {:?}, rate {:?}",
        or_default(&r.host),
        or_default(&r.input),
        or_default(&r.output),
        r.channel + 1,
        r.buffer,
        r.rate
    )
}

fn log_started(result: &Result<Started, String>) {
    match result {
        Ok(s) => log::info(format!(
            "running: {} | in {:?} ({} ch) | out {:?} | {} Hz | buffer in {:?} out {:?} (asked {:?}) | engine {} samples{}",
            s.host,
            s.input,
            s.input_channels,
            s.output,
            s.sample_rate,
            s.input_buffer,
            s.output_buffer,
            s.requested_buffer,
            s.engine_latency,
            s.buffer_refused
                .as_ref()
                .map(|e| format!(" | refused: {e}"))
                .unwrap_or_default()
        )),
        Err(e) => log::error(format!("could not start: {e}")),
    }
}

/// The latency figures of a running amp.
fn status(r: &Running) -> Event {
    let stats = &r.duplex.stats;
    let rate = f64::from(r.duplex.info.sample_rate);
    let frames_ms = |frames: f64| frames / rate * 1000.0;
    let us_ms =
        |cell: &std::sync::atomic::AtomicU32| f64::from(cell.load(Ordering::Relaxed)) / 1000.0;
    let margin = stats.margin_frames.load(Ordering::Relaxed);
    Event::Status {
        // The input waits in the ring between the streams before the engine takes it.
        input_ms: us_ms(&stats.input_delay_us)
            + frames_ms(f64::from(stats.slack_frames.load(Ordering::Relaxed))),
        output_ms: us_ms(&stats.output_delay_us),
        engine_ms: frames_ms(f64::from(stats.engine_latency.load(Ordering::Relaxed))),
        dropouts: stats
            .underruns
            .load(Ordering::Relaxed)
            .saturating_sub(r.startup_underruns.unwrap_or(0)),
        added_ms: frames_ms(f64::from(margin.saturating_sub(r.initial_margin))),
    }
}

/// Writes a node change into the remembered graph.
fn record(description: &mut Description, change: &NodeChange) {
    match change {
        NodeChange::Param(id, name, value) => {
            if let Some(node) = description.node_mut(id) {
                node.params.insert(name.clone(), f64::from(*value));
            }
        }
        NodeChange::Bypass(id, bypass) => {
            if let Some(node) = description.node_mut(id) {
                node.bypass = *bypass;
            }
        }
    }
}

/// Sends a node change to the running rig: None if the node or parameter does not exist,
/// Some(false) if the queue is full (try again).
fn send_node(duplex: &mut Duplex, change: &NodeChange) -> Option<bool> {
    match change {
        NodeChange::Param(id, name, value) => duplex.set_node_param(id, name, *value),
        NodeChange::Bypass(id, bypass) => duplex.set_node_bypass(id, *bypass),
    }
}

/// Sets `param` to `value` in `list`, adding it if it is not there.
fn remember(list: &mut Vec<(Param, f32)>, param: Param, value: f32) {
    match list.iter_mut().find(|(p, _)| *p == param) {
        Some(entry) => entry.1 = value,
        None => list.push((param, value)),
    }
}
