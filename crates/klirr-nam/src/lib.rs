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
//! - [`Model::process`] and [`Model::reset`] never allocate, lock or block.
//! - Output does not depend on how the host splits audio into blocks: the model runs per
//!   sample and keeps its state from one call to the next.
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

use serde::Deserialize;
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

enum Net {
    WaveNet(WaveNet),
    Lstm(Lstm),
}

impl Net {
    fn from_file(file: &NamFile, rate: f64) -> Result<(Self, usize), NamError> {
        Ok(match file.architecture.as_str() {
            "WaveNet" => {
                let net = WaveNet::new(&file.config, &file.weights)?;
                let prewarm = net.receptive_field();
                (Net::WaveNet(net), prewarm)
            }
            "LSTM" => {
                let net = Lstm::new(file.config.clone(), &file.weights)?;
                // As the reference implementation: half a second lets the state settle.
                (Net::Lstm(net), (rate / 2.0).round() as usize)
            }
            other => return Err(NamError::Architecture(other.to_owned())),
        })
    }

    fn clear(&mut self) {
        match self {
            Net::WaveNet(net) => net.clear(),
            Net::Lstm(net) => net.clear(),
        }
    }

    fn prewarm(&mut self, samples: usize) {
        match self {
            Net::WaveNet(net) => (0..samples).for_each(|_| {
                net.tick(0.0);
            }),
            Net::Lstm(net) => (0..samples).for_each(|_| {
                net.tick(0.0);
            }),
        }
    }
}

/// One size of the model: the only one, or one submodel of a `SlimmableContainer`.
struct Variant {
    /// Sizes below this pick this variant (the first that fits).
    max_value: f64,
    net: Net,
    prewarm_samples: usize,
}

/// A loaded NAM model, ready to process audio.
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
        Self::from_file(file)
    }

    /// Like [`Model::from_json`], from the file's raw bytes.
    pub fn from_slice(bytes: &[u8]) -> Result<Self, NamError> {
        let file: NamFile =
            serde_json::from_slice(bytes).map_err(|e| NamError::Json(e.to_string()))?;
        Self::from_file(file)
    }

    fn from_file(file: NamFile) -> Result<Self, NamError> {
        check_version(&file.version)?;
        let mut sample_rate = valid_rate(file.sample_rate);
        let variants = if file.architecture == "SlimmableContainer" {
            let submodels = file
                .config
                .get("submodels")
                .and_then(Value::as_array)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    NamError::Config("a SlimmableContainer needs a list of submodels".into())
                })?;
            let mut variants: Vec<Variant> = Vec::with_capacity(submodels.len());
            for (i, entry) in submodels.iter().enumerate() {
                let max_value = entry
                    .get("max_value")
                    .and_then(Value::as_f64)
                    .ok_or_else(|| NamError::Config(format!("submodel {i} has no max_value")))?;
                if variants.last().is_some_and(|v| max_value <= v.max_value) {
                    return Err(NamError::Config(
                        "submodels must be sorted by ascending max_value".into(),
                    ));
                }
                let sub: NamFile = entry
                    .get("model")
                    .map(|m| serde_json::from_value(m.clone()))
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
                let (net, prewarm_samples) =
                    Net::from_file(&sub, sub_rate.unwrap_or(DEFAULT_SAMPLE_RATE))?;
                variants.push(Variant {
                    max_value,
                    net,
                    prewarm_samples,
                });
            }
            if variants.last().is_some_and(|v| v.max_value < 1.0) {
                return Err(NamError::Config(
                    "the last submodel's max_value must be at least 1".into(),
                ));
            }
            variants
        } else {
            let (net, prewarm_samples) =
                Net::from_file(&file, sample_rate.unwrap_or(DEFAULT_SAMPLE_RATE))?;
            vec![Variant {
                max_value: f64::INFINITY,
                net,
                prewarm_samples,
            }]
        };
        let mut model = Self {
            active: variants.len() - 1,
            variants,
            sample_rate,
            metadata: Metadata::from_value(file.metadata.as_ref()),
        };
        model.reset();
        Ok(model)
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
    /// control does. When that changes the active submodel, it is reset and prewarmed: no
    /// allocation, but [`Model::prewarm_samples`] samples of work, so call it outside the
    /// audio callback where possible.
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

    /// How many samples of silence [`Model::reset`] runs through the model so that its output
    /// has settled (a WaveNet's receptive field; half a second for an LSTM).
    pub fn prewarm_samples(&self) -> usize {
        self.variants[self.active].prewarm_samples
    }

    /// Processes `input` into `output` (same length). Real-time safe.
    pub fn process(&mut self, input: &[f32], output: &mut [f32]) {
        debug_assert_eq!(input.len(), output.len());
        match &mut self.variants[self.active].net {
            Net::WaveNet(net) => {
                for (o, &x) in output.iter_mut().zip(input) {
                    *o = net.tick(sanitize(x));
                }
            }
            Net::Lstm(net) => {
                for (o, &x) in output.iter_mut().zip(input) {
                    *o = net.tick(sanitize(x));
                }
            }
        }
    }

    /// Processes `buffer` in place. Real-time safe.
    pub fn process_in_place(&mut self, buffer: &mut [f32]) {
        match &mut self.variants[self.active].net {
            Net::WaveNet(net) => buffer.iter_mut().for_each(|s| *s = net.tick(sanitize(*s))),
            Net::Lstm(net) => buffer.iter_mut().for_each(|s| *s = net.tick(sanitize(*s))),
        }
    }

    /// Clears the model's state and prewarms it again, as if just loaded. Does not allocate,
    /// but runs [`Model::prewarm_samples`] samples through the model.
    pub fn reset(&mut self) {
        let variant = &mut self.variants[self.active];
        variant.net.clear();
        variant.net.prewarm(variant.prewarm_samples);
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
