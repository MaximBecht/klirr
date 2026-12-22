//! # klirr-rig
//!
//! The rig of **Klirr**: the factory node catalogue (input, amp, cabinet, pedals, splitter,
//! mixer, looper, sample player, analyzers, output) built from the `klirr-dsp` stages, run by the generic `klirr-graph`
//! executor.
//!
//! - [`Rig`] lives on the audio thread. It starts with the default rig,
//!   `input → player → gate → amp → cab → delay → reverb → output`, which sounds like the fixed
//!   chain of [`klirr_dsp::Engine`] while the sample player is silent, and still takes the engine's global [`Param`]s, so a host can
//!   swap one for the other. It adds what belongs to the whole rig: the bypass switch, the
//!   tuner's mute, the metronome, the meters and the final clamp.
//! - [`RigControl`] lives off the audio thread. It compiles graph descriptions (the JSON the
//!   editor sends) into patches for [`Rig::submit`] and resolves node ids and parameter names
//!   to the handles the audio thread uses.
//!
//! Besides the factory types, every Neural Amp Modeler model in [`RigControl::models`] is a
//! node type of its own, [`NAM_PREFIX`] then its [`model_id`].
//!
//! ## Example
//!
//! ```
//! use klirr_rig::Rig;
//!
//! let (mut rig, mut control) = Rig::with_control(48_000.0);
//! let patch = control
//!     .compile_json(r#"{
//!         "nodes": [
//!             { "id": "in", "type": "input" },
//!             { "id": "echo", "type": "delay", "params": { "mix": 0.4 } },
//!             { "id": "out", "type": "output" }
//!         ],
//!         "cables": [
//!             { "from": { "node": "in", "port": "out" }, "to": { "node": "echo", "port": "in" } },
//!             { "from": { "node": "echo", "port": "out" }, "to": { "node": "out", "port": "in" } }
//!         ]
//!     }"#)
//!     .unwrap();
//! rig.submit(patch); // dips the output for 10 ms around the swap
//!
//! let (handle, index) = control.set_param("echo", "time_ms", 250.0).unwrap();
//! rig.set_node_param(handle, index, 250.0);
//!
//! let input = vec![0.0_f32; 128];
//! let mut output = vec![0.0_f32; 128];
//! rig.process(&input, &mut output);
//! drop(rig.take_retired()); // free the old graph off the audio thread
//! ```

mod catalogue;
mod looper;
mod models;
mod nodes;
mod player;
mod taps;

use std::sync::Arc;

use catalogue::{SharedIrs, ir_key, sample_key};
use player::Recordings;
use taps::write_packet;

pub use catalogue::{
    Category, ConfigDef, LOOPER_ACTIONS, MAX_DEVICE_CHANNEL, MIX_INPUTS, MIX_LEVELS, MIX_PANS,
    NodeKind, PLAYER_ACTIONS, RigFactory, Shape, catalogue_json, node_type_json,
};
pub use klirr_dsp::player::{Recording, RecordingError, Tape};
pub use klirr_dsp::{Meters, Metronome, Param, Rhythm};
pub use klirr_graph::{Description, GraphError, Handle, Patch};
pub use klirr_nam::Model;
pub use looper::LooperNode;
pub use models::{
    ModelInfo, ModelStore, NAM_PREFIX, load_model, load_prepared_model, model_id, prepare_model,
};
pub use nodes::{
    AmpNode, CabNode, DelayNode, EqNode, GateNode, InputNode, MixNode, NamNode, OutputNode,
    ReverbNode, SafetyLimiter, SplitNode,
};
pub use player::PlayerNode;
pub use taps::{AnalyzerNode, TAP_BYTES};

use klirr_dsp::cabinet::{CustomIr, IrError, prepare_custom_ir};
use klirr_dsp::limiter::Limiter;
use klirr_dsp::smooth::Smoothed;
use klirr_dsp::util::gain_to_db;
use klirr_graph::{
    Cable, Endpoint, Executor, NodeDescription, Patcher, Processor, downcast_mut, downcast_ref,
};

const BYPASS_FADE_MS: f32 = 10.0;

/// The nodes of the default rig, in signal order: (id, type).
pub const DEFAULT_CHAIN: [(&str, NodeKind); 8] = [
    ("input", NodeKind::Input),
    ("player", NodeKind::Player),
    ("gate", NodeKind::Gate),
    ("amp", NodeKind::Amp),
    ("cab", NodeKind::Cab),
    ("delay", NodeKind::Delay),
    ("reverb", NodeKind::Reverb),
    ("output", NodeKind::Output),
];

/// Where a global [`Param`] lives in the default rig: node id, node type and parameter name.
/// [`Param::Bypass`] belongs to the whole rig.
pub fn global_param(param: Param) -> Option<(&'static str, NodeKind, &'static str)> {
    use NodeKind as K;
    Some(match param {
        Param::InputGainDb => ("input", K::Input, "trim_db"),
        Param::GateThresholdDb => ("gate", K::Gate, "threshold_db"),
        Param::Channel => ("amp", K::Amp, "channel"),
        Param::Gain => ("amp", K::Amp, "gain"),
        Param::BassDb => ("amp", K::Amp, "bass_db"),
        Param::MidDb => ("amp", K::Amp, "mid_db"),
        Param::TrebleDb => ("amp", K::Amp, "treble_db"),
        Param::MasterDb => ("amp", K::Amp, "master_db"),
        Param::Cabinet => ("cab", K::Cab, "cabinet"),
        Param::DelayTimeMs => ("delay", K::Delay, "time_ms"),
        Param::DelayFeedback => ("delay", K::Delay, "feedback"),
        Param::DelayMix => ("delay", K::Delay, "mix"),
        Param::ReverbSize => ("reverb", K::Reverb, "size"),
        Param::ReverbDamping => ("reverb", K::Reverb, "damping"),
        Param::ReverbMix => ("reverb", K::Reverb, "mix"),
        Param::Bypass => return None,
    })
}

/// The default rig, with every parameter at the default of its global [`Param`].
pub fn default_description() -> Description {
    let mut nodes: Vec<NodeDescription> = DEFAULT_CHAIN
        .iter()
        .map(|&(id, kind)| NodeDescription {
            id: id.to_owned(),
            node_type: kind.key().to_owned(),
            bypass: false,
            config: Default::default(),
            params: Default::default(),
        })
        .collect();
    for param in Param::ALL {
        if let Some((id, _, name)) = global_param(param) {
            if let Some(node) = nodes.iter_mut().find(|n| n.id == id) {
                node.params
                    .insert(name.to_owned(), f64::from(param.info().default));
            }
        }
    }
    let end = |id: &str, port: &str| Endpoint {
        node: id.to_owned(),
        port: port.to_owned(),
    };
    let cables = DEFAULT_CHAIN
        .windows(2)
        .map(|w| Cable {
            from: end(w[0].0, "out"),
            to: end(w[1].0, "in"),
        })
        .collect();
    Description { nodes, cables }
}

/// The off-thread half: compiles descriptions and resolves names to handles.
#[derive(Debug)]
pub struct RigControl {
    patcher: Patcher,
    description: Description,
    custom_irs: SharedIrs,
    models: ModelStore,
    recordings: Recordings,
}

impl RigControl {
    /// A control half that has compiled nothing yet (for checking descriptions without a
    /// rig; a [`Rig`]'s own comes from [`Rig::with_control`]).
    pub fn new(sample_rate: f32) -> Self {
        let factory = RigFactory::default();
        let custom_irs = factory.custom_irs.clone();
        let models = factory.models.clone();
        let recordings = factory.recordings.clone();
        Self {
            patcher: Patcher::new(Box::new(factory), sample_rate),
            description: Description::default(),
            custom_irs,
            models,
            recordings,
        }
    }

    /// The NAM models descriptions can use. A model must be in here before a description with
    /// its node type is compiled; nodes that play it already keep their own copy.
    pub fn models(&self) -> &ModelStore {
        &self.models
    }

    /// Compiles `description` for [`Rig::submit`]. Allocates. Every patch compiled here must
    /// be submitted, in order: the control side assumes the rig runs what it compiled last.
    ///
    /// # Errors
    ///
    /// If the description is invalid; nothing changes then.
    pub fn compile(&mut self, description: &Description) -> Result<Box<Patch>, GraphError> {
        let patch = self.patcher.compile(description)?;
        self.description = description.clone();
        Ok(patch)
    }

    /// Parses and compiles a JSON description; see [`RigControl::compile`].
    ///
    /// # Errors
    ///
    /// If the JSON is not a valid description.
    pub fn compile_json(&mut self, json: &str) -> Result<Box<Patch>, GraphError> {
        let description =
            Description::from_json(json).map_err(|e| GraphError::Json(e.to_string()))?;
        self.compile(&description)
    }

    /// The description compiled last, with the parameter and bypass changes made through
    /// [`RigControl::set_param`] and [`RigControl::set_bypass`] since.
    pub fn description(&self) -> &Description {
        &self.description
    }

    /// The handle of node `id`.
    pub fn handle(&self, id: &str) -> Option<Handle> {
        self.patcher.handle(id)
    }

    /// Resolves parameter `name` of node `id` for [`Rig::set_node_param`] and records the
    /// value in [`RigControl::description`]. None if there is no such node or parameter, or
    /// the value is not finite.
    pub fn set_param(&mut self, id: &str, name: &str, value: f32) -> Option<(Handle, usize)> {
        if !value.is_finite() {
            return None;
        }
        let found = self.patcher.param(id, name)?;
        if let Some(node) = self.description.node_mut(id) {
            node.params.insert(name.to_owned(), f64::from(value));
        }
        Some(found)
    }

    /// Resolves node `id` for [`Rig::set_node_bypass`] and records the switch in
    /// [`RigControl::description`].
    pub fn set_bypass(&mut self, id: &str, bypass: bool) -> Option<Handle> {
        let handle = self.patcher.handle(id)?;
        if let Some(node) = self.description.node_mut(id) {
            node.bypass = bypass;
        }
        Some(handle)
    }

    /// Resolves action `name` of node `id` for [`Rig::node_action`]. None if there is no such node
    /// or action.
    pub fn action(&self, id: &str, name: &str) -> Option<(Handle, usize)> {
        self.patcher.action(id, name)
    }

    /// Loads a custom IR (mono samples at `ir_sample_rate`) for every cabinet whose `ir`
    /// setting is `key` (the default rig's is empty): cabinets built from now on have it, and
    /// the result holds one for each there is, for [`Rig::swap_custom_ir`]. Allocates.
    ///
    /// # Errors
    ///
    /// If the impulse response is unusable; nothing changes then.
    pub fn set_custom_ir(
        &mut self,
        key: &str,
        samples: &[f32],
        ir_sample_rate: f32,
    ) -> Result<Vec<(Handle, CustomIr)>, IrError> {
        let sample_rate = self.patcher.sample_rate();
        let ir = prepare_custom_ir(samples, ir_sample_rate, sample_rate)?;
        self.custom_irs.insert(key, ir);
        self.description
            .nodes
            .iter()
            .filter(|n| n.node_type == NodeKind::Cab.key() && ir_key(&n.config) == key)
            .filter_map(|n| self.patcher.handle(&n.id))
            .map(|handle| Ok((handle, CustomIr::new(samples, ir_sample_rate, sample_rate)?)))
            .collect()
    }

    /// Loads a recording for every sample player whose `sample` setting is `key` (the default
    /// rig's is empty): players built from now on have it, and the result holds one for each there
    /// is, for [`Rig::swap_tape`]. Allocates.
    pub fn set_recording(&mut self, key: &str, recording: Arc<Recording>) -> Vec<(Handle, Tape)> {
        self.recordings.insert(key, recording.clone());
        let sample_rate = self.patcher.sample_rate();
        self.description
            .nodes
            .iter()
            .filter(|n| n.node_type == NodeKind::Player.key() && sample_key(&n.config) == key)
            .filter_map(|n| self.patcher.handle(&n.id))
            .map(|handle| (handle, Tape::new(recording.clone(), sample_rate)))
            .collect()
    }
}

/// The audio-thread half: runs the rig graph. Everything but the constructors,
/// [`Rig::load_custom_ir`] and [`Rig::load_recording`] is real-time safe.
pub struct Rig {
    sample_rate: f32,
    executor: Executor,
    values: [f32; Param::COUNT],
    /// Where each global parameter lives: node id, node type, parameter index.
    globals: [Option<(&'static str, &'static str, usize)>; Param::COUNT],
    bypass: Smoothed,
    tuner_on: bool,
    tuner_mute: Smoothed,
    metronome: Metronome,
    output_peak: f32,
    generation: u64,
    scratch: Vec<f32>,
    /// What the sample players play in this block, for when the rig is bypassed.
    dry: Vec<[f32; 2]>,
}

impl std::fmt::Debug for Rig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Rig")
            .field("sample_rate", &self.sample_rate)
            .field("executor", &self.executor)
            .finish_non_exhaustive()
    }
}

impl Rig {
    /// The default rig, mono in and out. Allocates.
    ///
    /// # Panics
    ///
    /// If `sample_rate` is not a finite number of at least 8 kHz.
    pub fn new(sample_rate: f32) -> Self {
        Self::with_control(sample_rate).0
    }

    /// The default rig, mono in and out, with its control half. Allocates.
    ///
    /// # Panics
    ///
    /// If `sample_rate` is not a finite number of at least 8 kHz.
    pub fn with_control(sample_rate: f32) -> (Self, RigControl) {
        Self::with_channels(sample_rate, 1, 1)
    }

    /// The default rig for a device with `inputs` input and `outputs` output channels, with
    /// its control half. Allocates.
    ///
    /// # Panics
    ///
    /// If `sample_rate` is not a finite number of at least 8 kHz.
    pub fn with_channels(sample_rate: f32, inputs: usize, outputs: usize) -> (Self, RigControl) {
        assert!(
            sample_rate.is_finite() && sample_rate >= 8000.0,
            "unsupported sample rate {sample_rate}"
        );
        let sr = sample_rate;
        let mut control = RigControl::new(sr);
        let patch = control
            .compile(&default_description())
            .unwrap_or_else(|e| unreachable!("the default rig is valid: {e}"));
        let guards = (0..outputs.div_ceil(2))
            .map(|_| Box::new(SafetyLimiter(Limiter::new(sr))) as Box<dyn Processor>)
            .collect();
        let mut executor = Executor::new(sr, inputs, outputs, guards);
        executor.install(patch);
        drop(executor.take_retired());
        let globals = Param::ALL.map(|p| {
            let (id, kind, name) = global_param(p)?;
            Some((id, kind.key(), kind.param_index(name)?))
        });
        let mut rig = Self {
            sample_rate: sr,
            executor,
            values: Param::ALL.map(|p| p.info().default),
            globals,
            bypass: Smoothed::new(0.0, BYPASS_FADE_MS, sr),
            tuner_on: false,
            tuner_mute: Smoothed::new(1.0, BYPASS_FADE_MS, sr),
            metronome: Metronome::new(sr),
            output_peak: 0.0,
            generation: 0,
            scratch: vec![0.0; klirr_graph::BLOCK],
            dry: vec![[0.0; 2]; player::DRY_FRAMES],
        };
        rig.reset();
        (rig, control)
    }

    /// The sample rate the rig runs at.
    pub fn sample_rate(&self) -> f32 {
        self.sample_rate
    }

    /// Latency in samples: the longest path from the input to the output.
    pub fn latency_samples(&self) -> usize {
        self.executor.latency()
    }

    /// The graph executor, for hosts that need more than this wrapper offers.
    pub fn executor_mut(&mut self) -> &mut Executor {
        &mut self.executor
    }

    /// Hands in a patch from [`RigControl::compile`]. The output dips for about 10 ms around
    /// the swap; nodes that stay keep their state.
    pub fn submit(&mut self, patch: Box<Patch>) {
        self.executor.submit(patch);
    }

    /// Swaps a patch in at once, without the dip (for setting up before audio runs).
    pub fn install(&mut self, patch: Box<Patch>) {
        self.executor.install(patch);
        self.sync_graph();
    }

    /// Replaced graphs with the processors of removed nodes. Drop them off the audio thread.
    pub fn take_retired(&mut self) -> Option<Box<Patch>> {
        self.executor.take_retired()
    }

    /// Sets a node's parameter by handle (from [`RigControl::set_param`]).
    pub fn set_node_param(&mut self, handle: Handle, index: usize, value: f32) -> bool {
        self.executor.set_param(handle, index, value)
    }

    /// Bypasses or engages a node by handle (from [`RigControl::set_bypass`]).
    pub fn set_node_bypass(&mut self, handle: Handle, bypass: bool) -> bool {
        self.executor.set_bypass(handle, bypass)
    }

    /// Has a node do an action, by handle (from [`RigControl::action`]). False, and nothing
    /// happens, if there is no such node or it is bypassed.
    pub fn node_action(&mut self, handle: Handle, index: usize) -> bool {
        self.executor.action(handle, index)
    }

    /// Sets a global parameter. It goes to its node in the default rig (see
    /// [`global_param`]), if the graph has a node with that id and type; [`Param::Bypass`]
    /// bypasses the whole rig. Values are clamped to the range; NaN is ignored.
    pub fn set_param(&mut self, param: Param, value: f32) {
        let Some(v) = param.sanitise(value) else {
            return;
        };
        self.values[param.index()] = v;
        if param == Param::Bypass {
            self.bypass.set_target(v);
            return;
        }
        let Some((id, node_type, index)) = self.globals[param.index()] else {
            return;
        };
        if let Some((handle, t)) = self.executor.find(id) {
            if t == node_type {
                self.executor.set_param(handle, index, v);
            }
        }
    }

    /// The last value set for a global parameter.
    pub fn param(&self, param: Param) -> f32 {
        self.values[param.index()]
    }

    /// Switches the tuner on the first input node; with `mute`, the output fades out while
    /// it is on.
    pub fn set_tuner(&mut self, on: bool, mute: bool) {
        self.tuner_on = on;
        self.tuner_mute
            .set_target(if on && mute { 0.0 } else { 1.0 });
        self.apply_tuner();
    }

    /// Whether the tuner is on.
    pub fn tuner_enabled(&self) -> bool {
        self.tuner_on
    }

    /// Starts the metronome at the first beat of a bar, changes what it plays, or stops it. It is
    /// heard on every output, also while the rig is bypassed or the tuner mutes it.
    pub fn set_metronome(&mut self, on: bool, rhythm: Rhythm) {
        self.metronome.set(on, rhythm);
    }

    fn apply_tuner(&mut self) {
        let mut first = true;
        for (_, node_type, p) in self.executor.nodes_mut() {
            if node_type != NodeKind::Input.key() {
                continue;
            }
            if let Some(input) = downcast_mut::<InputNode>(p) {
                input.tuner().set_enabled(first && self.tuner_on);
                first = false;
            }
        }
    }

    fn sync_graph(&mut self) {
        if self.executor.generation() != self.generation {
            self.generation = self.executor.generation();
            self.apply_tuner();
        }
    }

    /// Loads a custom IR (mono samples at `ir_sample_rate`) into the cabinets whose `ir` setting
    /// is `key`, those that `control` (this rig's own) compiles later included; a cabinet plays
    /// it with its `cabinet` parameter at 3. **Allocates**: call outside the audio callback.
    ///
    /// # Errors
    ///
    /// If the impulse response is unusable.
    pub fn load_custom_ir(
        &mut self,
        control: &mut RigControl,
        key: &str,
        samples: &[f32],
        ir_sample_rate: f32,
    ) -> Result<(), IrError> {
        for (handle, mut ir) in control.set_custom_ir(key, samples, ir_sample_rate)? {
            self.swap_custom_ir(handle, &mut ir);
        }
        Ok(())
    }

    /// Exchanges a cabinet's custom IR with `ir` (both from [`RigControl::set_custom_ir`]);
    /// afterwards `ir` holds the previous one. Real-time safe. False, and nothing changes, if
    /// `ir` was prepared for another sample rate or the node is not a cabinet.
    pub fn swap_custom_ir(&mut self, handle: Handle, ir: &mut CustomIr) -> bool {
        self.executor
            .node_mut(handle)
            .and_then(|p| downcast_mut::<CabNode>(p))
            .is_some_and(|cab| cab.swap_custom_ir(ir))
    }

    /// Loads a recording into the sample players that play `key`, those that `control` (this rig's
    /// own) compiles later included. They stop. **Allocates**: call outside the audio callback.
    pub fn load_recording(
        &mut self,
        control: &mut RigControl,
        key: &str,
        recording: Arc<Recording>,
    ) {
        for (handle, tape) in control.set_recording(key, recording) {
            self.swap_tape(handle, &mut Some(tape));
        }
    }

    /// Exchanges a sample player's recording with `tape` (from [`RigControl::set_recording`]), and
    /// stops it; afterwards `tape` holds the previous one. Real-time safe. False, and nothing
    /// changes, if `tape` was made for another sample rate or the node is no sample player.
    pub fn swap_tape(&mut self, handle: Handle, tape: &mut Option<Tape>) -> bool {
        self.executor
            .node_mut(handle)
            .and_then(|p| downcast_mut::<PlayerNode>(p))
            .is_some_and(|player| player.swap_tape(tape))
    }

    /// Clears all audio state, applies a waiting patch and finishes every fade.
    pub fn reset(&mut self) {
        self.executor.reset();
        for s in [&mut self.bypass, &mut self.tuner_mute] {
            let t = s.target();
            s.set_immediate(t);
        }
        self.output_peak = 0.0;
        self.sync_graph();
        self.apply_tuner();
    }

    /// Returns the meters accumulated since the previous call and starts a new measurement.
    pub fn take_meters(&mut self) -> Meters {
        let mut meters = Meters {
            output_peak: std::mem::take(&mut self.output_peak),
            gate_open: true,
            beat: self.metronome.beat(),
            ..Meters::default()
        };
        let (mut first_input, mut first_gate) = (true, true);
        for (_, node_type, p) in self.executor.nodes_mut() {
            match NodeKind::from_key(node_type) {
                Some(NodeKind::Input) => {
                    if let Some(input) = downcast_mut::<InputNode>(p) {
                        meters.input_peak = meters.input_peak.max(input.take_peak());
                        if first_input {
                            meters.pitch = input.pitch();
                            first_input = false;
                        }
                    }
                }
                Some(NodeKind::Gate) if first_gate => {
                    if let Some(gate) = downcast_ref::<GateNode>(p) {
                        meters.gate_open = gate.is_open();
                        first_gate = false;
                    }
                }
                Some(NodeKind::Output) => {
                    if let Some(output) = downcast_mut::<OutputNode>(p) {
                        output.take_peak();
                    }
                }
                _ => {}
            }
        }
        let min_gain = self
            .executor
            .guards_mut()
            .filter_map(|g| downcast_mut::<SafetyLimiter>(g).map(|l| l.0.take_min_gain()))
            .fold(1.0_f32, f32::min);
        meters.limiter_reduction_db = 0.0 - gain_to_db(min_gain).min(0.0);
        if !self.tuner_on {
            meters.pitch = None;
        }
        meters
    }

    /// Writes what nodes have to show, such as what the analyzers heard since the last call, to
    /// `out`, and returns how many bytes that is. What does not fit is lost ([`TAP_BYTES`] is plenty). Real-time safe.
    ///
    /// There is one packet for each analyzer that heard something, so not for one that is
    /// bypassed. A packet is a multiple of 4 bytes long, all little-endian: three `u32`s (the
    /// length of the node's id in bytes, the channels, the samples per channel), the id as UTF-8
    /// and zeros up to a multiple of 4 bytes, and the samples as `f32`s, channel by channel. An
    /// analyzer with two inputs has the channels of the first, then as many of the second.
    ///
    /// A looper always has a packet: one channel, with the values of [`LooperNode::status`]. So has
    /// a sample player with a recording in it, with those of [`PlayerNode::status`].
    pub fn take_taps(&mut self, out: &mut [u8]) -> usize {
        let mut len = 0;
        for (id, _, p) in self.executor.nodes_mut() {
            if let Some(analyzer) = downcast_mut::<AnalyzerNode>(p) {
                len += analyzer.take(id, &mut out[len..]);
            } else if let Some(looper) = downcast_ref::<LooperNode>(p) {
                let status = looper.status();
                len += write_packet(id, 1, status.len(), status.into_iter(), &mut out[len..]);
            } else if let Some(status) = downcast_ref::<PlayerNode>(p).and_then(PlayerNode::status)
            {
                len += write_packet(id, 1, status.len(), status.into_iter(), &mut out[len..]);
            }
        }
        len
    }

    /// Processes mono `input` into mono `output` (the common length). Real-time safe.
    pub fn process(&mut self, input: &[f32], output: &mut [f32]) {
        self.process_channels(&[input], &mut [output]);
    }

    /// Processes `buffer` in place. Real-time safe.
    pub fn process_in_place(&mut self, buffer: &mut [f32]) {
        let mut scratch = std::mem::take(&mut self.scratch);
        for chunk in buffer.chunks_mut(scratch.len()) {
            let input = &mut scratch[..chunk.len()];
            input.copy_from_slice(chunk);
            self.process(input, chunk);
        }
        self.scratch = scratch;
    }

    /// Processes one block of every device channel: `inputs` one slice per input channel,
    /// `outputs` one per output channel; the block is as long as the shortest slice. With the
    /// rig bypassed, output channel `c` plays input channel `c` (or the first), and with it what
    /// the sample players play (in blocks of up to 2048 frames). Real-time safe.
    pub fn process_channels(&mut self, inputs: &[&[f32]], outputs: &mut [&mut [f32]]) {
        self.executor.process(inputs, outputs);
        self.sync_graph();
        let frames = outputs
            .iter()
            .map(|o| o.len())
            .chain(inputs.iter().map(|i| i.len()))
            .min()
            .unwrap_or(0);
        self.dry.fill([0.0; 2]);
        for (_, _, p) in self.executor.nodes_mut() {
            if let Some(player) = downcast_mut::<PlayerNode>(p) {
                player.take_dry(&mut self.dry);
            }
        }
        let mono = outputs.len() == 1;
        for i in 0..frames {
            let b = self.bypass.tick();
            let [left, right] = self.dry.get(i).copied().unwrap_or_default();
            let mute = self.tuner_mute.tick();
            let click = self.metronome.tick();
            let mut broken = false;
            for (c, out) in outputs.iter_mut().enumerate() {
                let x = inputs.get(c).or(inputs.first()).map_or(0.0, |s| s[i]);
                let x = if x.is_finite() { x } else { 0.0 };
                let x = x + match c % 2 {
                    _ if mono => 0.5 * (left + right),
                    0 => left,
                    _ => right,
                };
                let y = ((out[i] * (1.0 - b) + x * b) * mute + click).clamp(-1.0, 1.0);
                if y.is_finite() {
                    out[i] = y;
                    self.output_peak = self.output_peak.max(y.abs());
                } else {
                    out[i] = 0.0;
                    broken = true;
                }
            }
            if broken {
                // Should be unreachable; never let a bad value poison the state for good.
                self.reset();
            }
        }
    }
}
