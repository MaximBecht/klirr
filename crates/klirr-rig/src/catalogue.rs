//! The factory node types: what each looks like (configuration, ports, parameters) and how
//! it is built. The table is exported as JSON for the web UI to mirror.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

use klirr_dsp::gate::OFF_DB;
use klirr_dsp::{Param, ParamInfo};
use klirr_graph::{Config, ConfigValue, Factory, NodeSpec, PortSpec, Processor};
use klirr_nam::Model;
use serde::Serialize;

use crate::looper::LooperNode;
use crate::models::{ModelStore, NAM_PREFIX};
use crate::nodes::{self, NamNode};
use crate::player::{PlayerNode, Recordings};

/// Highest device channel a node can be bound to.
pub const MAX_DEVICE_CHANNEL: i64 = 63;

/// The kinds of node.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum NodeKind {
    /// Device input: trim, meter; the tuner listens here.
    Input,
    /// Noise gate pedal.
    Gate,
    /// Compressor pedal.
    Compressor,
    /// Overdrive pedal.
    Overdrive,
    /// Fuzz pedal.
    Fuzz,
    /// Amp head: clean / crunch / high gain, tone stack and master.
    Amp,
    /// Speaker cabinet: 1×12, 4×12 or a custom impulse response.
    Cab,
    /// Chorus (and vibrato) pedal.
    Chorus,
    /// Phaser pedal.
    Phaser,
    /// Tremolo pedal; in stereo also auto-pan.
    Tremolo,
    /// Delay pedal.
    Delay,
    /// Reverb pedal.
    Reverb,
    /// Three-band EQ pedal.
    Eq,
    /// A/B-Y box: one input to two outputs.
    Split,
    /// Mixer: two to four inputs to one output.
    Mix,
    /// Stereo to its left and right side, each in mono.
    LeftRightSplit,
    /// Two mono signals to the left and right side of a stereo one.
    LeftRightJoin,
    /// Looper pedal: records a phrase and plays it over and over.
    Looper,
    /// Sample player: plays a recording into the signal.
    Player,
    /// Analyzer: how loud the signal is.
    Level,
    /// Analyzer: the frequencies in the signal.
    Spectrum,
    /// Analyzer: how the left and right side differ.
    Stereo,
    /// Analyzer: what one signal, which plays on, has over another.
    Compare,
    /// Analyzer: the shape of the wave.
    Oscilloscope,
    /// Device output: level, meter.
    Output,
    /// Neural Amp Modeler model. Not one node type but one for each model ([`NAM_PREFIX`] then
    /// the model's id), so not in [`NodeKind::ALL`].
    Nam,
}

/// Where a node type belongs in the editor's menus.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Category {
    /// Device inputs.
    Input,
    /// Device outputs.
    Output,
    /// Amp heads.
    Amp,
    /// Stompboxes.
    Pedal,
    /// Speaker cabinets.
    Cab,
    /// Splitters and mixers.
    Utility,
    /// What shows the signal and leaves it as it is.
    Analyzer,
}

/// One configuration key of a node type.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ConfigDef {
    /// A flag.
    Bool {
        /// Key.
        key: &'static str,
        /// Value when the key is missing.
        default: bool,
    },
    /// A whole number in a range.
    Integer {
        /// Key.
        key: &'static str,
        /// Smallest value.
        min: i64,
        /// Largest value.
        max: i64,
        /// Value when the key is missing.
        default: i64,
    },
    /// A text.
    Text {
        /// Key.
        key: &'static str,
        /// Value when the key is missing.
        default: &'static str,
    },
}

impl ConfigDef {
    fn key(&self) -> &'static str {
        match self {
            Self::Bool { key, .. } | Self::Integer { key, .. } | Self::Text { key, .. } => key,
        }
    }
}

const STEREO: ConfigDef = ConfigDef::Bool {
    key: "stereo",
    default: false,
};
const CHANNEL: ConfigDef = ConfigDef::Integer {
    key: "channel",
    min: 0,
    max: MAX_DEVICE_CHANNEL,
    default: 0,
};
const INPUTS: ConfigDef = ConfigDef::Integer {
    key: "inputs",
    min: 2,
    max: 4,
    default: 2,
};
/// The recording a sample player plays: the key it was loaded under.
const SAMPLE: ConfigDef = ConfigDef::Text {
    key: "sample",
    default: "",
};

/// The custom impulse response a cabinet has: the key it was loaded under.
const IR: ConfigDef = ConfigDef::Text {
    key: "ir",
    default: "",
};

/// The key of the recording a sample player with `config` plays.
pub(crate) fn sample_key(config: &Config) -> &str {
    text(config, SAMPLE.key())
}

/// The key of the custom impulse response a cabinet with `config` has.
pub(crate) fn ir_key(config: &Config) -> &str {
    text(config, IR.key())
}

fn text<'a>(config: &'a Config, key: &str) -> &'a str {
    match config.get(key) {
        Some(ConfigValue::Text(text)) => text,
        _ => "",
    }
}

/// A node's configuration, checked and with defaults filled in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Shape {
    /// Stereo ports (`stereo`).
    pub stereo: bool,
    /// First device channel (`channel`), for input and output nodes.
    pub channel: usize,
    /// Number of inputs (`inputs`), for the mixer.
    pub inputs: usize,
}

impl Shape {
    /// Channels of the node's ports: 1 or 2.
    pub fn channels(&self) -> usize {
        if self.stereo { 2 } else { 1 }
    }
}

fn renamed(name: &'static str, param: Param) -> ParamInfo {
    ParamInfo {
        name,
        ..param.info()
    }
}

fn level(name: &'static str, default: f32) -> ParamInfo {
    ParamInfo {
        name,
        min: -60.0,
        max: 12.0,
        default,
        unit: "dB",
        stepped: false,
    }
}

fn plain(name: &'static str, min: f32, max: f32, default: f32, unit: &'static str) -> ParamInfo {
    ParamInfo {
        name,
        min,
        max,
        default,
        unit,
        stepped: false,
    }
}

/// A choice between two, 0 and 1; starts at 0.
fn switch(name: &'static str) -> ParamInfo {
    ParamInfo {
        stepped: true,
        ..plain(name, 0.0, 1.0, 0.0, "")
    }
}

/// The looper's actions: the footswitch, which records, plays and overdubs by turns, and its
/// other buttons (see [`klirr_dsp::looper::Looper`]).
pub const LOOPER_ACTIONS: [&str; 4] = ["press", "stop", "undo", "clear"];

/// The sample player's actions: play from the start, and stop.
pub const PLAYER_ACTIONS: [&str; 2] = ["play", "stop"];

/// Mixer input level names, by input.
pub const MIX_LEVELS: [&str; 4] = ["in_db", "in2_db", "in3_db", "in4_db"];
/// Mixer pan names, by input (in stereo).
pub const MIX_PANS: [&str; 4] = ["pan", "pan2", "pan3", "pan4"];
/// Mixer input port names, by input.
pub const MIX_INPUTS: [&str; 4] = ["in", "in2", "in3", "in4"];

impl NodeKind {
    /// Every factory node type, in menu order.
    pub const ALL: [Self; 25] = [
        Self::Input,
        Self::Gate,
        Self::Compressor,
        Self::Overdrive,
        Self::Fuzz,
        Self::Amp,
        Self::Cab,
        Self::Chorus,
        Self::Phaser,
        Self::Tremolo,
        Self::Delay,
        Self::Reverb,
        Self::Eq,
        Self::Looper,
        Self::Player,
        Self::Split,
        Self::Mix,
        Self::LeftRightSplit,
        Self::LeftRightJoin,
        Self::Level,
        Self::Spectrum,
        Self::Stereo,
        Self::Compare,
        Self::Oscilloscope,
        Self::Output,
    ];

    /// The type's key in graph descriptions (for [`NodeKind::Nam`], without a model's id).
    pub fn key(self) -> &'static str {
        match self {
            Self::Input => "input",
            Self::Gate => "gate",
            Self::Compressor => "compressor",
            Self::Overdrive => "overdrive",
            Self::Fuzz => "fuzz",
            Self::Amp => "amp",
            Self::Cab => "cab",
            Self::Chorus => "chorus",
            Self::Phaser => "phaser",
            Self::Tremolo => "tremolo",
            Self::Delay => "delay",
            Self::Reverb => "reverb",
            Self::Eq => "eq",
            Self::Looper => "looper",
            Self::Player => "player",
            Self::Split => "split",
            Self::Mix => "mix",
            Self::LeftRightSplit => "lr_split",
            Self::LeftRightJoin => "lr_join",
            Self::Level => "level",
            Self::Spectrum => "spectrum",
            Self::Stereo => "stereo",
            Self::Compare => "compare",
            Self::Oscilloscope => "oscilloscope",
            Self::Output => "output",
            Self::Nam => "nam",
        }
    }

    /// The factory type with `key`.
    pub fn from_key(key: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|k| k.key() == key)
    }

    /// Name shown in the editor.
    pub fn label(self) -> &'static str {
        match self {
            Self::Input => "Input",
            Self::Gate => "Noise Gate",
            Self::Compressor => "Compressor",
            Self::Overdrive => "Overdrive",
            Self::Fuzz => "Fuzz",
            Self::Amp => "Amp",
            Self::Cab => "Cabinet",
            Self::Chorus => "Chorus",
            Self::Phaser => "Phaser",
            Self::Tremolo => "Tremolo",
            Self::Delay => "Delay",
            Self::Reverb => "Reverb",
            Self::Eq => "EQ",
            Self::Looper => "Looper",
            Self::Player => "Sample Player",
            Self::Split => "A/B-Y",
            Self::Mix => "Mixer",
            Self::LeftRightSplit => "Left/Right Split",
            Self::LeftRightJoin => "Left/Right Join",
            Self::Level => "Level",
            Self::Spectrum => "Spectrum",
            Self::Stereo => "Stereo",
            Self::Compare => "Compare",
            Self::Oscilloscope => "Oscilloscope",
            Self::Output => "Output",
            Self::Nam => "NAM Model",
        }
    }

    /// Menu category (a NAM model's own may be another: see [`crate::ModelInfo::gear_type`]).
    pub fn category(self) -> Category {
        match self {
            Self::Input => Category::Input,
            Self::Output => Category::Output,
            Self::Amp | Self::Nam => Category::Amp,
            Self::Cab => Category::Cab,
            Self::Gate
            | Self::Compressor
            | Self::Overdrive
            | Self::Fuzz
            | Self::Chorus
            | Self::Phaser
            | Self::Tremolo
            | Self::Delay
            | Self::Reverb
            | Self::Eq
            | Self::Looper
            | Self::Player => Category::Pedal,
            Self::Split | Self::Mix | Self::LeftRightSplit | Self::LeftRightJoin => {
                Category::Utility
            }
            Self::Level | Self::Spectrum | Self::Stereo | Self::Compare | Self::Oscilloscope => {
                Category::Analyzer
            }
        }
    }

    /// Configuration keys.
    pub fn config(self) -> &'static [ConfigDef] {
        match self {
            Self::Input => &[STEREO, CHANNEL],
            Self::Output => &[CHANNEL],
            Self::Mix => &[STEREO, INPUTS],
            Self::Player => &[STEREO, SAMPLE],
            Self::Cab => &[IR],
            Self::Gate
            | Self::Compressor
            | Self::Chorus
            | Self::Phaser
            | Self::Tremolo
            | Self::Delay
            | Self::Reverb
            | Self::Eq
            | Self::Looper
            | Self::Split
            | Self::Level
            | Self::Spectrum
            | Self::Stereo
            | Self::Compare
            | Self::Oscilloscope => &[STEREO],
            Self::Overdrive
            | Self::Fuzz
            | Self::Amp
            | Self::Nam
            | Self::LeftRightSplit
            | Self::LeftRightJoin => &[],
        }
    }

    /// Checks `config` and fills in defaults.
    ///
    /// # Errors
    ///
    /// For an unknown key, a value of the wrong type or one out of range.
    pub fn shape(self, config: &Config) -> Result<Shape, String> {
        let defs = self.config();
        if let Some(key) = config
            .keys()
            .find(|k| !defs.iter().any(|d| d.key() == k.as_str()))
        {
            return Err(format!("{} has no setting \"{key}\"", self.label()));
        }
        let mut shape = Shape {
            stereo: false,
            channel: 0,
            inputs: 2,
        };
        for def in defs {
            let value = config.get(def.key());
            match *def {
                ConfigDef::Bool { key, default } => {
                    let v = match value {
                        None => default,
                        Some(ConfigValue::Bool(b)) => *b,
                        Some(_) => return Err(format!("setting \"{key}\" must be true or false")),
                    };
                    shape.stereo = v;
                }
                ConfigDef::Integer {
                    key,
                    min,
                    max,
                    default,
                } => {
                    let v = match value {
                        None => default,
                        Some(ConfigValue::Number(n))
                            if n.fract() == 0.0 && (min as f64..=max as f64).contains(n) =>
                        {
                            *n as i64
                        }
                        Some(_) => {
                            return Err(format!(
                                "setting \"{key}\" must be a whole number from {min} to {max}"
                            ));
                        }
                    };
                    match key {
                        "channel" => shape.channel = v as usize,
                        _ => shape.inputs = v as usize,
                    }
                }
                ConfigDef::Text { key, .. } => {
                    if !matches!(value, None | Some(ConfigValue::Text(_))) {
                        return Err(format!("setting \"{key}\" must be a text"));
                    }
                }
            }
        }
        Ok(shape)
    }

    /// The ports for `shape`, including the ones bound to the device.
    pub fn ports(self, shape: &Shape) -> Vec<PortSpec> {
        let ch = shape.channels();
        match self {
            Self::Input => vec![
                PortSpec::device_input("device", ch, shape.channel),
                PortSpec::output("out", ch),
            ],
            Self::Output => vec![
                PortSpec::input("in", 2),
                PortSpec::device_output("device", 2, shape.channel),
            ],
            Self::Overdrive | Self::Fuzz | Self::Amp | Self::Cab | Self::Nam => {
                vec![PortSpec::input("in", 1), PortSpec::output("out", 1)]
            }
            Self::Gate
            | Self::Compressor
            | Self::Chorus
            | Self::Phaser
            | Self::Tremolo
            | Self::Delay
            | Self::Reverb
            | Self::Eq
            | Self::Looper
            | Self::Player
            | Self::Level
            | Self::Spectrum
            | Self::Stereo
            | Self::Oscilloscope => {
                vec![PortSpec::input("in", ch), PortSpec::output("out", ch)]
            }
            Self::Compare => vec![
                PortSpec::input("in", ch),
                PortSpec::input("in2", ch),
                PortSpec::output("out", ch),
            ],
            Self::Split => vec![
                PortSpec::input("in", ch),
                PortSpec::output("out_a", ch),
                PortSpec::output("out_b", ch),
            ],
            Self::Mix => MIX_INPUTS[..shape.inputs]
                .iter()
                .map(|id| PortSpec::input(id, ch))
                .chain([PortSpec::output("out", ch)])
                .collect(),
            // Named as on the A/B-Y and the mixer, so that cables stay in when an editor
            // switches one for the other.
            Self::LeftRightSplit => vec![
                PortSpec::input("in", 2),
                PortSpec::output("out_a", 1),
                PortSpec::output("out_b", 1),
            ],
            Self::LeftRightJoin => vec![
                PortSpec::input("in", 1),
                PortSpec::input("in2", 1),
                PortSpec::output("out", 2),
            ],
        }
    }

    /// The parameters for `shape`; a parameter's index is its position.
    pub fn params(self, shape: &Shape) -> Vec<ParamInfo> {
        match self {
            Self::Input => vec![renamed("trim_db", Param::InputGainDb)],
            Self::Gate => vec![plain("threshold_db", OFF_DB, -20.0, -60.0, "dB")],
            Self::Compressor => vec![
                plain("sustain", 0.0, 1.0, 0.5, ""),
                plain("attack_ms", 1.0, 50.0, 5.0, "ms"),
                plain("mix", 0.0, 1.0, 1.0, ""),
                plain("level_db", -24.0, 24.0, 0.0, "dB"),
            ],
            Self::Overdrive => vec![
                plain("drive", 0.0, 1.0, 0.5, ""),
                plain("tone", 0.0, 1.0, 0.5, ""),
                plain("level_db", -24.0, 24.0, 0.0, "dB"),
            ],
            Self::Fuzz => vec![
                plain("fuzz", 0.0, 1.0, 0.5, ""),
                plain("tone", 0.0, 1.0, 0.5, ""),
                plain("level_db", -24.0, 24.0, 0.0, "dB"),
            ],
            Self::Amp => vec![
                renamed("channel", Param::Channel),
                renamed("gain", Param::Gain),
                renamed("bass_db", Param::BassDb),
                renamed("mid_db", Param::MidDb),
                renamed("treble_db", Param::TrebleDb),
                renamed("master_db", Param::MasterDb),
            ],
            Self::Cab => vec![renamed("cabinet", Param::Cabinet)],
            Self::Chorus => vec![
                plain("rate_hz", 0.1, 10.0, 0.8, "Hz"),
                plain("depth", 0.0, 1.0, 0.5, ""),
                plain("mix", 0.0, 1.0, 0.5, ""),
            ],
            Self::Phaser => vec![
                plain("rate_hz", 0.05, 8.0, 0.4, "Hz"),
                plain("depth", 0.0, 1.0, 0.7, ""),
                plain("feedback", 0.0, 1.0, 0.3, ""),
                plain("mix", 0.0, 1.0, 0.5, ""),
            ],
            Self::Tremolo => [
                plain("rate_hz", 0.5, 15.0, 5.0, "Hz"),
                plain("depth", 0.0, 1.0, 0.5, ""),
                switch("wave"),
            ]
            .into_iter()
            .chain(shape.stereo.then(|| switch("auto_pan")))
            .collect(),
            Self::Delay => [
                renamed("time_ms", Param::DelayTimeMs),
                renamed("feedback", Param::DelayFeedback),
                plain("mix", 0.0, 1.0, 0.35, ""),
            ]
            .into_iter()
            .chain(shape.stereo.then(|| switch("ping_pong")))
            .collect(),
            Self::Reverb => vec![
                renamed("size", Param::ReverbSize),
                renamed("damping", Param::ReverbDamping),
                plain("mix", 0.0, 1.0, 0.3, ""),
            ],
            Self::Eq => vec![
                renamed("bass_db", Param::BassDb),
                renamed("mid_db", Param::MidDb),
                renamed("treble_db", Param::TrebleDb),
            ],
            Self::Split => vec![ParamInfo {
                name: "mode",
                min: 0.0,
                max: 2.0,
                default: 2.0,
                unit: "",
                stepped: true,
            }],
            Self::Mix => MIX_LEVELS[..shape.inputs]
                .iter()
                .map(|name| level(name, 0.0))
                .chain(
                    MIX_PANS[..if shape.stereo { shape.inputs } else { 0 }]
                        .iter()
                        .map(|name| plain(name, -1.0, 1.0, 0.0, "")),
                )
                .collect(),
            Self::LeftRightSplit
            | Self::LeftRightJoin
            | Self::Level
            | Self::Spectrum
            | Self::Stereo
            | Self::Compare
            | Self::Oscilloscope => Vec::new(),
            Self::Looper | Self::Output => vec![level("level_db", 0.0)],
            Self::Player => vec![
                level("level_db", 0.0),
                ParamInfo {
                    default: 1.0,
                    ..switch("loop")
                },
            ],
            Self::Nam => vec![
                plain("input_db", -24.0, 24.0, 0.0, "dB"),
                plain("output_db", -24.0, 24.0, 0.0, "dB"),
            ],
        }
    }

    /// What a node can be told to do; an action's index is its position.
    pub fn actions(self) -> &'static [&'static str] {
        match self {
            Self::Looper => &LOOPER_ACTIONS,
            Self::Player => &PLAYER_ACTIONS,
            _ => &[],
        }
    }

    /// Index of parameter `name` (for types whose parameters do not depend on the shape).
    pub fn param_index(self, name: &str) -> Option<usize> {
        let shape = self.shape(&Config::new()).ok()?;
        self.params(&shape).iter().position(|p| p.name == name)
    }
}

/// The custom cabinet IRs, prepared for the rig's sample rate, by the key a cabinet's `ir`
/// setting has for them, shared between the control half (which loads them) and the factory
/// (which gives them to the cabinets it builds). Both live off the audio thread.
#[derive(Clone, Debug, Default)]
pub(crate) struct SharedIrs(Arc<Mutex<HashMap<String, Arc<[f32]>>>>);

impl SharedIrs {
    pub(crate) fn insert(&self, key: &str, ir: Vec<f32>) {
        let mut all = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        all.insert(key.to_owned(), ir.into());
    }

    fn get(&self, key: &str) -> Option<Arc<[f32]>> {
        let all = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        all.get(key).cloned()
    }
}

/// The [`Factory`] for the rig graph: builds the node types of [`NodeKind`], with the NAM
/// models that are loaded.
#[derive(Clone, Debug, Default)]
pub struct RigFactory {
    pub(crate) custom_irs: SharedIrs,
    pub(crate) models: ModelStore,
    pub(crate) recordings: Recordings,
}

impl RigFactory {
    /// The model of a NAM node type; None for any other type.
    fn model(&self, node_type: &str) -> Result<Option<Arc<Model>>, String> {
        let Some(id) = node_type.strip_prefix(NAM_PREFIX) else {
            return Ok(None);
        };
        match self.models.get(id) {
            Some(model) => Ok(Some(model)),
            None => Err(format!("the NAM model {id} is not loaded")),
        }
    }
}

fn kind_of(node_type: &str) -> Result<NodeKind, String> {
    if node_type.starts_with(NAM_PREFIX) {
        return Ok(NodeKind::Nam);
    }
    NodeKind::from_key(node_type).ok_or_else(|| format!("unknown node type \"{node_type}\""))
}

impl Factory for RigFactory {
    fn spec(&self, node_type: &str, config: &Config) -> Result<NodeSpec, String> {
        let kind = kind_of(node_type)?;
        let shape = kind.shape(config)?;
        self.model(node_type)?;
        Ok(NodeSpec {
            ports: kind.ports(&shape),
            params: kind
                .params(&shape)
                .iter()
                .map(|p| p.name.to_owned())
                .collect(),
            actions: kind.actions().iter().map(|&a| a.to_owned()).collect(),
            holds_sound: matches!(kind, NodeKind::Looper | NodeKind::Player),
        })
    }

    fn build(
        &self,
        node_type: &str,
        config: &Config,
        sample_rate: f32,
    ) -> Result<Box<dyn Processor>, String> {
        let kind = kind_of(node_type)?;
        let shape = kind.shape(config)?;
        let mut node: Box<dyn Processor> = match self.model(node_type)? {
            Some(model) => Box::new(NamNode::new(&model, sample_rate)),
            None if kind == NodeKind::Looper => {
                let node = LooperNode::new(&shape, sample_rate);
                Box::new(node.map_err(|_| "there is not enough memory for another looper")?)
            }
            None if kind == NodeKind::Player => {
                let recording = self.recordings.get(sample_key(config));
                Box::new(PlayerNode::new(&shape, sample_rate, recording))
            }
            None => {
                let custom_ir = self.custom_irs.get(ir_key(config));
                nodes::build(kind, &shape, sample_rate, custom_ir.as_deref())
            }
        };
        for (i, p) in kind.params(&shape).iter().enumerate() {
            node.set_param(i, p.default);
        }
        node.reset();
        Ok(node)
    }
}

#[derive(Serialize)]
struct PortJson {
    id: String,
    direction: &'static str,
    channels: usize,
}

#[derive(Serialize)]
struct ParamJson {
    name: &'static str,
    min: f32,
    max: f32,
    default: f32,
    unit: &'static str,
    stepped: bool,
}

#[derive(Serialize)]
struct TypeJson<'a> {
    #[serde(rename = "type")]
    node_type: &'a str,
    label: &'static str,
    category: Category,
    config: &'static [ConfigDef],
    ports: Vec<PortJson>,
    params: Vec<ParamJson>,
    actions: &'static [&'static str],
}

fn type_json<'a>(node_type: &'a str, kind: NodeKind, shape: &Shape) -> TypeJson<'a> {
    TypeJson {
        node_type,
        label: kind.label(),
        category: kind.category(),
        config: kind.config(),
        ports: kind
            .ports(shape)
            .into_iter()
            .filter(|p| p.device.is_none())
            .map(|p| PortJson {
                direction: match p.direction {
                    klirr_graph::Direction::In => "in",
                    klirr_graph::Direction::Out => "out",
                },
                id: p.id,
                channels: p.channels,
            })
            .collect(),
        params: kind
            .params(shape)
            .into_iter()
            .map(|p| ParamJson {
                name: p.name,
                min: p.min,
                max: p.max,
                default: p.default,
                unit: p.unit,
                stepped: p.stepped,
            })
            .collect(),
        actions: kind.actions(),
    }
}

/// The catalogue as JSON, for the web UI to mirror: every type with its configuration keys,
/// its patchable ports and parameters for the default configuration, and its actions.
///
/// ```json
/// { "version": 1, "types": [{ "type": "mix", "label": "Mixer", "category": "utility",
///   "config": [{ "kind": "bool", "key": "stereo", "default": false }, ...],
///   "ports": [{ "id": "in", "direction": "in", "channels": 1 }, ...],
///   "params": [{ "name": "in_db", "min": -60, "max": 12, "default": 0, "unit": "dB",
///                "stepped": false }, ...],
///   "actions": [] }] }
/// ```
pub fn catalogue_json() -> String {
    #[derive(Serialize)]
    struct Catalogue {
        version: u32,
        types: Vec<TypeJson<'static>>,
    }
    let types = NodeKind::ALL
        .into_iter()
        .map(|kind| {
            let shape = kind
                .shape(&Config::new())
                .unwrap_or_else(|_| unreachable!("defaults are valid"));
            type_json(kind.key(), kind, &shape)
        })
        .collect();
    serde_json::to_string(&Catalogue { version: 1, types }).unwrap_or_default()
}

/// One type's entry (as in [`catalogue_json`]) for a given configuration, as JSON: the
/// ports and parameters of a stereo input or a four-input mixer, or of any NAM model (loaded
/// or not).
///
/// # Errors
///
/// For an unknown type or an invalid configuration.
pub fn node_type_json(node_type: &str, config_json: &str) -> Result<String, String> {
    let kind = kind_of(node_type)?;
    let config: Config = if config_json.trim().is_empty() {
        Config::new()
    } else {
        serde_json::from_str(config_json).map_err(|e| e.to_string())?
    };
    let shape = kind.shape(&config)?;
    serde_json::to_string(&type_json(node_type, kind, &shape)).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_roundtrip_and_defaults_are_in_range() {
        for kind in NodeKind::ALL {
            assert_eq!(NodeKind::from_key(kind.key()), Some(kind));
            let shape = kind.shape(&Config::new()).unwrap();
            for p in kind.params(&shape) {
                assert!(p.min <= p.default && p.default <= p.max, "{}", p.name);
            }
        }
        assert_eq!(NodeKind::from_key("nope"), None);
    }

    #[test]
    fn config_is_checked() {
        let cfg = |json: &str| serde_json::from_str::<Config>(json).unwrap();
        assert!(NodeKind::Mix.shape(&cfg(r#"{"inputs": 4}"#)).is_ok());
        assert!(NodeKind::Mix.shape(&cfg(r#"{"inputs": 5}"#)).is_err());
        assert!(NodeKind::Mix.shape(&cfg(r#"{"inputs": 2.5}"#)).is_err());
        assert!(NodeKind::Amp.shape(&cfg(r#"{"stereo": true}"#)).is_err());
        assert!(NodeKind::Input.shape(&cfg(r#"{"stereo": 1}"#)).is_err());
        assert!(NodeKind::Player.shape(&cfg(r#"{"sample": "a"}"#)).is_ok());
        assert!(NodeKind::Player.shape(&cfg(r#"{"sample": 1}"#)).is_err());
        let s = NodeKind::Input
            .shape(&cfg(r#"{"stereo": true, "channel": 2}"#))
            .unwrap();
        assert_eq!((s.stereo, s.channel), (true, 2));
    }

    #[test]
    fn mixer_ports_follow_the_inputs() {
        let json = node_type_json("mix", r#"{"inputs": 3, "stereo": true}"#).unwrap();
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        let ids: Vec<&str> = v["ports"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, ["in", "in2", "in3", "out"]);
        assert_eq!(v["ports"][0]["channels"], 2);
        let params: Vec<&str> = v["params"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p["name"].as_str().unwrap())
            .collect();
        assert_eq!(params, ["in_db", "in2_db", "in3_db", "pan", "pan2", "pan3"]);
    }

    #[test]
    fn catalogue_lists_every_type_without_device_ports() {
        let v: serde_json::Value = serde_json::from_str(&catalogue_json()).unwrap();
        let types = v["types"].as_array().unwrap();
        assert_eq!(types.len(), NodeKind::ALL.len());
        let input = &types[0];
        assert_eq!(input["type"], "input");
        assert_eq!(input["category"], "input");
        assert_eq!(input["ports"].as_array().unwrap().len(), 1);
        assert_eq!(input["config"][1]["kind"], "integer");
        let split = types.iter().find(|t| t["type"] == "split").unwrap();
        let ids: Vec<&str> = split["ports"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, ["in", "out_a", "out_b"]);
    }
}
