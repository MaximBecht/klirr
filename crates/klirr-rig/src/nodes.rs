//! The processors behind the node types, each built from a `klirr-dsp` stage.
//!
//! Every smoother ticks once per sample, whatever the channel count, and every stage runs
//! per sample, so a node's output does not depend on the block size.

use klirr_dsp::amp::{AmpStage, DcBlocker};
use klirr_dsp::cabinet::{Cabinet, CabinetStage, CustomIr};
use klirr_dsp::chorus::Chorus;
use klirr_dsp::compressor::Compressor;
use klirr_dsp::delay::Delay;
use klirr_dsp::fuzz::Fuzz;
use klirr_dsp::gate::{Gate, OFF_DB};
use klirr_dsp::limiter::Limiter;
use klirr_dsp::overdrive::Overdrive;
use klirr_dsp::phaser::Phaser;
use klirr_dsp::resample::RateAdapter;
use klirr_dsp::reverb::Reverb;
use klirr_dsp::smooth::Smoothed;
use klirr_dsp::tone::ToneStack;
use klirr_dsp::tremolo::{Tremolo, Wave};
use klirr_dsp::tuner::{Pitch, Tuner};
use klirr_dsp::util::db_to_gain;
use klirr_dsp::{Channel, ParamInfo};
use klirr_graph::{BLOCK, Bus, BusMut, Processor};
use klirr_nam::{Model, NAM_TARGET_LOUDNESS_DB};

use crate::catalogue::{NodeKind, Shape};
use crate::models::model_rate;
use crate::taps::AnalyzerNode;

const GAIN_SMOOTH_MS: f32 = 20.0;
const SWITCH_FADE_MS: f32 = 10.0;

/// Builds the processor for `kind`, a factory type (parameters not yet set). A cabinet gets
/// `custom_ir`, prepared for `sample_rate`.
pub(crate) fn build(
    kind: NodeKind,
    shape: &Shape,
    sample_rate: f32,
    custom_ir: Option<&[f32]>,
) -> Box<dyn Processor> {
    let sr = sample_rate;
    let ch = shape.channels();
    match kind {
        NodeKind::Input => Box::new(InputNode::new(kind.params(shape), sr)),
        NodeKind::Gate => Box::new(GateNode {
            gate: Gate::new(OFF_DB, sr),
        }),
        NodeKind::Compressor => Box::new(PedalNode::new(Compressor::new(sr), kind, shape)),
        NodeKind::Overdrive => {
            let pedal = Overdrive::new(sr);
            Box::new(DriveNode::new(pedal, Overdrive::LATENCY, kind, shape))
        }
        NodeKind::Fuzz => {
            let pedal = Fuzz::new(sr);
            Box::new(DriveNode::new(pedal, Fuzz::LATENCY, kind, shape))
        }
        NodeKind::Amp => Box::new(AmpNode::new(kind.params(shape), sr)),
        NodeKind::Cab => {
            let mut cabinet = CabinetStage::new(Cabinet::Combo1x12, sr);
            if let Some(ir) = custom_ir {
                cabinet.set_custom_ir(ir);
            }
            Box::new(CabNode {
                cabinet,
                sample_rate: sr,
            })
        }
        NodeKind::Chorus => Box::new(PedalNode::new(Chorus::new(ch, sr), kind, shape)),
        NodeKind::Phaser => Box::new(PedalNode::new(Phaser::new(ch, sr), kind, shape)),
        NodeKind::Tremolo => Box::new(PedalNode::new(Tremolo::new(sr), kind, shape)),
        NodeKind::Delay => Box::new(DelayNode {
            delays: if shape.stereo {
                Channels::Stereo([Delay::new(sr), Delay::new(sr)])
            } else {
                Channels::Mono(Delay::new(sr))
            },
            values: [300.0, 0.35, 0.35],
            ping_pong: Smoothed::new(0.0, SWITCH_FADE_MS, sr),
            info: kind.params(shape),
        }),
        NodeKind::Reverb => Box::new(ReverbNode {
            reverbs: if shape.stereo {
                Channels::Stereo(Reverb::stereo_pair(sr))
            } else {
                Channels::Mono(Reverb::new(sr))
            },
            values: [0.5, 0.5, 0.3],
            info: kind.params(shape),
        }),
        NodeKind::Eq => Box::new(EqNode {
            tones: (0..ch).map(|_| ToneStack::new(sr)).collect(),
            values: [0.0; 3],
            info: kind.params(shape),
        }),
        NodeKind::Split => Box::new(SplitNode {
            gains: [
                Smoothed::new(1.0, SWITCH_FADE_MS, sr),
                Smoothed::new(1.0, SWITCH_FADE_MS, sr),
            ],
        }),
        NodeKind::Mix => Box::new(MixNode {
            levels: (0..shape.inputs)
                .map(|_| Smoothed::new(1.0, GAIN_SMOOTH_MS, sr))
                .collect(),
            pans: (0..shape.inputs)
                .map(|_| Smoothed::new(0.0, GAIN_SMOOTH_MS, sr))
                .collect(),
            info: kind.params(shape),
        }),
        NodeKind::LeftRightSplit => Box::new(LeftRightSplitNode),
        NodeKind::LeftRightJoin => Box::new(LeftRightJoinNode),
        NodeKind::Level | NodeKind::Spectrum | NodeKind::Stereo | NodeKind::Oscilloscope => {
            Box::new(AnalyzerNode::new(1, ch))
        }
        NodeKind::Compare => Box::new(AnalyzerNode::new(2, ch)),
        NodeKind::Output => Box::new(OutputNode::new(kind.params(shape), sr)),
        NodeKind::Looper => unreachable!("built on its own: there may be no memory for it"),
        NodeKind::Player => unreachable!("built with its recording"),
        NodeKind::Nam => unreachable!("built from its model"),
    }
}

/// Clamps a value with the parameter's range; None for NaN or an unknown index.
pub(crate) fn sanitise(info: &[ParamInfo], index: usize, value: f32) -> Option<f32> {
    info.get(index)?.sanitise(value)
}

/// The stage of a mono node, or the two of a stereo one.
enum Channels<S> {
    Mono(S),
    Stereo([S; 2]),
}

impl<S> Channels<S> {
    fn as_mut_slice(&mut self) -> &mut [S] {
        match self {
            Self::Mono(stage) => std::slice::from_mut(stage),
            Self::Stereo(stages) => stages,
        }
    }
}

/// Runs a stereo stage over a node's first input and output.
pub(crate) fn stereo(
    inputs: &[Bus<'_>],
    outputs: &mut [BusMut<'_>],
    frames: usize,
    mut f: impl FnMut([f32; 2]) -> [f32; 2],
) {
    let (Some(input), Some(output)) = (inputs.first(), outputs.first_mut()) else {
        return;
    };
    let (l_in, r_in) = (input.channel(0), input.channel(1));
    let (l_out, Some(r_out)) = output.split() else {
        return;
    };
    for i in 0..frames {
        [l_out[i], r_out[i]] = f([l_in[i], r_in[i]]);
    }
}

/// Runs a mono stage over every channel of a node with one stage per channel.
pub(crate) fn per_channel<S>(
    stages: &mut [S],
    inputs: &[Bus<'_>],
    outputs: &mut [BusMut<'_>],
    frames: usize,
    mut f: impl FnMut(&mut S, f32) -> f32,
) {
    let (Some(input), Some(output)) = (inputs.first(), outputs.first_mut()) else {
        return;
    };
    for (ch, stage) in stages.iter_mut().enumerate() {
        let x = input.channel(ch);
        let y = output.channel_mut(ch);
        for i in 0..frames {
            y[i] = f(stage, x[i]);
        }
    }
}

/// The device input: trim, peak meter and the tuner.
pub struct InputNode {
    info: Vec<ParamInfo>,
    trim: Smoothed,
    peak: f32,
    tuner: Tuner,
}

impl InputNode {
    fn new(info: Vec<ParamInfo>, sample_rate: f32) -> Self {
        Self {
            info,
            trim: Smoothed::new(1.0, GAIN_SMOOTH_MS, sample_rate),
            peak: 0.0,
            tuner: Tuner::new(sample_rate),
        }
    }

    /// Peak level after the trim since the last call, linear.
    pub fn take_peak(&mut self) -> f32 {
        std::mem::take(&mut self.peak)
    }

    /// The tuner, which listens to the trimmed input (both channels averaged in stereo).
    pub fn tuner(&mut self) -> &mut Tuner {
        &mut self.tuner
    }

    /// The tuner's reading.
    pub fn pitch(&self) -> Option<Pitch> {
        self.tuner.pitch()
    }
}

impl Processor for InputNode {
    fn process(&mut self, inputs: &[Bus<'_>], outputs: &mut [BusMut<'_>], frames: usize) {
        let (Some(input), Some(output)) = (inputs.first(), outputs.first_mut()) else {
            return;
        };
        let (l_in, r_in) = (input.channel(0), input.channel(1));
        let (l_out, mut r_out) = output.split();
        for i in 0..frames {
            let g = self.trim.tick();
            let l = l_in[i] * g;
            l_out[i] = l;
            let (level, mono) = match r_out.as_deref_mut() {
                Some(r_out) => {
                    let r = r_in[i] * g;
                    r_out[i] = r;
                    (l.abs().max(r.abs()), (l + r) * 0.5)
                }
                None => (l.abs(), l),
            };
            self.peak = self.peak.max(level);
            self.tuner.process(mono);
        }
    }

    fn reset(&mut self) {
        let t = self.trim.target();
        self.trim.set_immediate(t);
        self.peak = 0.0;
        self.tuner.reset();
    }

    fn set_param(&mut self, index: usize, value: f32) {
        if let Some(v) = sanitise(&self.info, index, value) {
            self.trim.set_target(db_to_gain(v));
        }
    }
}

/// The noise gate. In stereo both channels share one detector, so the image stays put.
pub struct GateNode {
    gate: Gate,
}

impl GateNode {
    /// Whether the gate is open.
    pub fn is_open(&self) -> bool {
        self.gate.is_open()
    }
}

impl Processor for GateNode {
    fn process(&mut self, inputs: &[Bus<'_>], outputs: &mut [BusMut<'_>], frames: usize) {
        let (Some(input), Some(output)) = (inputs.first(), outputs.first_mut()) else {
            return;
        };
        let (l_in, r_in) = (input.channel(0), input.channel(1));
        match output.split() {
            (l_out, None) => {
                for i in 0..frames {
                    l_out[i] = self.gate.process(l_in[i]);
                }
            }
            (l_out, Some(r_out)) => {
                for i in 0..frames {
                    self.gate.process(l_in[i].abs().max(r_in[i].abs()));
                    let g = self.gate.gain();
                    l_out[i] = l_in[i] * g;
                    r_out[i] = r_in[i] * g;
                }
            }
        }
    }

    fn reset(&mut self) {
        self.gate.reset();
    }

    fn set_param(&mut self, index: usize, value: f32) {
        if index == 0 && !value.is_nan() {
            self.gate.set_threshold_db(value.clamp(OFF_DB, -20.0));
        }
    }
}

/// The amp head: 70 Hz high-pass, the three channels (crossfaded), tone stack and master.
pub struct AmpNode {
    info: Vec<ParamInfo>,
    amp: AmpStage,
    tone: ToneStack,
    master: Smoothed,
    /// Bass, mid, treble in dB.
    eq: [f32; 3],
}

impl AmpNode {
    fn new(info: Vec<ParamInfo>, sample_rate: f32) -> Self {
        Self {
            info,
            amp: AmpStage::new(sample_rate),
            tone: ToneStack::new(sample_rate),
            master: Smoothed::new(1.0, GAIN_SMOOTH_MS, sample_rate),
            eq: [0.0; 3],
        }
    }
}

impl Processor for AmpNode {
    fn process(&mut self, inputs: &[Bus<'_>], outputs: &mut [BusMut<'_>], frames: usize) {
        let (Some(input), Some(output)) = (inputs.first(), outputs.first_mut()) else {
            return;
        };
        let x = input.channel(0);
        let y = output.channel_mut(0);
        for i in 0..frames {
            let toned = self.tone.process(self.amp.process(x[i]));
            y[i] = toned * self.master.tick();
        }
    }

    fn reset(&mut self) {
        self.amp.reset();
        self.tone.reset();
        let t = self.master.target();
        self.master.set_immediate(t);
    }

    fn latency(&self) -> usize {
        AmpStage::LATENCY
    }

    fn set_param(&mut self, index: usize, value: f32) {
        let Some(v) = sanitise(&self.info, index, value) else {
            return;
        };
        match index {
            0 => self.amp.select(Channel::from_value(v)),
            1 => self.amp.set_gain(v),
            2..=4 => {
                self.eq[index - 2] = v;
                self.tone.set_gains_db(self.eq[0], self.eq[1], self.eq[2]);
            }
            _ => self.master.set_target(db_to_gain(v)),
        }
    }
}

/// Furthest a model's output is turned up or down to even out models' loudness, in dB.
const MAX_MAKEUP_DB: f32 = 30.0;

/// A Neural Amp Modeler model, at the sample rate it was trained at whatever the rig's is.
///
/// A pedal plays at the level it was captured at, as its drive into the next amp matters;
/// anything else is brought to the loudness the NAM plugin normalises to, if the file says how
/// loud it is.
pub struct NamNode {
    info: Vec<ParamInfo>,
    model: Model,
    /// None if the rig runs at the model's rate.
    adapter: Option<RateAdapter>,
    dc: DcBlocker,
    input: Smoothed,
    output: Smoothed,
    makeup: f32,
}

impl NamNode {
    pub(crate) fn new(model: &Model, sample_rate: f32) -> Self {
        let outer = sample_rate.round() as u32;
        let inner = model_rate(model).round() as u32;
        let meta = model.metadata();
        let gain = match meta.gear_type.as_deref() {
            Some("pedal") => None,
            _ => meta.normalization_gain(NAM_TARGET_LOUDNESS_DB),
        };
        let shape = Shape {
            stereo: false,
            channel: 0,
            inputs: 1,
        };
        let mut model = model.clone();
        model.reset();
        Self {
            info: NodeKind::Nam.params(&shape),
            model,
            adapter: (outer != inner).then(|| RateAdapter::new(outer, inner, BLOCK)),
            dc: DcBlocker::new(sample_rate),
            input: Smoothed::new(1.0, GAIN_SMOOTH_MS, sample_rate),
            output: Smoothed::new(1.0, GAIN_SMOOTH_MS, sample_rate),
            makeup: gain
                .unwrap_or(1.0)
                .clamp(db_to_gain(-MAX_MAKEUP_DB), db_to_gain(MAX_MAKEUP_DB)),
        }
    }
}

impl Processor for NamNode {
    fn process(&mut self, inputs: &[Bus<'_>], outputs: &mut [BusMut<'_>], frames: usize) {
        let (Some(input), Some(output)) = (inputs.first(), outputs.first_mut()) else {
            return;
        };
        let x = &input.channel(0)[..frames];
        let y = &mut output.channel_mut(0)[..frames];
        for (y, x) in y.iter_mut().zip(x) {
            *y = x * self.input.tick();
        }
        let model = &mut self.model;
        match &mut self.adapter {
            Some(adapter) => adapter.process(y, |block| model.process_in_place(block)),
            None => model.process_in_place(y),
        }
        for y in y {
            *y = self.dc.process(*y) * self.makeup * self.output.tick();
        }
    }

    fn reset(&mut self) {
        self.model.reset();
        if let Some(adapter) = &mut self.adapter {
            adapter.reset();
        }
        self.dc.reset();
        for gain in [&mut self.input, &mut self.output] {
            let t = gain.target();
            gain.set_immediate(t);
        }
    }

    fn latency(&self) -> usize {
        self.adapter.as_ref().map_or(0, RateAdapter::latency)
    }

    fn set_param(&mut self, index: usize, value: f32) {
        if let Some(v) = sanitise(&self.info, index, value) {
            let gain = [&mut self.input, &mut self.output];
            gain[index].set_target(db_to_gain(v));
        }
    }
}

/// The speaker cabinet.
pub struct CabNode {
    cabinet: CabinetStage,
    sample_rate: f32,
}

impl CabNode {
    /// Exchanges the custom IR with `ir` (prepared for this sample rate); afterwards `ir`
    /// holds the previous one. Real-time safe. False, and nothing changes, for an IR prepared
    /// for another rate.
    pub fn swap_custom_ir(&mut self, ir: &mut CustomIr) -> bool {
        if ir.sample_rate() != self.sample_rate {
            return false;
        }
        self.cabinet.swap_custom_ir(ir);
        true
    }
}

impl Processor for CabNode {
    fn process(&mut self, inputs: &[Bus<'_>], outputs: &mut [BusMut<'_>], frames: usize) {
        per_channel(
            std::slice::from_mut(&mut self.cabinet),
            inputs,
            outputs,
            frames,
            CabinetStage::process,
        );
    }

    fn reset(&mut self) {
        self.cabinet.reset();
    }

    fn latency(&self) -> usize {
        CabinetStage::LATENCY
    }

    fn set_param(&mut self, index: usize, value: f32) {
        if index == 0 && !value.is_nan() {
            self.cabinet
                .select(Cabinet::from_value(value.clamp(0.0, 3.0)));
        }
    }
}

/// A pedal that distorts, in mono and at the oversampled rate.
trait DrivePedal: Send + 'static {
    fn process(&mut self, x: f32) -> f32;
    /// Sets how much it distorts, the tone (each 0 – 1) and the level in dB.
    fn set(&mut self, drive: f32, tone: f32, level_db: f32);
    fn reset(&mut self);
}

impl DrivePedal for Overdrive {
    fn process(&mut self, x: f32) -> f32 {
        self.process(x)
    }

    fn set(&mut self, drive: f32, tone: f32, level_db: f32) {
        self.set(drive, tone, level_db);
    }

    fn reset(&mut self) {
        self.reset();
    }
}

impl DrivePedal for Fuzz {
    fn process(&mut self, x: f32) -> f32 {
        self.process(x)
    }

    fn set(&mut self, fuzz: f32, tone: f32, level_db: f32) {
        self.set(fuzz, tone, level_db);
    }

    fn reset(&mut self) {
        self.reset();
    }
}

/// The node of a [`DrivePedal`].
struct DriveNode<P> {
    pedal: P,
    latency: usize,
    /// Drive, tone, level (dB).
    values: [f32; 3],
    info: Vec<ParamInfo>,
}

impl<P> DriveNode<P> {
    fn new(pedal: P, latency: usize, kind: NodeKind, shape: &Shape) -> Self {
        Self {
            pedal,
            latency,
            values: [0.0; 3],
            info: kind.params(shape),
        }
    }
}

impl<P: DrivePedal> Processor for DriveNode<P> {
    fn process(&mut self, inputs: &[Bus<'_>], outputs: &mut [BusMut<'_>], frames: usize) {
        let pedal = std::slice::from_mut(&mut self.pedal);
        per_channel(pedal, inputs, outputs, frames, P::process);
    }

    fn reset(&mut self) {
        self.pedal.reset();
    }

    fn latency(&self) -> usize {
        self.latency
    }

    fn set_param(&mut self, index: usize, value: f32) {
        let Some(v) = sanitise(&self.info, index, value) else {
            return;
        };
        self.values[index] = v;
        let [drive, tone, level_db] = self.values;
        self.pedal.set(drive, tone, level_db);
    }
}

/// A pedal that plays all its channels at once: one, or left and right.
trait Pedal: Send + 'static {
    /// Processes one sample of each channel.
    fn process<const N: usize>(&mut self, x: [f32; N]) -> [f32; N];
    /// Sets the parameters, in the catalogue's order; those that are not there are 0.
    fn set(&mut self, values: [f32; 4]);
    fn reset(&mut self);
}

impl Pedal for Compressor {
    fn process<const N: usize>(&mut self, x: [f32; N]) -> [f32; N] {
        self.process(x)
    }

    fn set(&mut self, [sustain, attack_ms, mix, level_db]: [f32; 4]) {
        self.set(sustain, attack_ms, mix, level_db);
    }

    fn reset(&mut self) {
        self.reset();
    }
}

impl Pedal for Chorus {
    fn process<const N: usize>(&mut self, x: [f32; N]) -> [f32; N] {
        self.process(x)
    }

    fn set(&mut self, [rate_hz, depth, mix, _]: [f32; 4]) {
        self.set(rate_hz, depth, mix);
    }

    fn reset(&mut self) {
        self.reset();
    }
}

impl Pedal for Phaser {
    fn process<const N: usize>(&mut self, x: [f32; N]) -> [f32; N] {
        self.process(x)
    }

    fn set(&mut self, [rate_hz, depth, feedback, mix]: [f32; 4]) {
        self.set(rate_hz, depth, feedback, mix);
    }

    fn reset(&mut self) {
        self.reset();
    }
}

impl Pedal for Tremolo {
    fn process<const N: usize>(&mut self, x: [f32; N]) -> [f32; N] {
        self.process(x)
    }

    fn set(&mut self, [rate_hz, depth, wave, auto_pan]: [f32; 4]) {
        self.set(rate_hz, depth, Wave::from_value(wave), auto_pan > 0.5);
    }

    fn reset(&mut self) {
        self.reset();
    }
}

/// The node of a [`Pedal`].
struct PedalNode<P> {
    pedal: P,
    values: [f32; 4],
    info: Vec<ParamInfo>,
}

impl<P> PedalNode<P> {
    fn new(pedal: P, kind: NodeKind, shape: &Shape) -> Self {
        Self {
            pedal,
            values: [0.0; 4],
            info: kind.params(shape),
        }
    }
}

impl<P: Pedal> Processor for PedalNode<P> {
    fn process(&mut self, inputs: &[Bus<'_>], outputs: &mut [BusMut<'_>], frames: usize) {
        let pedal = &mut self.pedal;
        if outputs.first().is_some_and(|o| o.channels() == 2) {
            stereo(inputs, outputs, frames, |x| pedal.process(x));
        } else {
            let pedal = std::slice::from_mut(pedal);
            per_channel(pedal, inputs, outputs, frames, |p, x| p.process([x])[0]);
        }
    }

    fn reset(&mut self) {
        self.pedal.reset();
    }

    fn set_param(&mut self, index: usize, value: f32) {
        if let Some(v) = sanitise(&self.info, index, value) {
            self.values[index] = v;
            self.pedal.set(self.values);
        }
    }
}

/// The delay pedal. In stereo it has a delay line per channel, which echo side by side or to
/// and fro (ping-pong).
pub struct DelayNode {
    delays: Channels<Delay>,
    /// 0 = side by side, 1 = ping-pong.
    ping_pong: Smoothed,
    /// Time (ms), feedback, mix.
    values: [f32; 3],
    info: Vec<ParamInfo>,
}

impl Processor for DelayNode {
    fn process(&mut self, inputs: &[Bus<'_>], outputs: &mut [BusMut<'_>], frames: usize) {
        let ping_pong = &mut self.ping_pong;
        match &mut self.delays {
            Channels::Mono(delay) => {
                let delay = std::slice::from_mut(delay);
                per_channel(delay, inputs, outputs, frames, Delay::process);
            }
            Channels::Stereo(pair) => stereo(inputs, outputs, frames, |x| {
                Delay::process_stereo(pair, x, ping_pong.tick())
            }),
        }
    }

    fn reset(&mut self) {
        for d in self.delays.as_mut_slice() {
            d.reset();
        }
        let t = self.ping_pong.target();
        self.ping_pong.set_immediate(t);
    }

    fn set_param(&mut self, index: usize, value: f32) {
        let Some(v) = sanitise(&self.info, index, value) else {
            return;
        };
        if index == 3 {
            self.ping_pong.set_target(v);
            return;
        }
        self.values[index] = v;
        let [t, f, m] = self.values;
        for d in self.delays.as_mut_slice() {
            d.set(t, f, m);
        }
    }
}

/// The reverb pedal. In stereo both channels play in one room, which answers on both sides.
pub struct ReverbNode {
    reverbs: Channels<Reverb>,
    /// Size, damping, mix.
    values: [f32; 3],
    info: Vec<ParamInfo>,
}

impl Processor for ReverbNode {
    fn process(&mut self, inputs: &[Bus<'_>], outputs: &mut [BusMut<'_>], frames: usize) {
        match &mut self.reverbs {
            Channels::Mono(reverb) => {
                let reverb = std::slice::from_mut(reverb);
                per_channel(reverb, inputs, outputs, frames, Reverb::process);
            }
            Channels::Stereo([left, right]) => stereo(inputs, outputs, frames, |[l, r]| {
                let mid = (l + r) * 0.5;
                [left.process_send(l, mid), right.process_send(r, mid)]
            }),
        }
    }

    fn reset(&mut self) {
        for r in self.reverbs.as_mut_slice() {
            r.reset();
        }
    }

    fn set_param(&mut self, index: usize, value: f32) {
        let Some(v) = sanitise(&self.info, index, value) else {
            return;
        };
        self.values[index] = v;
        let [s, d, m] = self.values;
        for r in self.reverbs.as_mut_slice() {
            r.set(s, d, m);
        }
    }
}

/// The three-band EQ pedal.
pub struct EqNode {
    tones: Vec<ToneStack>,
    values: [f32; 3],
    info: Vec<ParamInfo>,
}

impl Processor for EqNode {
    fn process(&mut self, inputs: &[Bus<'_>], outputs: &mut [BusMut<'_>], frames: usize) {
        per_channel(&mut self.tones, inputs, outputs, frames, ToneStack::process);
    }

    fn reset(&mut self) {
        for t in &mut self.tones {
            t.reset();
        }
    }

    fn set_param(&mut self, index: usize, value: f32) {
        let Some(v) = sanitise(&self.info, index, value) else {
            return;
        };
        self.values[index] = v;
        let [b, m, t] = self.values;
        for tone in &mut self.tones {
            tone.set_gains_db(b, m, t);
        }
    }
}

/// The A/B-Y box: `mode` 0 sends to A, 1 to B, 2 to both; switching fades.
pub struct SplitNode {
    gains: [Smoothed; 2],
}

impl Processor for SplitNode {
    fn process(&mut self, inputs: &[Bus<'_>], outputs: &mut [BusMut<'_>], frames: usize) {
        let Some(input) = inputs.first() else { return };
        for i in 0..frames {
            let g = [self.gains[0].tick(), self.gains[1].tick()];
            for (out, g) in outputs.iter_mut().zip(g) {
                for ch in 0..out.channels() {
                    out.channel_mut(ch)[i] = input.channel(ch)[i] * g;
                }
            }
        }
    }

    fn reset(&mut self) {
        for g in &mut self.gains {
            let t = g.target();
            g.set_immediate(t);
        }
    }

    fn set_param(&mut self, index: usize, value: f32) {
        if index != 0 || value.is_nan() {
            return;
        }
        let (a, b) = match value.round().clamp(0.0, 2.0) as u32 {
            0 => (1.0, 0.0),
            1 => (0.0, 1.0),
            _ => (1.0, 1.0),
        };
        self.gains[0].set_target(a);
        self.gains[1].set_target(b);
    }
}

/// The mixer: the sum of its inputs, each with a level and, in stereo, a pan.
///
/// The pan is a balance: in the middle both sides play in full, and turning it towards one
/// side fades out the other. So it never makes an input louder.
pub struct MixNode {
    levels: Vec<Smoothed>,
    /// -1 = left, 0 = middle, 1 = right. Stays in the middle in mono.
    pans: Vec<Smoothed>,
    info: Vec<ParamInfo>,
}

impl Processor for MixNode {
    fn process(&mut self, inputs: &[Bus<'_>], outputs: &mut [BusMut<'_>], frames: usize) {
        let Some(output) = outputs.first_mut() else {
            return;
        };
        let channels = output.channels();
        for i in 0..frames {
            let mut sum = [0.0_f32; 2];
            let controls = self.levels.iter_mut().zip(self.pans.iter_mut());
            for (input, (level, pan)) in inputs.iter().zip(controls) {
                let g = level.tick();
                let p = pan.tick();
                let sides = [g * (1.0 - p).min(1.0), g * (1.0 + p).min(1.0)];
                for (ch, s) in sum.iter_mut().enumerate().take(channels) {
                    *s += input.channel(ch)[i] * sides[ch];
                }
            }
            for (ch, s) in sum.iter().enumerate().take(channels) {
                output.channel_mut(ch)[i] = *s;
            }
        }
    }

    fn reset(&mut self) {
        for s in self.levels.iter_mut().chain(&mut self.pans) {
            let t = s.target();
            s.set_immediate(t);
        }
    }

    fn set_param(&mut self, index: usize, value: f32) {
        let Some(v) = sanitise(&self.info, index, value) else {
            return;
        };
        let inputs = self.levels.len();
        if let Some(level) = self.levels.get_mut(index) {
            level.set_target(db_to_gain(v));
        } else if let Some(pan) = self.pans.get_mut(index - inputs) {
            pan.set_target(v);
        }
    }
}

/// Takes a stereo signal apart: its left side to the first output, its right to the second.
pub struct LeftRightSplitNode;

impl Processor for LeftRightSplitNode {
    fn process(&mut self, inputs: &[Bus<'_>], outputs: &mut [BusMut<'_>], frames: usize) {
        let Some(input) = inputs.first() else { return };
        for (side, output) in outputs.iter_mut().enumerate() {
            output.channel_mut(0)[..frames].copy_from_slice(&input.channel(side)[..frames]);
        }
    }

    fn reset(&mut self) {}
}

/// Makes a stereo signal: the first input plays on the left, the second on the right.
pub struct LeftRightJoinNode;

impl Processor for LeftRightJoinNode {
    fn process(&mut self, inputs: &[Bus<'_>], outputs: &mut [BusMut<'_>], frames: usize) {
        let Some(output) = outputs.first_mut() else {
            return;
        };
        for (side, input) in inputs.iter().enumerate() {
            output.channel_mut(side)[..frames].copy_from_slice(&input.channel(0)[..frames]);
        }
    }

    fn reset(&mut self) {}
}

/// The device output, always a pair of channels (a mono cable plays on both): level and peak
/// meter.
pub struct OutputNode {
    info: Vec<ParamInfo>,
    level: Smoothed,
    peak: f32,
}

impl OutputNode {
    fn new(info: Vec<ParamInfo>, sample_rate: f32) -> Self {
        Self {
            info,
            level: Smoothed::new(1.0, GAIN_SMOOTH_MS, sample_rate),
            peak: 0.0,
        }
    }

    /// Peak level since the last call, linear.
    pub fn take_peak(&mut self) -> f32 {
        std::mem::take(&mut self.peak)
    }
}

impl Processor for OutputNode {
    fn process(&mut self, inputs: &[Bus<'_>], outputs: &mut [BusMut<'_>], frames: usize) {
        let (Some(input), Some(output)) = (inputs.first(), outputs.first_mut()) else {
            return;
        };
        let (l_in, r_in) = (input.channel(0), input.channel(1));
        let (l_out, mut r_out) = output.split();
        for i in 0..frames {
            let g = self.level.tick();
            l_out[i] = l_in[i] * g;
            let mut level = l_out[i].abs();
            if let Some(r_out) = r_out.as_deref_mut() {
                r_out[i] = r_in[i] * g;
                level = level.max(r_out[i].abs());
            }
            self.peak = self.peak.max(level);
        }
    }

    fn reset(&mut self) {
        let t = self.level.target();
        self.level.set_immediate(t);
        self.peak = 0.0;
    }

    fn set_param(&mut self, index: usize, value: f32) {
        if let Some(v) = sanitise(&self.info, index, value) {
            self.level.set_target(db_to_gain(v));
        }
    }
}

/// The safety limiter after each pair of device output channels (not a node). Both turn down
/// together.
pub struct SafetyLimiter(pub Limiter);

impl Processor for SafetyLimiter {
    fn process(&mut self, inputs: &[Bus<'_>], outputs: &mut [BusMut<'_>], frames: usize) {
        let (Some(input), Some(output)) = (inputs.first(), outputs.first_mut()) else {
            return;
        };
        let (l_in, r_in) = (input.channel(0), input.channel(1));
        match output.split() {
            (out, None) => {
                for i in 0..frames {
                    out[i] = self.0.process(l_in[i]);
                }
            }
            (l_out, Some(r_out)) => {
                for i in 0..frames {
                    (l_out[i], r_out[i]) = self.0.process_stereo(l_in[i], r_in[i]);
                }
            }
        }
    }

    fn reset(&mut self) {
        self.0.reset();
    }
}
