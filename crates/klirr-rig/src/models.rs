//! Neural Amp Modeler models as node types: the loaded models, and what the editor needs to
//! know about a `.nam` file.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

use klirr_nam::{DEFAULT_SAMPLE_RATE, Metadata, Model, NamError};
use serde::Serialize;

/// A NAM model's node type is this, then its [`model_id`].
pub const NAM_PREFIX: &str = "nam:";

/// The sample rates a model may be trained at, in Hz.
const MODEL_RATES: std::ops::RangeInclusive<f64> = 8000.0..=192_000.0;

/// The id of a `.nam` file: a 128-bit FNV-1a hash of its bytes, as 32 hexadecimal digits. The
/// same file has the same id everywhere, so a rig finds its models again on another machine.
pub fn model_id(file: &[u8]) -> String {
    const OFFSET: u128 = 0x6c62_272e_07bb_0142_62b8_2175_6295_c58d;
    const PRIME: u128 = 0x0000_0000_0100_0000_0000_0000_0000_013b;
    let hash = file.iter().fold(OFFSET, |h, &byte| {
        (h ^ u128::from(byte)).wrapping_mul(PRIME)
    });
    format!("{hash:032x}")
}

/// What the editor needs to know about a `.nam` file; every field but the id is from the
/// file's metadata and may be missing.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    /// See [`model_id`].
    pub id: String,
    /// `amp`, `pedal`, `pedal_amp`, `amp_cab`, `amp_pedal_cab`, `preamp` or `studio`.
    pub gear_type: Option<String>,
    /// Make of the captured gear.
    pub gear_make: Option<String>,
    /// Model of the captured gear.
    pub gear_model: Option<String>,
    /// Who captured it.
    pub modeled_by: Option<String>,
    /// Level (dBu) at the captured gear's input for digital full scale.
    pub input_level_dbu: Option<f64>,
    /// Level (dBu) at the captured gear's output for digital full scale.
    pub output_level_dbu: Option<f64>,
}

impl ModelInfo {
    /// Reads a `.nam` file's metadata, for listing files. A file that passes can still fail to
    /// load; [`load_model`] makes sure.
    ///
    /// # Errors
    ///
    /// The reason, if it is not a `.nam` file or of a kind that cannot be loaded.
    pub fn read(file: &[u8]) -> Result<Self, String> {
        let meta = Metadata::from_slice(file).map_err(|e| e.to_string())?;
        Ok(Self {
            id: model_id(file),
            gear_type: meta.gear_type,
            gear_make: meta.gear_make,
            gear_model: meta.gear_model,
            modeled_by: meta.modeled_by,
            input_level_dbu: meta.input_level_dbu,
            output_level_dbu: meta.output_level_dbu,
        })
    }

    /// As JSON, with the fields in camel case and `null` for what is missing.
    pub fn to_json(&self) -> String {
        serde_json::to_string(self).unwrap_or_default()
    }
}

/// Loads a `.nam` file. Allocates.
///
/// # Errors
///
/// The reason, if the file cannot be played.
pub fn load_model(file: &[u8]) -> Result<Model, String> {
    checked(Model::from_slice(file))
}

/// Loads a `.nam` file into a form that [`load_prepared_model`] loads quickly, for hosts that
/// have to load on the audio thread (see [`klirr_nam::prepare`]).
///
/// # Errors
///
/// The reason, if the file cannot be played.
pub fn prepare_model(file: &[u8]) -> Result<Vec<u8>, String> {
    klirr_nam::prepare(file).map_err(|e| e.to_string())
}

/// Loads a model from [`prepare_model`]. Allocates.
///
/// # Errors
///
/// The reason, if the model cannot be played.
pub fn load_prepared_model(prepared: &[u8]) -> Result<Model, String> {
    checked(Model::from_prepared(prepared))
}

fn checked(model: Result<Model, NamError>) -> Result<Model, String> {
    let model = model.map_err(|e| e.to_string())?;
    let rate = model_rate(&model);
    if MODEL_RATES.contains(&rate) && rate.fract() == 0.0 {
        Ok(model)
    } else {
        Err(format!(
            "the model's sample rate of {rate} Hz is not supported"
        ))
    }
}

/// The sample rate `model` plays at, in Hz.
pub(crate) fn model_rate(model: &Model) -> f64 {
    model.sample_rate().unwrap_or(DEFAULT_SAMPLE_RATE)
}

/// The models that are loaded, by [`model_id`]. Clones share the same models. Only for use off
/// the audio thread.
#[derive(Clone, Debug, Default)]
pub struct ModelStore(Arc<Mutex<HashMap<String, Arc<Model>>>>);

impl ModelStore {
    fn models(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<Model>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Adds a model (from [`load_model`]), or replaces the one with that id for nodes built
    /// from now on.
    pub fn insert(&self, id: impl Into<String>, model: impl Into<Arc<Model>>) {
        self.models().insert(id.into(), model.into());
    }

    /// Whether the model `id` is loaded.
    pub fn contains(&self, id: &str) -> bool {
        self.models().contains_key(id)
    }

    /// The model `id`.
    pub fn get(&self, id: &str) -> Option<Arc<Model>> {
        self.models().get(id).cloned()
    }

    /// Adds every model of `other`.
    pub fn add_all(&self, other: &Self) {
        let all = other.models().clone();
        self.models().extend(all);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_fnv_1a() {
        // The published 128-bit test vectors.
        assert_eq!(model_id(b""), "6c62272e07bb014262b821756295c58d");
        assert_eq!(model_id(b"a"), "d228cb696f1a8caf78912b704e4a8964");
    }

    #[test]
    fn info_says_what_the_file_does() {
        let file = br#"{"version":"0.5.4","architecture":"LSTM","config":{},"weights":[],
            "metadata":{"gear_type":"pedal","input_level_dbu":12.5}}"#;
        let info = ModelInfo::read(file).unwrap();
        assert_eq!(info.id, model_id(file));
        assert_eq!(info.gear_type.as_deref(), Some("pedal"));
        assert_eq!(info.input_level_dbu, Some(12.5));
        assert_eq!(info.gear_make, None);
        assert!(ModelInfo::read(b"RIFF").is_err());
    }

    #[test]
    fn stores_share_and_copy() {
        let file = include_bytes!("../tests/boost.nam");
        let store = ModelStore::default();
        let shared = store.clone();
        shared.insert("a", load_model(file).unwrap());
        assert!(store.contains("a"));
        let copy = ModelStore::default();
        copy.add_all(&store);
        store.insert("b", load_model(file).unwrap());
        assert!(copy.contains("a") && !copy.contains("b"));
    }

    #[test]
    fn refuses_odd_rates() {
        let text = include_str!("../tests/boost.nam");
        assert!(load_model(text.as_bytes()).is_ok());
        let prepared = prepare_model(text.as_bytes()).unwrap();
        assert!(load_prepared_model(&prepared).is_ok());
        for rate in ["100", "1e9", "44100.5"] {
            let odd = text.replace("48000", rate);
            assert!(load_model(odd.as_bytes()).is_err(), "{rate}");
            let prepared = prepare_model(odd.as_bytes()).unwrap();
            assert!(load_prepared_model(&prepared).is_err(), "{rate}");
        }
    }
}
