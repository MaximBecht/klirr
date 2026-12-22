//! The sound files of the library: cabinet impulse responses and samples, in the folder that
//! has the NAM models too, and in the folders inside it. As with models, Klirr adds files there
//! when asked to, and never changes or deletes any. What is in them is left to the webview,
//! which decodes more formats.

use std::collections::hash_map::{Entry, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::models::{find_files, folder_in, safe_name, write_new};

/// What the webview can decode, as far as systems agree.
const EXTENSIONS: &[&str] = &["wav", "mp3", "flac", "ogg", "opus", "m4a", "aac"];
/// Larger files are not read, by the webview neither.
const MAX_BYTES: u64 = 200 * 1024 * 1024;
/// A `.wav` file shorter than this, in seconds, is an impulse response, unless its folder says
/// something else.
const IR_SECONDS: f64 = 3.0;

/// What a sound file is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// An impulse response, for cabinets.
    Ir,
    /// A recording, for sample players.
    Sample,
}

impl Kind {
    /// The folder Klirr puts files of this kind into.
    fn folder(self) -> &'static str {
        match self {
            Self::Ir => "IRs",
            Self::Sample => "Samples",
        }
    }

    /// What the name of a folder says about the files in it.
    fn of_folder(name: &str) -> Option<Self> {
        match name.to_lowercase().as_str() {
            "ir" | "irs" | "impulse responses" | "cabs" | "cabinets" => Some(Self::Ir),
            "samples" | "loops" | "riffs" | "backing tracks" => Some(Self::Sample),
            _ => None,
        }
    }
}

/// A sound file in the library.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Sound {
    /// The start of the SHA-256 hash of its bytes, as 32 hexadecimal digits.
    pub id: String,
    pub kind: Kind,
    /// The file's name.
    pub name: String,
    /// The folder it is in, inside the library's (see [`folder_in`]).
    pub folder: String,
    pub size: u64,
    /// How long it plays, if it is a `.wav` file that says so.
    pub seconds: Option<f64>,
}

/// What is known about a file, as long as it does not change.
struct Known {
    modified: Option<SystemTime>,
    size: u64,
    id: String,
    seconds: Option<f64>,
}

#[derive(Default)]
pub struct Sounds {
    folder: PathBuf,
    /// Files read so far, so that only new ones are read again.
    known: HashMap<PathBuf, Known>,
    /// The files of the last [`Sounds::list`].
    files: HashMap<(Kind, String), PathBuf>,
}

impl Sounds {
    /// The sound files in `folder`, which is the library's from then on, by name; each once,
    /// however often it is there.
    pub fn list(&mut self, folder: &Path) -> Vec<Sound> {
        if folder != self.folder {
            *self = Self {
                folder: folder.to_owned(),
                ..Self::default()
            };
        }
        let mut paths = Vec::new();
        find_files(folder, EXTENSIONS, 0, &mut paths);
        paths.sort();
        self.known
            .retain(|path, _| paths.binary_search(path).is_ok());
        self.files.clear();
        let mut sounds = Vec::new();
        for path in paths {
            let Some(sound) = self.read_info(&path) else {
                continue;
            };
            let key = (sound.kind, sound.id.clone());
            // Of two copies, the first.
            if let Entry::Vacant(e) = self.files.entry(key) {
                e.insert(path);
                sounds.push(sound);
            }
        }
        sounds.sort_by_cached_key(|s| (s.name.to_lowercase(), s.id.clone()));
        sounds
    }

    fn read_info(&mut self, path: &Path) -> Option<Sound> {
        let meta = fs::metadata(path).ok()?;
        let (modified, size) = (meta.modified().ok(), meta.len());
        if size > MAX_BYTES {
            return None;
        }
        let same = |k: &&Known| k.modified == modified && k.size == size;
        if self.known.get(path).filter(same).is_none() {
            let file = fs::read(path).ok()?;
            let known = Known {
                modified,
                size,
                id: sound_id(&file),
                seconds: wav_seconds(&file),
            };
            self.known.insert(path.to_owned(), known);
        }
        let known = self.known.get(path)?;
        Some(Sound {
            id: known.id.clone(),
            kind: self.kind_of(path, known.seconds),
            name: path.file_name()?.to_string_lossy().into_owned(),
            folder: folder_in(&self.folder, path),
            size,
            seconds: known.seconds,
        })
    }

    /// What a file is for: as the nearest folder says whose name means something, else by its
    /// length.
    fn kind_of(&self, path: &Path, seconds: Option<f64>) -> Kind {
        path.strip_prefix(&self.folder)
            .ok()
            .and_then(Path::parent)
            .into_iter()
            .flat_map(Path::ancestors)
            .filter_map(Path::file_name)
            .find_map(|name| Kind::of_folder(&name.to_string_lossy()))
            .unwrap_or(match seconds {
                Some(s) if s < IR_SECONDS => Kind::Ir,
                _ => Kind::Sample,
            })
    }

    /// Where a file of the last [`Sounds::list`] is.
    pub fn path(&self, kind: Kind, id: &str) -> Option<&Path> {
        self.files.get(&(kind, id.to_owned())).map(PathBuf::as_path)
    }

    /// The bytes of a file of the last [`Sounds::list`].
    pub fn read(&self, kind: Kind, id: &str) -> Result<Vec<u8>, String> {
        let path = self
            .path(kind, id)
            .ok_or("the file is not in the library")?;
        let file = fs::read(path).map_err(|e| format!("could not read the file: {e}"))?;
        if sound_id(&file) != id {
            return Err("the file has changed".to_owned());
        }
        Ok(file)
    }

    /// Puts a file into the library's folder, unless it is there already.
    pub fn add(
        &mut self,
        folder: &Path,
        kind: Kind,
        name: &str,
        file: &[u8],
    ) -> Result<Sound, String> {
        let id = sound_id(file);
        let find = |list: Vec<Sound>| list.into_iter().find(|s| s.id == id && s.kind == kind);
        if let Some(sound) = find(self.list(folder)) {
            return Ok(sound);
        }
        let (stem, ext) = name.rsplit_once('.').unwrap_or((name, ""));
        let ext = EXTENSIONS
            .iter()
            .find(|x| ext.eq_ignore_ascii_case(x))
            .ok_or("Klirr does not know this kind of file")?;
        let folder_of_kind = folder.join(kind.folder());
        write_new(&folder_of_kind, &safe_name(stem, "Sound"), ext, file)
            .map_err(|e| format!("could not save it to {}: {e}", folder_of_kind.display()))?;
        find(self.list(folder)).ok_or_else(|| "the library is full".to_owned())
    }
}

/// The id of a sound file, as the web version works it out too.
fn sound_id(file: &[u8]) -> String {
    let hash = Sha256::digest(file);
    hash[..16].iter().map(|b| format!("{b:02x}")).collect()
}

/// How long a `.wav` file plays, in seconds; None for another file, or one that does not say.
fn wav_seconds(file: &[u8]) -> Option<f64> {
    let tag = |at: usize| file.get(at..at + 4);
    let number = |at: usize| Some(u32::from_le_bytes(tag(at)?.try_into().ok()?));
    if !matches!(tag(0)?, b"RIFF" | b"RF64") || tag(8)? != b"WAVE" {
        return None;
    }
    let mut byte_rate = None;
    let mut at = 12;
    loop {
        let size = number(at + 4)? as usize;
        match tag(at)? {
            b"fmt " => byte_rate = number(at + 16).filter(|&r| r > 0),
            b"data" => {
                // Programs that write as they record may leave the size open.
                let bytes = size.min(file.len() - at - 8);
                return Some(bytes as f64 / f64::from(byte_rate?));
            }
            _ => {}
        }
        at += 8 + size + size % 2; // chunks are padded to an even size
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder for one test, deleted at its end.
    struct Folder(PathBuf);

    impl Folder {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("klirr-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn put(&self, path: &str, file: &[u8]) {
            let path = self.0.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, file).unwrap();
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    /// A `.wav` file of silence: 8 bits, 1000 samples a second. `mark` makes it one of its own.
    fn wav(seconds: f64, mark: u8) -> Vec<u8> {
        let n = (seconds * 1000.0) as u32;
        let mut file = b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0".to_vec();
        for number in [1000_u32, 1000] {
            file.extend(number.to_le_bytes());
        }
        file.extend([1, 0, 8, 0]);
        file.extend(b"data");
        file.extend(n.to_le_bytes());
        file.extend(vec![mark; n as usize]);
        file
    }

    fn found(sounds: &[Sound]) -> Vec<(&str, Kind)> {
        sounds.iter().map(|s| (s.name.as_str(), s.kind)).collect()
    }

    #[test]
    fn files_are_told_apart_by_folder_and_length() {
        let dir = Folder::new("sounds-kinds");
        dir.put("short.wav", &wav(0.5, 1));
        dir.put("long.WAV", &wav(4.0, 2));
        dir.put("song.mp3", b"no idea how long");
        dir.put("Samples/drums/hit.wav", &wav(0.5, 3));
        dir.put("Samples/IRs/room.wav", &wav(4.0, 4));
        dir.put("notes.txt", b"not a sound");
        let mut sounds = Sounds::default();
        let list = sounds.list(&dir.0);
        assert_eq!(
            found(&list),
            [
                ("hit.wav", Kind::Sample),
                ("long.WAV", Kind::Sample),
                ("room.wav", Kind::Ir),
                ("short.wav", Kind::Ir),
                ("song.mp3", Kind::Sample),
            ]
        );
        let folders: Vec<_> = list.iter().map(|s| s.folder.as_str()).collect();
        assert_eq!(folders, ["Samples/drums", "", "Samples/IRs", "", ""]);
        assert_eq!(list[1].seconds, Some(4.0));
        assert_eq!(list[4].seconds, None);
        let short = &list[3];
        assert_eq!(sounds.read(Kind::Ir, &short.id).unwrap(), wav(0.5, 1));
        assert!(sounds.read(Kind::Sample, &short.id).is_err());

        // A file that is not the one that was listed is not handed out for it.
        dir.put("short.wav", &wav(0.5, 9));
        assert!(sounds.read(Kind::Ir, &short.id).is_err());
        fs::remove_file(dir.0.join("short.wav")).unwrap();
        assert_eq!(sounds.list(&dir.0).len(), 4);
    }

    #[test]
    fn added_files_go_into_the_folder_of_their_kind_once() {
        let dir = Folder::new("sounds-add");
        let mut sounds = Sounds::default();
        let hit = wav(0.5, 1);
        let first = sounds.add(&dir.0, Kind::Sample, "Hit.wav", &hit).unwrap();
        assert_eq!((first.name.as_str(), first.kind), ("Hit.wav", Kind::Sample));
        assert!(dir.0.join("Samples/Hit.wav").is_file());
        // The same again is no second file, but it may be a cabinet as well.
        assert_eq!(
            sounds.add(&dir.0, Kind::Sample, "Other.wav", &hit).unwrap(),
            first
        );
        let ir = sounds.add(&dir.0, Kind::Ir, "Hit.wav", &hit).unwrap();
        assert_eq!((ir.id, ir.kind), (first.id, Kind::Ir));
        // Another one of that name does not replace it.
        let other = sounds
            .add(&dir.0, Kind::Sample, "../Hit.wav", &wav(0.5, 2))
            .unwrap();
        assert_eq!(other.name, "-Hit.wav");
        let third = sounds
            .add(&dir.0, Kind::Sample, "Hit.wav", &wav(0.5, 3))
            .unwrap();
        assert_eq!(third.name, "Hit (2).wav");
        assert!(
            sounds
                .add(&dir.0, Kind::Ir, "run.exe", &wav(0.5, 4))
                .is_err()
        );
        assert_eq!(sounds.list(&dir.0).len(), 4);
    }

    #[test]
    fn ids_are_the_web_versions() {
        // `crypto.subtle.digest('SHA-256', …)` of "abc", as `soundId` in the web UI tests it.
        assert_eq!(sound_id(b"abc"), "ba7816bf8f01cfea414140de5dae2223");
    }

    #[test]
    fn broken_wav_files_have_no_length() {
        let file = wav(1.0, 0);
        assert_eq!(wav_seconds(&file), Some(1.0));
        for end in 0..44 {
            assert_eq!(wav_seconds(&file[..end]), None, "{end} bytes");
        }
        // Cut short, or never finished: as long as what is there.
        assert_eq!(wav_seconds(&file[..44 + 500]), Some(0.5));
    }
}
