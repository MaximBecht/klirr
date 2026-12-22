//! The audio side of the native host: joins an input stream and an output stream into one
//! processing path.
//!
//! cpal opens input and output as two streams with their own callbacks. The input callback
//! pushes the selected channel into a lock-free ring; the output callback pulls from it, runs
//! the rig, which plays in stereo, and writes every output channel (see [`device_sample`]). The
//! ring is part of the latency, so the
//! [`Processor`] keeps it as short as it safely can:
//!
//! - The streams start with an arbitrary offset between their callbacks. Once per window the
//!   processor looks at the smallest amount of input that was waiting beyond what the output
//!   needed (the *slack*) and drops whatever exceeds the safety margin.
//! - If the output finds too little input (an underrun), it plays one block of silence, counts
//!   a dropout and raises the margin, so the same gap does not happen again.
//!
//! With ASIO both callbacks run on the driver's thread, input first, so the slack is zero.
//! With WASAPI they run on two threads and the slack is whatever their phase offset needs.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

use klirr_dsp::{CustomIr, Param, Rhythm};
use klirr_rig::{Handle, Patch, Rig, TAP_BYTES, Tape};

use crate::probe::{LoopbackProbe, ProbeResult};
use crate::tone::TestTone;

/// The engine runs in pieces of at most this many frames.
const CHUNK: usize = 256;
/// Length of the window over which the slack is judged, in seconds.
const WINDOW_S: f32 = 0.5;
/// Slack this close to the margin is left alone (no trim for a few frames).
const TRIM_TOLERANCE: usize = 8;
/// Extra frames added to the margin after an underrun, on top of the shortfall.
const UNDERRUN_HEADROOM: usize = 16;
/// How often meters are taken from the engine.
const METER_HZ: f32 = 30.0;

/// Main thread → audio thread.
#[derive(Debug)]
pub enum Command {
    /// Start a loopback measurement. It replaces the amp's output while it runs.
    Measure,
    /// Set a parameter.
    Set(Param, f32),
    /// Swap in a cabinet's custom IR (see [`klirr_rig::RigControl::set_custom_ir`]). The box
    /// comes back as [`Event::Freed`] holding the previous IR, so nothing is freed on the
    /// audio thread.
    Ir {
        /// The cabinet.
        handle: Handle,
        /// The IR, prepared for the engine's sample rate.
        ir: Box<CustomIr>,
    },
    /// Swap in a sample player's recording (see [`klirr_rig::RigControl::set_recording`]). The box
    /// comes back as [`Event::FreedTape`] holding the previous one.
    Tape {
        /// The sample player.
        handle: Handle,
        /// The recording, made ready for the engine's sample rate.
        tape: Box<Option<Tape>>,
    },
    /// Fade the test tone in (true) or out (false); see [`crate::tone`].
    TestTone(bool),
    /// Switch the tuner; see [`klirr_rig::Rig::set_tuner`].
    Tuner {
        /// Whether it listens.
        on: bool,
        /// Whether the amp is silent meanwhile.
        mute: bool,
    },
    /// Start, change or stop the metronome; see [`klirr_rig::Rig::set_metronome`].
    Metronome {
        /// Whether it runs.
        on: bool,
        /// What it plays.
        rhythm: Rhythm,
    },
    /// Re-patch the rig. The graph it replaces comes back as [`Event::Retired`].
    Patch(Box<Patch>),
    /// Set a node's parameter (see [`klirr_rig::RigControl::set_param`]).
    NodeParam {
        /// The node.
        handle: Handle,
        /// The parameter's index.
        index: usize,
        /// The value.
        value: f32,
    },
    /// Have a node do an action (see [`klirr_rig::RigControl::action`]).
    NodeAction {
        /// The node.
        handle: Handle,
        /// The action's index.
        index: usize,
    },
    /// Bypass or engage a node.
    NodeBypass {
        /// The node.
        handle: Handle,
        /// Whether it is bypassed.
        bypass: bool,
    },
}

/// Audio thread → main thread.
#[derive(Debug)]
pub enum Event {
    /// A loopback measurement is over.
    Probe(ProbeResult),
    /// An IR the engine no longer uses, for the main thread to free.
    Freed(Box<CustomIr>),
    /// A recording a sample player no longer has, for the main thread to free.
    FreedTape(Box<Option<Tape>>),
    /// Graphs a re-patch replaced, with the processors of removed nodes, to free.
    Retired(Box<Patch>),
}

/// Figures the audio threads publish for the main thread. Reading them costs the audio
/// nothing; every field is a plain atomic.
#[derive(Debug, Default)]
pub struct Stats {
    /// Times the output found too little input (each one is a short gap of silence).
    pub underruns: AtomicU32,
    /// Times excess input was dropped to bring the latency down.
    pub trims: AtomicU32,
    /// Times the input found the ring full (the output stopped pulling).
    pub overflows: AtomicU32,
    /// Errors the backend reported (xruns, device changes).
    pub backend_errors: AtomicU32,
    /// Times the driver asked to be restarted: an ASIO driver does after its buffer size or
    /// sample rate was changed in its control panel. The streams keep their old setup (or
    /// stop) until they are opened again. Not counted in [`Stats::backend_errors`].
    pub reset_requests: AtomicU32,
    /// Smallest slack in the last window, in frames.
    pub slack_frames: AtomicU32,
    /// The current safety margin, in frames.
    pub margin_frames: AtomicU32,
    /// Frames of the latest input / output callback.
    pub input_block: AtomicU32,
    /// See [`Stats::input_block`].
    pub output_block: AtomicU32,
    /// Capture → input callback, as the backend reports it, in µs.
    pub input_delay_us: AtomicU32,
    /// Output callback → playback, as the backend reports it, in µs.
    pub output_delay_us: AtomicU32,
    /// Highest share of the callback's time budget spent in the output callback, in ‰.
    pub load_permille: AtomicU32,
    /// Peak input level since the last read (f32 bits).
    pub input_peak: AtomicU32,
    /// Peak output level since the last read (f32 bits).
    pub output_peak: AtomicU32,
    /// Largest limiter gain reduction since the last read, in dB (f32 bits).
    pub limiter_db: AtomicU32,
    /// Whether the noise gate was open at the last meter reading.
    pub gate_open: AtomicBool,
    /// The tuner's pitch at the last meter reading, in Hz; 0 for none (f32 bits).
    pub pitch_hz: AtomicU32,
    /// How clear that pitch was, 0..1 (f32 bits).
    pub pitch_clarity: AtomicU32,
    /// Where in the bar the metronome was at the last meter reading, in beats from 1 on; 0 while it
    /// is off (f32 bits).
    pub beat: AtomicU32,
    /// The rig's own latency, in frames: it changes with the graph and its bypasses.
    pub engine_latency: AtomicU32,
}

impl Stats {
    /// Raises an f32 stored as bits to at least `value`. Only for values ≥ 0, whose bit
    /// patterns order like the numbers.
    pub fn raise(cell: &AtomicU32, value: f32) {
        cell.fetch_max(value.max(0.0).to_bits(), Ordering::Relaxed);
    }

    /// Reads an f32 stored as bits and starts over at 0.
    pub fn take(cell: &AtomicU32) -> f32 {
        f32::from_bits(cell.swap(0, Ordering::Relaxed))
    }
}

/// What channel `index` of an output device with `channels` channels plays of a stereo frame.
///
/// Pairs of channels play left and right, so that the amp is on every pair of an interface
/// that has several (headphones are often on the second). A channel without a partner, such
/// as that of a mono device, plays both sides.
pub fn device_sample(index: usize, channels: usize, left: f32, right: f32) -> f32 {
    if index % 2 == 1 {
        right
    } else if index + 1 < channels {
        left
    } else {
        (left + right) * 0.5
    }
}

/// The output side's processing: owns the rig, the reading end of the ring and the probe.
/// Real-time safe: [`Processor::process`] never allocates, locks or blocks.
pub struct Processor {
    engine: Rig,
    input: rtrb::Consumer<f32>,
    commands: rtrb::Consumer<Command>,
    events: rtrb::Producer<Event>,
    taps: rtrb::Producer<u8>,
    stats: Arc<Stats>,
    probe: LoopbackProbe,
    probing: bool,
    tone: TestTone,
    scratch_in: Box<[f32]>,
    /// Left and right.
    scratch_out: [Box<[f32]>; 2],
    scratch_taps: Box<[u8]>,
    /// Input has arrived at least once; underruns before that are just the start.
    started: bool,
    /// The first window since input started is over. Until then the streams are still
    /// finding their rhythm: underruns are counted but do not raise the margin.
    settled: bool,
    margin: usize,
    window_len: usize,
    window_pos: usize,
    window_min: usize,
    meter_len: usize,
    meter_pos: usize,
}

impl Processor {
    /// A processor reading from `input`, keeping at least `margin` frames of slack. What analyzer
    /// nodes hear goes to `taps`, in whole packets (see [`Rig::take_taps`]).
    pub fn new(
        engine: Rig,
        input: rtrb::Consumer<f32>,
        commands: rtrb::Consumer<Command>,
        events: rtrb::Producer<Event>,
        taps: rtrb::Producer<u8>,
        stats: Arc<Stats>,
        margin: usize,
    ) -> Self {
        let sample_rate = engine.sample_rate();
        stats.margin_frames.store(margin as u32, Ordering::Relaxed);
        stats
            .engine_latency
            .store(engine.latency_samples() as u32, Ordering::Relaxed);
        Self {
            engine,
            input,
            commands,
            events,
            taps,
            stats,
            probe: LoopbackProbe::new(sample_rate),
            probing: false,
            tone: TestTone::new(sample_rate),
            scratch_in: vec![0.0; CHUNK].into_boxed_slice(),
            scratch_out: std::array::from_fn(|_| vec![0.0; CHUNK].into_boxed_slice()),
            scratch_taps: vec![0; TAP_BYTES].into_boxed_slice(),
            started: false,
            settled: false,
            margin,
            window_len: (WINDOW_S * sample_rate) as usize,
            window_pos: 0,
            window_min: usize::MAX,
            meter_len: (sample_rate / METER_HZ) as usize,
            meter_pos: 0,
        }
    }

    /// Fills `left` and `right`, which are as long as each other, with the next block of
    /// output. The engine must be one with two output channels.
    pub fn process(&mut self, left: &mut [f32], right: &mut [f32]) {
        while let Ok(command) = self.commands.pop() {
            match command {
                Command::Measure => {
                    self.probe.restart();
                    self.probing = true;
                }
                Command::Set(param, value) => self.engine.set_param(param, value),
                Command::Ir { handle, mut ir } => {
                    self.engine.swap_custom_ir(handle, &mut ir);
                    // The ring is drained long before it could fill up; if it ever were full,
                    // the IR would be freed here, which is slow but harmless.
                    let _ = self.events.push(Event::Freed(ir));
                }
                Command::Tape { handle, mut tape } => {
                    self.engine.swap_tape(handle, &mut tape);
                    let _ = self.events.push(Event::FreedTape(tape));
                }
                Command::TestTone(on) => self.tone.set(on),
                Command::Tuner { on, mute } => self.engine.set_tuner(on, mute),
                Command::Metronome { on, rhythm } => self.engine.set_metronome(on, rhythm),
                Command::Patch(patch) => self.engine.submit(patch),
                Command::NodeParam {
                    handle,
                    index,
                    value,
                } => {
                    self.engine.set_node_param(handle, index, value);
                }
                Command::NodeAction { handle, index } => {
                    self.engine.node_action(handle, index);
                }
                Command::NodeBypass { handle, bypass } => {
                    self.engine.set_node_bypass(handle, bypass);
                }
            }
        }
        self.send_retired();

        let n = left.len().min(right.len());
        let (left, right) = (&mut left[..n], &mut right[..n]);
        let level = self.input.slots();
        if !self.started {
            if level == 0 {
                // The tone needs no input: it plays even while none arrives.
                left.fill(0.0);
                right.fill(0.0);
                self.tone.apply(left, right);
                return;
            }
            self.started = true;
        }
        if level < n {
            // Too little input: play silence and keep what is there, so the input that is
            // late now is played (later) instead of skipped. The ring is a block longer from
            // here on; the margin grows so the trim does not take that back.
            left.fill(0.0);
            right.fill(0.0);
            self.tone.apply(left, right);
            self.stats.underruns.fetch_add(1, Ordering::Relaxed);
            if self.settled {
                self.margin += n - level + UNDERRUN_HEADROOM;
                self.stats
                    .margin_frames
                    .store(self.margin as u32, Ordering::Relaxed);
            }
            self.advance_window(n);
            return;
        }
        self.window_min = self.window_min.min(level - n);

        let mut done = 0;
        while done < n {
            let len = (n - done).min(CHUNK);
            let Ok(chunk) = self.input.read_chunk(len) else {
                unreachable!("the level was checked above");
            };
            let (a, b) = chunk.as_slices();
            self.scratch_in[..a.len()].copy_from_slice(a);
            self.scratch_in[a.len()..len].copy_from_slice(b);
            chunk.commit_all();

            let input = &self.scratch_in[..len];
            let [out_l, out_r] = &mut self.scratch_out;
            self.engine
                .process_channels(&[input], &mut [&mut out_l[..len], &mut out_r[..len]]);
            let (l, r) = (&mut left[done..done + len], &mut right[done..done + len]);
            if self.probing {
                for (y, &x) in l.iter_mut().zip(input) {
                    *y = self.probe.tick(x);
                }
                r.copy_from_slice(l);
                if let Some(result) = self.probe.result() {
                    self.probing = false;
                    // Drop the clicks the amp heard through the cable (delay and reverb tails).
                    self.engine.reset();
                    // The main thread reads results long before the ring could fill up.
                    let _ = self.events.push(Event::Probe(result));
                }
            } else {
                l.copy_from_slice(&out_l[..len]);
                r.copy_from_slice(&out_r[..len]);
            }
            done += len;
        }
        // The measurement's clicks are not mixed with anything.
        if !self.probing {
            self.tone.apply(left, right);
        }

        self.meter_pos += n;
        if self.meter_pos >= self.meter_len {
            self.meter_pos = 0;
            self.stats
                .engine_latency
                .store(self.engine.latency_samples() as u32, Ordering::Relaxed);
            let m = self.engine.take_meters();
            Stats::raise(&self.stats.input_peak, m.input_peak);
            Stats::raise(&self.stats.output_peak, m.output_peak);
            Stats::raise(&self.stats.limiter_db, m.limiter_reduction_db);
            self.stats.gate_open.store(m.gate_open, Ordering::Relaxed);
            let (hz, clarity) = m.pitch.map_or((0.0, 0.0), |p| (p.hz, p.clarity));
            self.stats.pitch_hz.store(hz.to_bits(), Ordering::Relaxed);
            self.stats
                .pitch_clarity
                .store(clarity.to_bits(), Ordering::Relaxed);
            self.stats
                .beat
                .store(m.beat.unwrap_or(0.0).to_bits(), Ordering::Relaxed);
            self.send_taps();
        }

        self.advance_window(n);
    }

    /// Sends what the analyzer nodes heard, all at once, so that the other side never sees half a
    /// packet. If that side is behind and it does not fit, it is lost.
    fn send_taps(&mut self) {
        let len = self.engine.take_taps(&mut self.scratch_taps);
        if let Ok(chunk) = self.taps.write_chunk_uninit(len) {
            chunk.fill_from_iter(self.scratch_taps[..len].iter().copied());
        }
    }

    /// Sends replaced graphs back to be freed. The ring has room for every patch that can be
    /// queued; if it were ever full, the graph would be freed here, which is slow but
    /// harmless.
    fn send_retired(&mut self) {
        if let Some(retired) = self.engine.take_retired() {
            let _ = self.events.push(Event::Retired(retired));
        }
    }

    fn advance_window(&mut self, frames: usize) {
        self.window_pos += frames;
        if self.window_pos >= self.window_len {
            self.end_window();
        }
    }

    fn end_window(&mut self) {
        let slack = self.window_min;
        self.settled = true;
        self.window_pos = 0;
        self.window_min = usize::MAX;
        if slack == usize::MAX {
            return;
        }
        // Never trim during a measurement: it would shift the clicks.
        if !self.probing && slack > self.margin + TRIM_TOLERANCE {
            let excess = slack - self.margin;
            if let Ok(chunk) = self.input.read_chunk(excess) {
                chunk.commit_all();
                self.stats.trims.fetch_add(1, Ordering::Relaxed);
            }
            self.stats
                .slack_frames
                .store(self.margin as u32, Ordering::Relaxed);
        } else {
            self.stats
                .slack_frames
                .store(slack as u32, Ordering::Relaxed);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::probe::PINGS;

    const SR: usize = 48_000;

    struct Rig {
        processor: Processor,
        input: rtrb::Producer<f32>,
        commands: rtrb::Producer<Command>,
        events: rtrb::Consumer<Event>,
        taps: rtrb::Consumer<u8>,
        stats: Arc<Stats>,
        /// Output samples waiting to come back through the simulated cable.
        cable: std::collections::VecDeque<f32>,
        connected: bool,
    }

    impl Rig {
        /// A cable that returns the output `delay` frames later.
        fn new(margin: usize, delay: usize) -> Self {
            let (input, consumer) = rtrb::RingBuffer::new(SR);
            let (commands, command_rx) = rtrb::RingBuffer::new(4);
            let (event_tx, events) = rtrb::RingBuffer::new(4);
            let (tap_tx, taps) = rtrb::RingBuffer::new(TAP_BYTES);
            let stats = Arc::new(Stats::default());
            let processor = Processor::new(
                klirr_rig::Rig::with_channels(SR as f32, 1, 2).0,
                consumer,
                command_rx,
                event_tx,
                tap_tx,
                stats.clone(),
                margin,
            );
            Self {
                processor,
                input,
                commands,
                events,
                taps,
                stats,
                cable: std::iter::repeat_n(0.0, delay).collect(),
                connected: true,
            }
        }

        /// Captures `n` frames of input from the cable.
        fn capture(&mut self, n: usize) {
            for _ in 0..n {
                let x = self.cable.pop_front().unwrap_or(0.0);
                self.input
                    .push(if self.connected { x } else { 0.0 })
                    .unwrap();
            }
        }

        /// Renders `n` frames of output into the cable.
        fn render(&mut self, n: usize) {
            let (out, _) = self.output(n);
            self.cable.extend(out);
        }

        /// The next `n` frames of output, left and right.
        fn output(&mut self, n: usize) -> (Vec<f32>, Vec<f32>) {
            let (mut left, mut right) = (vec![0.0; n], vec![0.0; n]);
            self.processor.process(&mut left, &mut right);
            (left, right)
        }

        fn measure(&mut self, block: usize, input_first: bool) -> ProbeResult {
            self.commands.push(Command::Measure).unwrap();
            for _ in 0..10 * SR / block {
                self.cycle(block, input_first);
                if let Ok(Event::Probe(r)) = self.events.pop() {
                    return r;
                }
            }
            panic!("no result");
        }

        fn cycle(&mut self, block: usize, input_first: bool) {
            if input_first {
                self.capture(block);
                self.render(block);
            } else {
                self.render(block);
                self.capture(block);
            }
        }
    }

    #[test]
    fn asio_style_callbacks_need_no_slack() {
        // Input callback first, then output, in the same cycle: the round trip is the cable.
        let mut rig = Rig::new(0, 300);
        for _ in 0..SR / 128 {
            rig.cycle(128, true);
        }
        assert_eq!(rig.stats.underruns.load(Ordering::Relaxed), 0);
        let ProbeResult::Done { round_trips, count } = rig.measure(128, true) else {
            panic!("expected a measurement");
        };
        assert_eq!(count, PINGS);
        assert!(round_trips.iter().all(|&f| f == 300), "{round_trips:?}");
    }

    #[test]
    fn excess_input_is_trimmed_to_the_margin() {
        let mut rig = Rig::new(32, 300);
        // A start-up offset between the streams: input that arrived before the output started.
        for _ in 0..1000 {
            rig.input.push(0.0).unwrap();
        }
        for _ in 0..2 * SR / 128 {
            rig.cycle(128, true);
        }
        assert_eq!(rig.stats.slack_frames.load(Ordering::Relaxed), 32);
        assert_eq!(rig.stats.trims.load(Ordering::Relaxed), 1);
        let ProbeResult::Done { round_trips, .. } = rig.measure(128, true) else {
            panic!("expected a measurement");
        };
        // The ring's slack is part of the measured round trip.
        assert!(round_trips.iter().all(|&f| f == 332), "{round_trips:?}");
    }

    #[test]
    fn an_underrun_raises_the_margin_once() {
        let mut rig = Rig::new(0, 300);
        for _ in 0..SR / 128 {
            rig.cycle(128, true);
        }
        // From here on the output runs first and finds only part of a block waiting.
        rig.capture(64);
        for _ in 0..SR / 128 {
            rig.cycle(128, false);
        }
        assert_eq!(rig.stats.underruns.load(Ordering::Relaxed), 1);
        let margin = rig.stats.margin_frames.load(Ordering::Relaxed);
        assert!(margin >= 64, "{margin}");
        let ProbeResult::Done { round_trips, .. } = rig.measure(128, false) else {
            panic!("expected a measurement");
        };
        assert!(round_trips.iter().all(|&f| f == round_trips[0]));
        assert_eq!(rig.stats.underruns.load(Ordering::Relaxed), 1);
    }

    #[test]
    fn underruns_while_starting_leave_the_margin_alone() {
        let mut rig = Rig::new(0, 300);
        rig.capture(64);
        for _ in 0..SR / 128 {
            rig.cycle(128, false);
        }
        assert_eq!(rig.stats.underruns.load(Ordering::Relaxed), 1);
        assert_eq!(rig.stats.margin_frames.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn analyzers_are_heard_on_the_other_side() {
        let mut rig = Rig::new(0, 300);
        for _ in 0..SR / 128 {
            rig.cycle(128, true);
        }
        assert_eq!(rig.taps.slots(), 0, "the default rig has none");

        let mut control = klirr_rig::RigControl::new(SR as f32);
        let mut description = klirr_rig::default_description();
        control.compile(&description).unwrap();
        // The gate makes way for an analyzer.
        let node = description.node_mut("gate").unwrap();
        node.node_type = "level".into();
        node.params.clear();
        let patch = control.compile(&description).unwrap();
        rig.commands.push(Command::Patch(patch)).unwrap();
        for _ in 0..SR / 128 {
            rig.cycle(128, true);
        }
        let heard = rig.taps.slots();
        // A second of samples, less what did not fit.
        assert!(heard > SR * 2 && heard <= TAP_BYTES, "{heard}");
        let chunk = rig.taps.read_chunk(16).unwrap();
        let bytes: Vec<u8> = chunk.into_iter().collect();
        assert_eq!(bytes[..4], 4_u32.to_le_bytes());
        assert_eq!(&bytes[12..], b"gate");
    }

    #[test]
    fn parameters_and_irs_reach_the_running_engine() {
        /// Plays half a second of a 440 Hz tone and returns the output peak.
        fn level(rig: &mut Rig) -> f32 {
            let mut peak = 0.0_f32;
            for block in 0..SR / 2 / 128 {
                for i in 0..128 {
                    let t = (block * 128 + i) as f32 / SR as f32;
                    rig.input
                        .push(0.1 * (std::f32::consts::TAU * 440.0 * t).sin())
                        .unwrap();
                }
                let (out, _) = rig.output(128);
                peak = out.iter().fold(peak, |p, y| p.max(y.abs()));
            }
            peak
        }

        let mut rig = Rig::new(0, 300);
        let before = level(&mut rig);
        rig.commands
            .push(Command::Set(Param::MasterDb, -60.0))
            .unwrap();
        level(&mut rig);
        let after = level(&mut rig);
        assert!(after < before * 0.01, "{before} -> {after}");

        let ir = CustomIr::new(&[1.0, 0.5], SR as f32, SR as f32).unwrap();
        let (handle, _) = rig.processor.engine.executor_mut().find("cab").unwrap();
        let ir = Box::new(ir);
        rig.commands.push(Command::Ir { handle, ir }).unwrap();
        rig.render(128);
        // The previous (empty) IR comes back to be freed off the audio thread.
        assert!(matches!(rig.events.pop(), Ok(Event::Freed(_))));

        let recording = klirr_rig::Recording::new(vec![0.1; 100], 1, SR as f32).unwrap();
        let tape = Tape::new(std::sync::Arc::new(recording), SR as f32);
        let (handle, _) = rig.processor.engine.executor_mut().find("player").unwrap();
        let tape = Box::new(Some(tape));
        rig.commands.push(Command::Tape { handle, tape }).unwrap();
        rig.render(128);
        // The player was empty.
        let Ok(Event::FreedTape(before)) = rig.events.pop() else {
            panic!("nothing came back");
        };
        assert!(before.is_none());
    }

    #[test]
    fn patches_and_node_changes_reach_the_running_rig() {
        let mut rig = Rig::new(0, 300);
        // A control half of its own compiles like the processor's: both start from the
        // default rig, so they hand out the same handles.
        let (_, mut control) = klirr_rig::Rig::with_control(SR as f32);
        let mut description = klirr_rig::default_description();
        description
            .cables
            .retain(|c| c.from.node != "amp" && c.to.node != "amp");
        description.cables.push(klirr_graph::Cable {
            from: klirr_graph::Endpoint {
                node: "gate".into(),
                port: "out".into(),
            },
            to: klirr_graph::Endpoint {
                node: "cab".into(),
                port: "in".into(),
            },
        });
        rig.commands
            .push(Command::Patch(control.compile(&description).unwrap()))
            .unwrap();
        let (handle, index) = control.set_param("output", "level_db", -60.0).unwrap();
        rig.commands
            .push(Command::NodeParam {
                handle,
                index,
                value: -60.0,
            })
            .unwrap();
        let handle = control.set_bypass("cab", true).unwrap();
        rig.commands
            .push(Command::NodeBypass {
                handle,
                bypass: true,
            })
            .unwrap();
        for _ in 0..20 {
            rig.capture(128);
            rig.output(128);
        }
        // The amp is gone and the cabinet bypassed: no amp or cabinet latency left.
        assert_eq!(rig.processor.engine.latency_samples(), 0);
        assert!(matches!(rig.events.pop(), Ok(Event::Retired(_))));
    }

    #[test]
    fn the_tuner_reports_its_pitch_with_the_meters() {
        let mut rig = Rig::new(0, 300);
        rig.commands
            .push(Command::Tuner {
                on: true,
                mute: true,
            })
            .unwrap();
        let mut out = Vec::new();
        for block in 0..SR / 2 / 128 {
            for i in 0..128 {
                let t = (block * 128 + i) as f32 / SR as f32;
                rig.input
                    .push(0.2 * (std::f32::consts::TAU * 146.83 * t).sin())
                    .unwrap();
            }
            (out, _) = rig.output(128);
        }
        let hz = f32::from_bits(rig.stats.pitch_hz.load(Ordering::Relaxed));
        let clarity = f32::from_bits(rig.stats.pitch_clarity.load(Ordering::Relaxed));
        assert!((hz - 146.83).abs() < 0.05, "{hz} Hz");
        assert!(clarity > 0.9, "{clarity}");
        assert!(out.iter().all(|y| y.abs() < 1e-4), "muted while tuning");
    }

    #[test]
    fn the_metronome_is_heard_and_reports_its_beat() {
        let mut rig = Rig::new(0, 300);
        let rhythm = Rhythm {
            bpm: 120.0,
            level: 1.0,
            ..Rhythm::default()
        };
        let command = Command::Metronome { on: true, rhythm };
        rig.commands.push(command).unwrap();
        let mut run = |blocks: usize| {
            let mut peak = 0.0_f32;
            for _ in 0..blocks {
                for _ in 0..128 {
                    rig.input.push(0.0).unwrap();
                }
                let (left, right) = rig.output(128);
                assert!(left == right);
                peak = left.iter().fold(peak, |p, y| p.max(y.abs()));
            }
            (
                peak,
                f32::from_bits(rig.stats.beat.load(Ordering::Relaxed)) as u32,
            )
        };
        let (peak, beat) = run(SR / 4 / 128);
        assert!(peak > 0.3, "{peak}");
        assert_eq!(beat, 1);
        assert_eq!(run(SR / 2 / 128).1, 2);
    }

    #[test]
    fn plays_in_stereo() {
        let mut rig = Rig::new(0, 300);
        let play = |rig: &mut Rig, n: usize| {
            for i in 0..n {
                rig.input.push(0.1 * (i as f32 * 0.05).sin()).unwrap();
            }
            rig.output(n)
        };
        let (left, right) = play(&mut rig, SR / 4);
        assert!(left == right, "the default rig is mono");
        assert!(left.iter().any(|y| y.abs() > 0.01));

        // Everything to the right.
        let (_, mut control) = klirr_rig::Rig::with_control(SR as f32);
        let patch = control.compile_json(
            r#"{ "nodes": [
                { "id": "input", "type": "input" },
                { "id": "mix", "type": "mix", "config": { "stereo": true }, "params": { "pan": 1 } },
                { "id": "output", "type": "output" }
            ], "cables": [
                { "from": { "node": "input", "port": "out" }, "to": { "node": "mix", "port": "in" } },
                { "from": { "node": "mix", "port": "out" }, "to": { "node": "output", "port": "in" } }
            ] }"#,
        );
        rig.commands.push(Command::Patch(patch.unwrap())).unwrap();
        play(&mut rig, SR / 4);
        let (left, right) = play(&mut rig, SR / 4);
        assert!(left.iter().all(|y| *y == 0.0));
        assert!(right.iter().any(|y| y.abs() > 0.05));
    }

    #[test]
    fn every_pair_of_device_channels_plays_left_and_right() {
        let frame = |channels: usize| -> Vec<f32> {
            (0..channels)
                .map(|c| device_sample(c, channels, 0.2, 0.6))
                .collect()
        };
        assert_eq!(frame(1), [0.4]);
        assert_eq!(frame(2), [0.2, 0.6]);
        assert_eq!(frame(4), [0.2, 0.6, 0.2, 0.6]);
        assert_eq!(frame(3), [0.2, 0.6, 0.4]);
    }

    #[test]
    fn no_signal_without_a_cable() {
        let mut rig = Rig::new(0, 300);
        rig.connected = false;
        assert_eq!(rig.measure(128, true), ProbeResult::NoSignal);
    }
}
