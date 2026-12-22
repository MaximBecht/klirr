//! The NAM model library: the `.nam` files in a folder of the user's choice, and in the
//! folders inside it. Klirr adds files there when asked to, and never changes or deletes any.

use std::collections::HashMap;
use std::fs;
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use klirr_rig::{Model, ModelInfo, load_model, model_id};
use serde::Serialize;

use crate::log;

/// How deep folders inside the library's are looked through.
const MAX_DEPTH: usize = 8;
/// Most files the library lists.
const MAX_FILES: usize = 5000;
/// Larger files are no models.
const MAX_BYTES: u64 = 64 * 1024 * 1024;

/// A model in the library.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Entry {
    /// The file's name, without `.nam`.
    pub name: String,
    /// The folder it is in, inside the library's (see [`folder_in`]).
    pub folder: String,
    #[serde(flatten)]
    pub info: ModelInfo,
}

/// What is known about a file, as long as it does not change.
struct Known {
    modified: Option<SystemTime>,
    size: u64,
    /// None if it is no model.
    info: Option<ModelInfo>,
}

/// The library.
pub struct Library {
    folder: PathBuf,
    /// Files read so far, so that only new ones are read again.
    known: HashMap<PathBuf, Known>,
    /// The model files of the last [`Library::list`], by id.
    files: HashMap<String, PathBuf>,
}

impl Library {
    pub fn new(folder: PathBuf) -> Self {
        Self {
            folder,
            known: HashMap::new(),
            files: HashMap::new(),
        }
    }

    pub fn folder(&self) -> &Path {
        &self.folder
    }

    pub fn set_folder(&mut self, folder: PathBuf) {
        if folder != self.folder {
            *self = Self::new(folder);
        }
    }

    /// The models in the folder, by name; each once, however often its file is there. None if
    /// there is no folder.
    pub fn list(&mut self) -> Vec<Entry> {
        let mut paths = Vec::new();
        find_files(&self.folder, &["nam"], 0, &mut paths);
        paths.sort();
        self.known
            .retain(|path, _| paths.binary_search(path).is_ok());
        self.files.clear();
        let mut entries = Vec::new();
        for path in paths {
            let Some(info) = self.info(&path) else {
                continue;
            };
            if !self.files.contains_key(&info.id) {
                let name = file_name(&path);
                let folder = folder_in(&self.folder, &path);
                self.files.insert(info.id.clone(), path);
                entries.push(Entry { name, folder, info });
            }
        }
        entries.sort_by_cached_key(|e| (e.name.to_lowercase(), e.info.id.clone()));
        entries
    }

    fn info(&mut self, path: &Path) -> Option<ModelInfo> {
        let meta = fs::metadata(path).ok()?;
        let (modified, size) = (meta.modified().ok(), meta.len());
        if let Some(known) = self.known.get(path)
            && known.modified == modified
            && known.size == size
        {
            return known.info.clone();
        }
        let info = if size > MAX_BYTES {
            Err("too large".to_owned())
        } else {
            let file = fs::read(path).map_err(|e| e.to_string());
            file.and_then(|file| ModelInfo::read(&file))
        };
        if let Err(e) = &info {
            log::info(format!("not a model: {}: {e}", file_name(path)));
        }
        let info = info.ok();
        let known = Known {
            modified,
            size,
            info: info.clone(),
        };
        self.known.insert(path.to_owned(), known);
        info
    }

    /// Loads the model `id` of the last [`Library::list`].
    pub fn load(&self, id: &str) -> Result<Model, String> {
        let path = self
            .files
            .get(id)
            .ok_or("the model is not in the library")?;
        let file = fs::read(path).map_err(|e| format!("could not read the file: {e}"))?;
        if model_id(&file) != id {
            return Err("the file has changed".to_owned());
        }
        load_model(&file)
    }

    /// Where the file of model `id` of the last [`Library::list`] is.
    pub fn path(&self, id: &str) -> Option<&Path> {
        self.files.get(id).map(PathBuf::as_path)
    }

    /// Puts a model file into the folder, unless the model is there already.
    pub fn add(&mut self, name: &str, file: &[u8]) -> Result<Entry, String> {
        load_model(file)?;
        let id = model_id(file);
        let find = |list: Vec<Entry>| list.into_iter().find(|e| e.info.id == id);
        if let Some(entry) = find(self.list()) {
            return Ok(entry);
        }
        write_new(&self.folder, &safe_name(name, "Model"), "nam", file)
            .map_err(|e| format!("could not save it to {}: {e}", self.folder.display()))?;
        find(self.list()).ok_or_else(|| "the model library is full".to_owned())
    }
}

/// Adds the files in `folder` with one of `extensions` to `out`. Links to folders are not
/// followed: they could lead round in circles.
pub(crate) fn find_files(folder: &Path, extensions: &[&str], depth: usize, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if entry.file_type().is_ok_and(|t| t.is_dir()) {
            if depth < MAX_DEPTH {
                find_files(&path, extensions, depth + 1, out);
            }
        } else if path
            .extension()
            .is_some_and(|e| extensions.iter().any(|x| e.eq_ignore_ascii_case(x)))
            && out.len() < MAX_FILES
        {
            out.push(path);
        }
    }
}

/// The folder inside `library` that a file of it is in, with `/` between names on every system;
/// empty for a file that is right in the library's.
pub(crate) fn folder_in(library: &Path, file: &Path) -> String {
    let inside = file.parent().and_then(|p| p.strip_prefix(library).ok());
    let names = inside.into_iter().flat_map(Path::iter);
    names
        .map(|name| name.to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

fn file_name(path: &Path) -> String {
    path.file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// A file name (without `.nam`) that every system takes, from one of any origin; `fallback` if
/// nothing is left of it.
pub(crate) fn safe_name(name: &str, fallback: &str) -> String {
    let name = match name.len().checked_sub(4) {
        Some(at) if name.is_char_boundary(at) && name[at..].eq_ignore_ascii_case(".nam") => {
            &name[..at]
        }
        _ => name,
    };
    let clean: String = name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            c if c.is_control() => '-',
            c => c,
        })
        .take(100)
        .collect();
    let clean = clean.trim_matches(|c: char| c == '.' || c.is_whitespace());
    // Windows keeps some names for devices, with any extension.
    let stem = clean.split('.').next().unwrap_or_default().to_uppercase();
    let device = ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str())
        || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")));
    match clean {
        "" => fallback.to_owned(),
        c if device => format!("{c}-"),
        c => c.to_owned(),
    }
}

/// Writes `file` as `name.ext`, or `name (2).ext` and so on: never over another file.
pub(crate) fn write_new(folder: &Path, name: &str, ext: &str, file: &[u8]) -> io::Result<()> {
    fs::create_dir_all(folder)?;
    let mut tried = 1;
    loop {
        let path = folder.join(match tried {
            1 => format!("{name}.{ext}"),
            n => format!("{name} ({n}).{ext}"),
        });
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut f) => {
                let written = f.write_all(file);
                if written.is_err() {
                    drop(f);
                    let _ = fs::remove_file(&path); // half of a file this call made
                }
                return written;
            }
            Err(e) if e.kind() == ErrorKind::AlreadyExists && tried < 1000 => tried += 1,
            Err(e) => return Err(e),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BOOST: &str = include_str!("../../../crates/klirr-rig/tests/boost.nam");

    /// An empty folder, deleted at the end.
    struct Temp(PathBuf);

    impl Temp {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("klirr-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn names(list: &[Entry]) -> Vec<&str> {
        list.iter().map(|e| e.name.as_str()).collect()
    }

    #[test]
    fn lists_the_models_in_the_folder() {
        let dir = Temp::new("list");
        let amp = BOOST.replace("\"pedal\"", "\"amp\"");
        fs::create_dir(dir.0.join("amps")).unwrap();
        fs::write(dir.0.join("amps/Plexi.NAM"), &amp).unwrap();
        fs::write(dir.0.join("amps/Same again.nam"), &amp).unwrap();
        fs::write(dir.0.join("boost.nam"), BOOST).unwrap();
        fs::write(dir.0.join("broken.nam"), "RIFF").unwrap();
        fs::write(dir.0.join("notes.txt"), BOOST).unwrap();

        let mut library = Library::new(dir.0.clone());
        let list = library.list();
        assert_eq!(names(&list), ["boost", "Plexi"]);
        assert_eq!(list[1].info.gear_type.as_deref(), Some("amp"));
        assert_eq!([&*list[0].folder, &*list[1].folder], ["", "amps"]);
        assert!(library.load(&list[0].info.id).is_ok());
        assert!(library.load("nope").is_err());
        // For the UI: one flat object.
        let json = serde_json::to_value(&list[0]).unwrap();
        assert_eq!(json["name"], "boost");
        assert_eq!(json["gearType"], "pedal");
        assert_eq!(json["folder"], "");

        // A file that changed is another model.
        let old = list[0].info.id.clone();
        fs::write(dir.0.join("boost.nam"), BOOST.replace("2.0]", "3.25]")).unwrap();
        assert!(library.load(&old).is_err());
        let list = library.list();
        assert_ne!(list[0].info.id, old);
        fs::remove_file(dir.0.join("boost.nam")).unwrap();
        assert_eq!(names(&library.list()), ["Plexi"]);

        library.set_folder(dir.0.join("no such folder"));
        assert!(library.list().is_empty());
    }

    #[test]
    fn adds_files_without_overwriting_any() {
        let dir = Temp::new("add");
        let mut library = Library::new(dir.0.join("new"));
        let first = library.add("My Boost.nam", BOOST.as_bytes()).unwrap();
        assert_eq!(first.name, "My Boost");
        // The same model is not added twice, whatever it is called.
        assert_eq!(library.add("Other.nam", BOOST.as_bytes()).unwrap(), first);
        let other = BOOST.replace("2.0]", "3.0]");
        let second = library.add("My Boost.nam", other.as_bytes()).unwrap();
        assert_eq!(second.name, "My Boost (2)");
        assert_eq!(names(&library.list()), ["My Boost", "My Boost (2)"]);
        assert_eq!(
            fs::read_to_string(dir.0.join("new/My Boost.nam")).unwrap(),
            BOOST
        );
        assert!(library.add("x.nam", b"RIFF").is_err());
    }

    #[test]
    fn file_names_are_made_safe() {
        assert_eq!(safe_name("Plexi.nam", "Model"), "Plexi");
        assert_eq!(safe_name("Plexi.NAM", "Model"), "Plexi");
        assert_eq!(safe_name("../../evil.nam", "Model"), "-..-evil");
        assert_eq!(safe_name("C:\\evil", "Model"), "C--evil");
        assert_eq!(safe_name(".nam", "Model"), "Model");
        assert_eq!(safe_name(" . ", "Model"), "Model");
        assert_eq!(safe_name("con.nam", "Model"), "con-");
        assert_eq!(safe_name("Verstärker é", "Model"), "Verstärker é");
    }
}
