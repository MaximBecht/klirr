//! # klirr-nam
//!
//! Loads and plays [Neural Amp Modeler](https://www.neuralampmodeler.com/) models (`.nam`
//! files) for **Klirr**, the free & open-source guitar amp.
//!
//! The crate is pure Rust with no I/O and no dependency on `klirr-dsp`, so it runs natively
//! and in the browser (WebAssembly) alike.
//!
//! ## Supported models
//!
//! `.nam` files of format 0.5 to 0.7 (as NeuralAmpModelerCore 0.6 reads them) with these
//! architectures:
//!
//! - **WaveNet**: the trainer's A1 models (standard, lite, feather, nano) and **A2** models,
//!   with per-layer kernel sizes and activations, bottlenecks, optional 1×1 layers, gated or
//!   blended layers and a convolutional layer-array head.
//! - **LSTM**.
//! - **SlimmableContainer**: several sizes of one capture in one file, such as A2's Full and
//!   Lite. The largest plays by default; [`Model::set_size`] picks another.
//!
//! Rarer WaveNet options (grouped convolutions, FiLM, a conditioning model, a post-stack head)
//! are rejected with [`NamError::Config`], other architectures (`Linear`, `ConvNet`,
//! `Sequential`) with [`NamError::Architecture`].
//!
//! ## Real-time rules
//!
//! - [`Model::from_json`] parses, allocates and prewarms: call it outside the audio callback.
//! - [`Model::process`], [`Model::reset`] and [`Model::set_size`] never allocate, lock or block:
//!   the settled state is kept from loading, and a reset copies it back.
//! - Cloning a model copies its weights and its state, so that one loaded file can play in
//!   several places: much cheaper than loading it again.
//! - Output does not depend on how the host splits audio into blocks: the model keeps its
//!   state from one call to the next and gives the same samples for any block size.
//!
//! A model is trained at one sample rate ([`Model::sample_rate`], usually 48 kHz) and only
//! sounds right at that rate; this crate does not resample.
//!
//! ## Example
//!
//! ```no_run
//! let json = std::fs::read_to_string("amp.nam")?;
//! let mut model = klirr_nam::Model::from_json(&json)?;
//!
//! let input = vec![0.0_f32; 128];
//! let mut output = vec![0.0_f32; 128];
//! model.process(&input, &mut output);
//! # Ok::<(), Box<dyn std::error::Error>>(())
//! ```

mod activation;
mod lstm;
mod wavenet;
mod weights;

use std::fmt;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use lstm::Lstm;
use wavenet::WaveNet;

/// The sample rate a model was trained at when its file does not say (older files).
pub const DEFAULT_SAMPLE_RATE: f64 = 48_000.0;

/// Loudness the NAM plugin normalises models to, in dB.
pub const NAM_TARGET_LOUDNESS_DB: f64 = -18.0;

/// Why a `.nam` file could not be loaded.
#[derive(Debug, Clone, PartialEq)]
pub enum NamError {
    /// The file is not valid JSON or lacks a required field.
    Json(String),
    /// The file's format version is not supported (0.5 to 0.7 are).
    Version(String),
    /// The model architecture is not supported.
    Architecture(String),
    /// The architecture's configuration is invalid or uses an unsupported option.
    Config(String),
    /// The number of weights does not match the configuration.
    WeightCount {
        /// Weights the configuration needs.
        expected: usize,
        /// Weights in the file.
        found: usize,
    },
}

impl fmt::Display for NamError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Json(e) => write!(f, "not a valid .nam file: {e}"),
            Self::Version(v) => write!(f, "unsupported .nam version {v:?} (supported: 0.5 to 0.7)"),
            Self::Architecture(a) => write!(
                f,
                "unsupported model architecture {a:?} (supported: WaveNet, LSTM, SlimmableContainer)"
            ),
            Self::Config(e) => write!(f, "invalid model configuration: {e}"),
            Self::WeightCount { expected, found } => write!(
                f,
                "the model needs {expected} weights but the file has {found}"
            ),
        }
    }
}

impl std::error::Error for NamError {}

/// The network type of a model.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Architecture {
    /// Stacks of dilated convolutions (the trainer's default).
    WaveNet,
    /// A recurrent network.
    Lstm,
}

/// Descriptive data from the file's `metadata` object. Every field is optional.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Metadata {
    /// Name given to the model.
    pub name: Option<String>,
    /// Who captured the model.
    pub modeled_by: Option<String>,
    /// Make of the captured gear.
    pub gear_make: Option<String>,
    /// Model of the captured gear.
    pub gear_model: Option<String>,
    /// `amp`, `pedal`, `pedal_amp`, `amp_cab`, `amp_pedal_cab`, `preamp` or `studio`.
    pub gear_type: Option<String>,
    /// `clean`, `overdrive`, `crunch`, `hi_gain` or `fuzz`.
    pub tone_type: Option<String>,
    /// Loudness of the model's output for the trainer's test signal, in dB.
    pub loudness_db: Option<f64>,
    /// Input level (dBu) that maps to digital full scale when capturing.
    pub input_level_dbu: Option<f64>,
    /// Output level (dBu) that maps to digital full scale when capturing.
    pub output_level_dbu: Option<f64>,
}

impl Metadata {
    /// Reads only the metadata of a `.nam` file, without loading the model: for listing files.
    ///
    /// # Errors
    ///
    /// If the file is not a `.nam` file, or of a version or architecture that cannot be
    /// loaded. A file that passes can still fail to load.
    pub fn from_slice(bytes: &[u8]) -> Result<Self, NamError> {
        #[derive(Deserialize)]
        struct Header {
            version: String,
            architecture: String,
            #[serde(default)]
            metadata: Option<Value>,
        }
        let header: Header =
            serde_json::from_slice(bytes).map_err(|e| NamError::Json(e.to_string()))?;
        check_version(&header.version)?;
        match header.architecture.as_str() {
            "WaveNet" | "LSTM" | "SlimmableContainer" => {
                Ok(Self::from_value(header.metadata.as_ref()))
            }
            _ => Err(NamError::Architecture(header.architecture)),
        }
    }

    fn from_value(value: Option<&Value>) -> Self {
        let Some(value) = value else {
            return Self::default();
        };
        let text = |key: &str| value.get(key).and_then(Value::as_str).map(str::to_owned);
        let number = |key: &str| value.get(key).and_then(Value::as_f64);
        Self {
            name: text("name"),
            modeled_by: text("modeled_by"),
            gear_make: text("gear_make"),
            gear_model: text("gear_model"),
            gear_type: text("gear_type"),
            tone_type: text("tone_type"),
            loudness_db: number("loudness"),
            input_level_dbu: number("input_level_dbu"),
            output_level_dbu: number("output_level_dbu"),
        }
    }

    /// Linear gain that brings the model's output to `target_db` loudness (the NAM plugin uses
    /// [`NAM_TARGET_LOUDNESS_DB`]), or `None` when the file has no loudness.
    pub fn normalization_gain(&self, target_db: f64) -> Option<f32> {
        self.loudness_db
            .filter(|db| db.is_finite())
            .map(|db| 10_f64.powf((target_db - db) / 20.0) as f32)
    }
}

#[derive(Deserialize)]
struct NamFile {
    version: String,
    architecture: String,
    config: Value,
    weights: Vec<f32>,
    #[serde(default)]
    sample_rate: Option<f64>,
    #[serde(default)]
    metadata: Option<Value>,
}

#[derive(Clone)]
enum Net {
    WaveNet(WaveNet),
    Lstm(Lstm),
}

impl Net {
    fn new(architecture: &str, config: &Value, weights: &[f32]) -> Result<Self, NamError> {
        match architecture {
            "WaveNet" => Ok(Net::WaveNet(WaveNet::new(config, weights)?)),
            "LSTM" => Ok(Net::Lstm(Lstm::new(config.clone(), weights)?)),
            other => Err(NamError::Architecture(other.to_owned())),
        }
    }

    /// Samples of silence until the output has settled, at `rate`.
    fn prewarm_samples(&self, rate: f64) -> usize {
        match self {
            Net::WaveNet(net) => net.receptive_field(),
            // As the reference implementation: half a second lets the state settle.
            Net::Lstm(_) => (rate / 2.0).round() as usize,
        }
    }

    /// The state after the audio so far, without the weights.
    fn state(&self) -> Vec<f32> {
        let mut state = Vec::new();
        match self {
            Net::WaveNet(net) => net.save(&mut state),
            Net::Lstm(net) => net.save(&mut state),
        }
        state
    }

    /// Goes back to a [`Net::state`] of this network. Does not allocate.
    fn restore(&mut self, state: &[f32]) {
        match self {
            Net::WaveNet(net) => net.restore(state),
            Net::Lstm(net) => net.restore(state),
        }
    }

    fn prewarm(&mut self, samples: usize) {
        match self {
            Net::WaveNet(net) => net.prewarm(samples),
            Net::Lstm(net) => (0..samples).for_each(|_| {
                net.tick(0.0);
            }),
        }
    }
}

/// One size of a file: the only one, or one submodel of a `SlimmableContainer`.
struct Part {
    max_value: f64,
    rate: f64,
    architecture: String,
    config: Value,
    weights: Vec<f32>,
}

/// A file taken apart and checked, but for the networks themselves.
struct Parts {
    sample_rate: Option<f64>,
    metadata: Option<Value>,
    /// At least one, by ascending `max_value`.
    sizes: Vec<Part>,
}

impl Parts {
    fn new(file: NamFile) -> Result<Self, NamError> {
        check_version(&file.version)?;
        let mut sample_rate = valid_rate(file.sample_rate);
        let mut sizes: Vec<Part> = Vec::new();
        if file.architecture == "SlimmableContainer" {
            let submodels = file
                .config
                .get("submodels")
                .and_then(Value::as_array)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    NamError::Config("a SlimmableContainer needs a list of submodels".into())
                })?;
            for (i, entry) in submodels.iter().enumerate() {
                let max_value = entry
                    .get("max_value")
                    .and_then(Value::as_f64)
                    .ok_or_else(|| NamError::Config(format!("submodel {i} has no max_value")))?;
                if sizes.last().is_some_and(|s| max_value <= s.max_value) {
                    return Err(NamError::Config(
                        "submodels must be sorted by ascending max_value".into(),
                    ));
                }
                let sub = entry
                    .get("model")
                    .map(NamFile::deserialize)
                    .ok_or_else(|| NamError::Config(format!("submodel {i} has no model")))?
                    .map_err(|e| NamError::Json(format!("submodel {i}: {e}")))?;
                check_version(&sub.version)?;
                let sub_rate = valid_rate(sub.sample_rate);
                match (sample_rate, sub_rate) {
                    (Some(a), Some(b)) if a != b => {
                        return Err(NamError::Config(format!(
                            "submodel {i} is trained at {b} Hz, the container at {a} Hz"
                        )));
                    }
                    (None, Some(_)) => sample_rate = sub_rate,
                    _ => {}
                }
                sizes.push(Part {
                    max_value,
                    rate: sub_rate.unwrap_or(DEFAULT_SAMPLE_RATE),
                    architecture: sub.architecture,
                    config: sub.config,
                    weights: sub.weights,
                });
            }
            if sizes.last().is_some_and(|s| s.max_value < 1.0) {
                return Err(NamError::Config(
                    "the last submodel's max_value must be at least 1".into(),
                ));
            }
        } else {
            sizes.push(Part {
                max_value: f64::INFINITY,
                rate: sample_rate.unwrap_or(DEFAULT_SAMPLE_RATE),
                architecture: file.architecture,
                config: file.config,
                weights: file.weights,
            });
        }
        Ok(Self {
            sample_rate,
            metadata: file.metadata,
            sizes,
        })
    }
}

/// The head of a prepared model; the numbers follow it, size by size.
#[derive(Serialize, Deserialize)]
struct Prepared {
    sample_rate: Option<f64>,
    metadata: Option<Value>,
    sizes: Vec<PreparedSize>,
}

#[derive(Serialize, Deserialize)]
struct PreparedSize {
    /// None for a single model (its infinity is not JSON).
    max_value: Option<f64>,
    architecture: String,
    config: Value,
    prewarm_samples: usize,
    /// How many weights there are.
    weights: usize,
    /// How many numbers the settled state is.
    settled: usize,
}

/// Loads a `.nam` file and writes it out again in a form that [`Model::from_prepared`] loads
/// quickly, where there is little time (a browser's audio thread). That form is not for
/// keeping: it can change from version to version.
pub fn prepare(file: &[u8]) -> Result<Vec<u8>, NamError> {
    let file: NamFile = serde_json::from_slice(file).map_err(|e| NamError::Json(e.to_string()))?;
    let parts = Parts::new(file)?;
    let model = Model::from_parts(&parts)?;
    let both = || parts.sizes.iter().zip(&model.variants);
    let head = Prepared {
        sample_rate: parts.sample_rate,
        metadata: parts.metadata.clone(),
        sizes: both()
            .map(|(part, variant)| PreparedSize {
                max_value: Some(part.max_value).filter(|v| v.is_finite()),
                architecture: part.architecture.clone(),
                config: part.config.clone(),
                prewarm_samples: variant.prewarm_samples,
                weights: part.weights.len(),
                settled: variant.settled.len(),
            })
            .collect(),
    };
    let head = serde_json::to_vec(&head).map_err(|e| NamError::Json(e.to_string()))?;
    let mut out = (head.len() as u32).to_le_bytes().to_vec();
    out.extend(head);
    for (part, variant) in both() {
        for v in part.weights.iter().chain(&variant.settled) {
            out.extend(v.to_le_bytes());
        }
    }
    Ok(out)
}

/// One size of the model: the only one, or one submodel of a `SlimmableContainer`.
#[derive(Clone)]
struct Variant {
    /// Sizes below this pick this variant (the first that fits).
    max_value: f64,
    net: Net,
    prewarm_samples: usize,
    /// The network's state once it has been prewarmed.
    settled: Vec<f32>,
}

impl Variant {
    /// Builds the network, prewarms it and keeps the state it settles in.
    fn new(part: &Part) -> Result<Self, NamError> {
        let mut net = Net::new(&part.architecture, &part.config, &part.weights)?;
        let prewarm_samples = net.prewarm_samples(part.rate);
        net.prewarm(prewarm_samples);
        Ok(Self {
            max_value: part.max_value,
            settled: net.state(),
            net,
            prewarm_samples,
        })
    }
}

/// A loaded NAM model, ready to process audio.
#[derive(Clone)]
pub struct Model {
    variants: Vec<Variant>,
    active: usize,
    sample_rate: Option<f64>,
    metadata: Metadata,
}

impl fmt::Debug for Model {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Model")
            .field("architecture", &self.architecture())
            .field("variants", &self.variants.len())
            .field("active", &self.active)
            .field("sample_rate", &self.sample_rate)
            .field("metadata", &self.metadata)
            .finish_non_exhaustive()
    }
}

impl Model {
    /// Parses a `.nam` file's JSON text and prewarms the model. Allocates.
    pub fn from_json(json: &str) -> Result<Self, NamError> {
        let file: NamFile =
            serde_json::from_str(json).map_err(|e| NamError::Json(e.to_string()))?;
        Self::from_parts(&Parts::new(file)?)
    }

    /// Like [`Model::from_json`], from the file's raw bytes.
    pub fn from_slice(bytes: &[u8]) -> Result<Self, NamError> {
        let file: NamFile =
            serde_json::from_slice(bytes).map_err(|e| NamError::Json(e.to_string()))?;
        Self::from_parts(&Parts::new(file)?)
    }

    /// Loads a file that [`prepare`] went through: no text to parse and no silence to run, so
    /// it takes a fraction of the time. Allocates.
    pub fn from_prepared(bytes: &[u8]) -> Result<Self, NamError> {
        let bad = || NamError::Json("the prepared model is damaged".into());
        let (len, rest) = bytes.split_first_chunk::<4>().ok_or_else(bad)?;
        let len = u32::from_le_bytes(*len) as usize;
        let (head, mut data) = rest.split_at_checked(len).ok_or_else(bad)?;
        let head: Prepared = serde_json::from_slice(head).map_err(|_| bad())?;
        let mut take = |count: usize| -> Option<Vec<f32>> {
            let (floats, rest) = data.split_at_checked(count.checked_mul(4)?)?;
            data = rest;
            let floats = floats.chunks_exact(4);
            Some(
                floats
                    .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
                    .collect(),
            )
        };
        let mut variants = Vec::with_capacity(head.sizes.len());
        for size in head.sizes {
            let weights = take(size.weights).ok_or_else(bad)?;
            let settled = take(size.settled).ok_or_else(bad)?;
            let mut net = Net::new(&size.architecture, &size.config, &weights)?;
            if net.state().len() != settled.len() {
                return Err(bad());
            }
            net.restore(&settled);
            variants.push(Variant {
                max_value: size.max_value.unwrap_or(f64::INFINITY),
                net,
                prewarm_samples: size.prewarm_samples,
                settled,
            });
        }
        if variants.is_empty() {
            return Err(bad());
        }
        Ok(Self {
            active: variants.len() - 1,
            variants,
            sample_rate: valid_rate(head.sample_rate),
            metadata: Metadata::from_value(head.metadata.as_ref()),
        })
    }

    fn from_parts(parts: &Parts) -> Result<Self, NamError> {
        let variants: Vec<Variant> = parts
            .sizes
            .iter()
            .map(Variant::new)
            .collect::<Result<_, _>>()?;
        Ok(Self {
            active: variants.len() - 1,
            variants,
            sample_rate: parts.sample_rate,
            metadata: Metadata::from_value(parts.metadata.as_ref()),
        })
    }

    /// The network type (of the active size, for a container).
    pub fn architecture(&self) -> Architecture {
        match self.variants[self.active].net {
            Net::WaveNet(_) => Architecture::WaveNet,
            Net::Lstm(_) => Architecture::Lstm,
        }
    }

    /// How many sizes the file holds: 1, or the number of submodels of a container (2 for A2:
    /// Lite and Full).
    pub fn size_count(&self) -> usize {
        self.variants.len()
    }

    /// Which size plays, from 0 (the smallest) to [`Model::size_count`] − 1 (the default).
    pub fn active_size(&self) -> usize {
        self.active
    }

    /// The sizes (0 to 1) where the model switches to the next larger submodel, ascending;
    /// empty for a single model.
    pub fn size_breakpoints(&self) -> impl Iterator<Item = f64> + '_ {
        let n = self.variants.len();
        self.variants[..n - 1].iter().map(|v| v.max_value)
    }

    /// Picks the submodel for `size` (0 to 1; 1 is the largest), as the NAM plugin's size
    /// control does. When that changes the active submodel, it is reset. Real-time safe.
    pub fn set_size(&mut self, size: f64) {
        let index = self
            .variants
            .iter()
            .position(|v| size < v.max_value)
            .unwrap_or(self.variants.len() - 1);
        if index != self.active {
            self.active = index;
            self.reset();
        }
    }

    /// The sample rate the model was trained at, if the file says
    /// (else assume [`DEFAULT_SAMPLE_RATE`]).
    pub fn sample_rate(&self) -> Option<f64> {
        self.sample_rate
    }

    /// The file's descriptive data (a container's own, as the NAM plugin uses it, also for its
    /// loudness).
    pub fn metadata(&self) -> &Metadata {
        &self.metadata
    }

    /// How many samples of silence ran through the model when it was loaded, so that its output
    /// has settled (a WaveNet's receptive field; half a second for an LSTM).
    pub fn prewarm_samples(&self) -> usize {
        self.variants[self.active].prewarm_samples
    }

    /// Processes `input` into `output` (same length). Real-time safe.
    pub fn process(&mut self, input: &[f32], output: &mut [f32]) {
        debug_assert_eq!(input.len(), output.len());
        let n = input.len().min(output.len());
        output[..n].copy_from_slice(&input[..n]);
        self.process_in_place(&mut output[..n]);
    }

    /// Processes `buffer` in place. Real-time safe.
    pub fn process_in_place(&mut self, buffer: &mut [f32]) {
        match &mut self.variants[self.active].net {
            Net::WaveNet(net) => {
                buffer.iter_mut().for_each(|s| *s = sanitize(*s));
                net.process(buffer);
            }
            Net::Lstm(net) => buffer.iter_mut().for_each(|s| *s = net.tick(sanitize(*s))),
        }
    }

    /// Goes back to the settled state, as if just loaded. Real-time safe.
    pub fn reset(&mut self) {
        let variant = &mut self.variants[self.active];
        variant.net.restore(&variant.settled);
    }
}

fn valid_rate(rate: Option<f64>) -> Option<f64> {
    rate.filter(|r| r.is_finite() && *r > 0.0)
}

#[inline]
fn sanitize(x: f32) -> f32 {
    if x.is_finite() { x } else { 0.0 }
}

/// Accepts what NeuralAmpModelerCore 0.6 accepts: format 0.5.0 up to 0.7.x (a newer patch
/// version loads, as the core does with a warning).
fn check_version(version: &str) -> Result<(), NamError> {
    let mut parts = version.split('.').map(|p| p.parse::<u32>().ok());
    match (parts.next(), parts.next(), parts.next(), parts.next()) {
        (Some(Some(0)), Some(Some(5..=7)), Some(Some(_)), None) => Ok(()),
        _ => Err(NamError::Version(version.to_owned())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions() {
        assert!(check_version("0.5.0").is_ok());
        assert!(check_version("0.5.4").is_ok());
        assert!(check_version("0.6.0").is_ok());
        assert!(check_version("0.7.0").is_ok());
        assert!(check_version("0.7.3").is_ok());
        assert!(check_version("0.8.0").is_err());
        assert!(check_version("0.5").is_err());
        assert!(check_version("0.5.x").is_err());
        assert!(check_version("0.4.0").is_err());
        assert!(check_version("1.0.0").is_err());
        assert!(check_version("").is_err());
    }

    #[test]
    fn normalization_gain() {
        let meta = Metadata {
            loudness_db: Some(-12.0),
            ..Metadata::default()
        };
        let gain = meta.normalization_gain(NAM_TARGET_LOUDNESS_DB).unwrap();
        assert!((gain - 10_f32.powf(-6.0 / 20.0)).abs() < 1e-6);
        assert_eq!(Metadata::default().normalization_gain(-18.0), None);
    }
}
