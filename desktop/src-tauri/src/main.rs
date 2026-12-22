//! Klirr desktop app: the web UI (`web/`, built in desktop mode) in the system webview, and
//! the amp on the native audio host (`klirr-native`), which gets the latency the browser
//! cannot: ASIO, WASAPI exclusive, Core Audio, JACK.
//!
//! The webview only shows the UI. It calls the commands below; the audio runs on the
//! [`audio`] controller's thread and the streams' own threads, never in the webview.

// No console window behind the app in release builds on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod audio;
mod config;
mod log;
mod models;
mod panels;
mod sounds;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use klirr_dsp::Param;
use klirr_native::devices::{self, DeviceInfo};
use klirr_rig::Recording;
use serde::Serialize;
use tauri::ipc::{Channel, InvokeBody, Request, Response};
use tauri::{Manager, RunEvent, State, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::DialogExt;

use audio::{Audio, Event, MeasureReply, NodeChange, StartRequest, Started, Taps};
use config::{Config, Status, Store};
use models::{Entry, Library};
use sounds::{Kind, Sound, Sounds};

/// An audio host, for the driver menu.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HostEntry {
    id: String,
    name: String,
    is_default: bool,
    /// What the Hardware Setup button opens; None where there is nothing to open.
    hardware_setup: Option<&'static str>,
}

/// A device, for the device menus.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeviceEntry {
    name: String,
    channels: u16,
    is_default: bool,
}

#[derive(Serialize)]
struct DeviceLists {
    inputs: Vec<DeviceEntry>,
    outputs: Vec<DeviceEntry>,
}

fn entries(list: Vec<DeviceInfo>) -> Vec<DeviceEntry> {
    list.into_iter()
        .map(|d| DeviceEntry {
            name: d.name,
            channels: d.channels,
            is_default: d.is_default,
        })
        .collect()
}

#[tauri::command]
fn hosts() -> Vec<HostEntry> {
    devices::hosts()
        .into_iter()
        .map(|h| HostEntry {
            id: h.id,
            name: h.name,
            is_default: h.is_default,
            hardware_setup: h.hardware_setup,
        })
        .collect()
}

/// Lists a host's devices (empty `host`: the default host). Can take a moment (ASIO loads its
/// drivers), so it runs off the main thread.
#[tauri::command(async)]
fn devices(host: String) -> Result<DeviceLists, String> {
    let list = devices::list((!host.is_empty()).then_some(host.as_str())).map_err(|e| {
        log::error(format!("listing the devices of {host:?}: {e}"));
        e.to_string()
    })?;
    Ok(DeviceLists {
        inputs: entries(list.inputs),
        outputs: entries(list.outputs),
    })
}

/// The buffer sizes and sample rates a host's devices allow.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BufferChoice {
    sample_rate: u32,
    rates: Vec<u32>,
    default: Option<u32>,
    sizes: Vec<u32>,
    set_by: Option<&'static str>,
}

/// Buffer sizes and sample rates for a host and devices (empty strings: the defaults), the
/// sizes counted at `rate` where Klirr chooses the rate. Like [`devices()`], it can load
/// drivers, so it runs off the main thread.
#[tauri::command(async)]
fn buffer_sizes(
    host: String,
    input: String,
    output: String,
    rate: Option<u32>,
) -> Result<BufferChoice, String> {
    let some = |s: &str| (!s.is_empty()).then(|| s.to_owned());
    let (host, input, output) = (some(&host), some(&input), some(&output));
    let c = devices::buffer_choice(host.as_deref(), input.as_deref(), output.as_deref(), rate)
        .map_err(|e| {
            log::error(format!("asking {host:?} for its buffer sizes: {e}"));
            e.to_string()
        })?;
    Ok(BufferChoice {
        sample_rate: c.sample_rate,
        rates: c.rates,
        default: c.default,
        sizes: c.sizes,
        set_by: c.set_by,
    })
}

/// The settings file, and what it holds. None if the config folder could not be found.
struct Settings(Mutex<Option<(Store, Loaded)>>);

/// What [`load_config`] returns.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Loaded {
    config: Config,
    /// How the file was found when the app started.
    status: Status,
    /// Where the file is, to show the user.
    path: String,
    /// Where an unreadable file was moved to (with [`Status::Broken`]).
    broken_path: Option<String>,
}

const NO_SETTINGS: &str = "the settings folder could not be found";

/// The settings: as the app found them at start, with what was saved since.
#[tauri::command]
fn load_config(settings: State<'_, Settings>) -> Result<Loaded, String> {
    let guard = settings.0.lock().map_err(|_| NO_SETTINGS)?;
    guard
        .as_ref()
        .map(|(_, loaded)| loaded.clone())
        .ok_or_else(|| NO_SETTINGS.to_owned())
}

#[tauri::command]
fn save_config(settings: State<'_, Settings>, config: Config) -> Result<(), String> {
    let mut guard = settings.0.lock().map_err(|_| NO_SETTINGS)?;
    let (store, loaded) = guard.as_mut().ok_or(NO_SETTINGS)?;
    store.save(&config).map_err(|e| {
        log::error(format!("saving the settings: {e}"));
        format!(
            "could not save the settings to {}: {e}",
            store.path().display()
        )
    })?;
    loaded.config = config;
    Ok(())
}

/// Opens the settings file in the app's config folder.
fn open_settings(app: &tauri::App) -> Settings {
    let Ok(dir) = app.path().app_config_dir() else {
        return Settings(Mutex::new(None));
    };
    if config::adopt_legacy(&dir, config::LEGACY_IDENTIFIER) {
        log::info(format!(
            "settings copied from the {} folder",
            config::LEGACY_IDENTIFIER
        ));
    }
    let (store, config, status) = Store::open(&dir);
    log::info(format!("settings file: {status:?}"));
    let loaded = Loaded {
        config,
        status,
        path: store.path().display().to_string(),
        broken_path: (status == Status::Broken).then(|| store.broken_path().display().to_string()),
    };
    Settings(Mutex::new(Some((store, loaded))))
}

#[tauri::command(async)]
fn start(
    audio: State<'_, Audio>,
    request: StartRequest,
    events: Channel<Event>,
    taps: Taps,
) -> Result<Started, String> {
    audio.start(request, events, taps)
}

#[tauri::command(async)]
fn stop(audio: State<'_, Audio>) -> Result<(), String> {
    audio.stop()
}

/// Parameter changes as `[index, value]` pairs; unknown indices are ignored.
#[tauri::command]
fn set_params(audio: State<'_, Audio>, changes: Vec<(u32, f32)>) -> Result<(), String> {
    audio.set_params(
        changes
            .into_iter()
            .filter_map(|(i, v)| Param::from_index(i).map(|p| (p, v)))
            .collect(),
    )
}

/// Replaces the rig graph with a JSON description (nodes and cables, lanes flattened).
#[tauri::command(async)]
fn set_topology(audio: State<'_, Audio>, description: String) -> Result<(), String> {
    audio.set_topology(description)
}

/// Sets parameter `param` of rig node `node`; unknown nodes and parameters are ignored.
#[tauri::command]
fn set_node_param(
    audio: State<'_, Audio>,
    node: String,
    param: String,
    value: f32,
) -> Result<(), String> {
    audio.change_node(NodeChange::Param(node, param, value))
}

/// Bypasses (footswitch off) or engages rig node `node`.
#[tauri::command]
fn set_node_bypass(audio: State<'_, Audio>, node: String, bypass: bool) -> Result<(), String> {
    audio.change_node(NodeChange::Bypass(node, bypass))
}

/// Has rig nodes do `action`, such as a looper's `press`, together; unknown ones are ignored.
#[tauri::command]
fn node_action(audio: State<'_, Audio>, nodes: Vec<String>, action: String) -> Result<(), String> {
    audio.node_action(nodes, action)
}

/// A custom IR: the raw body holds little-endian f32 samples, the headers their rate
/// (`x-sample-rate`) and the key that cabinets know it by (`x-key`). Decoding the file is left to
/// the webview, as in the browser.
#[tauri::command]
fn load_ir(audio: State<'_, Audio>, request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the samples as raw bytes".to_owned());
    };
    // An empty key may arrive as no header at all.
    let key = header(&request, "x-key").unwrap_or_default().to_owned();
    let rate = header(&request, "x-sample-rate")?
        .parse()
        .map_err(|_| "bad rate")?;
    let (words, _) = bytes.as_chunks::<4>();
    let samples = words.iter().map(|&b| f32::from_le_bytes(b)).collect();
    audio.load_ir(key, samples, rate)
}

/// A header that the UI sends along with raw bytes.
fn header<'a>(request: &'a Request<'_>, name: &str) -> Result<&'a str, String> {
    request
        .headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| format!("missing {name} header"))
}

/// A recording for the rig's sample players: the raw body holds little-endian f32 samples, all of
/// the left channel and then, in stereo, all of the right. The headers have the key that players
/// know it by (`x-key`), its channels (`x-channels`) and its rate (`x-sample-rate`).
#[tauri::command]
fn load_recording(audio: State<'_, Audio>, request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the samples as raw bytes".to_owned());
    };
    // An empty key may arrive as no header at all.
    let key = header(&request, "x-key").unwrap_or_default().to_owned();
    let channels = header(&request, "x-channels")?
        .parse()
        .map_err(|_| "bad channels")?;
    let rate = header(&request, "x-sample-rate")?
        .parse()
        .map_err(|_| "bad rate")?;
    let (words, _) = bytes.as_chunks::<4>();
    let samples = words.iter().map(|&b| f32::from_le_bytes(b)).collect();
    let recording = Recording::new(samples, channels, rate).map_err(|e| e.to_string())?;
    audio.load_recording(key, recording)
}

/// The library: the NAM models, and the sound files in the same folder. None if no folder for it
/// could be found.
struct Models {
    library: Mutex<Option<Library>>,
    /// Behind a lock of their own: reading long recordings must not hold up a model.
    sounds: Mutex<Sounds>,
    /// The folder unless the user chooses another.
    default_folder: Option<PathBuf>,
}

impl Models {
    fn new(app: &tauri::App) -> Self {
        let default_folder = app.path().app_data_dir().ok().map(|dir| dir.join("models"));
        Self {
            library: Mutex::new(default_folder.clone().map(Library::new)),
            sounds: Mutex::default(),
            default_folder,
        }
    }

    fn with<T>(&self, f: impl FnOnce(&mut Library) -> Result<T, String>) -> Result<T, String> {
        let mut guard = self
            .library
            .lock()
            .map_err(|_| "the model library is not available")?;
        f(guard
            .as_mut()
            .ok_or("the folder for models could not be found")?)
    }

    /// Does something with the sound files, and the folder they are in.
    fn with_sounds<T>(
        &self,
        f: impl FnOnce(&mut Sounds, &Path) -> Result<T, String>,
    ) -> Result<T, String> {
        let folder = self.with(|library| Ok(library.folder().to_owned()))?;
        let mut sounds = self
            .sounds
            .lock()
            .map_err(|_| "the library is not available")?;
        f(&mut sounds, &folder)
    }
}

/// What [`list_models`] returns.
#[derive(Serialize)]
struct ModelList {
    /// The folder they are in.
    folder: String,
    models: Vec<Entry>,
}

/// The NAM models in `folder` (None: the app's own), which is the library's from then on.
/// Reads every new file, so it runs off the main thread.
#[tauri::command(async)]
fn list_models(models: State<'_, Models>, folder: Option<PathBuf>) -> Result<ModelList, String> {
    let folder = folder.or_else(|| models.default_folder.clone());
    models.with(|library| {
        if let Some(folder) = folder {
            library.set_folder(folder);
        }
        Ok(ModelList {
            models: library.list(),
            folder: library.folder().display().to_string(),
        })
    })
}

/// Lets the user choose a folder for the model library; None if they did not.
#[tauri::command(async)]
fn choose_model_folder(
    window: tauri::WebviewWindow,
    models: State<'_, Models>,
) -> Result<Option<PathBuf>, String> {
    let current = models.with(|library| Ok(library.folder().to_owned()))?;
    // The library may be in a window of its own: the dialog belongs to the one the user is in.
    let window = panels::focused(window.app_handle()).unwrap_or(window);
    let mut dialog = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("The folder with your NAM models, impulse responses and samples");
    if current.is_dir() {
        dialog = dialog.set_directory(current);
    }
    dialog
        .blocking_pick_folder()
        .map(|folder| folder.into_path().map_err(|e| e.to_string()))
        .transpose()
}

/// Shows the model library's folder in the system's file manager.
#[tauri::command(async)]
fn open_model_folder(models: State<'_, Models>) -> Result<(), String> {
    let folder = models.with(|library| Ok(library.folder().to_owned()))?;
    fs::create_dir_all(&folder)
        .map_err(|e| format!("could not create {}: {e}", folder.display()))?;
    tauri_plugin_opener::open_path(&folder, None::<&str>)
        .map_err(|e| format!("could not open {}: {e}", folder.display()))
}

/// Puts a `.nam` file (its name and its text) into the model library.
#[tauri::command(async)]
fn import_model(models: State<'_, Models>, name: String, text: String) -> Result<Entry, String> {
    models.with(|library| library.add(&name, text.as_bytes()))
}

/// The sound files in the library's folder (as [`list_models`] was told last). Reads every new
/// one, so it runs off the main thread.
#[tauri::command(async)]
fn list_sounds(models: State<'_, Models>) -> Result<Vec<Sound>, String> {
    models.with_sounds(|sounds, folder| Ok(sounds.list(folder)))
}

/// Puts a sound file into the library: the raw body is the file, the headers have what it is for
/// (`x-kind`: `ir` or `sample`) and its name, percent-encoded (`x-name`).
#[tauri::command(async)]
fn import_sound(models: State<'_, Models>, request: Request<'_>) -> Result<Sound, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the file as raw bytes".to_owned());
    };
    let kind = match header(&request, "x-kind")? {
        "ir" => Kind::Ir,
        "sample" => Kind::Sample,
        other => return Err(format!("unknown kind of file: {other}")),
    };
    let name = percent_decode(header(&request, "x-name")?);
    models.with_sounds(|sounds, folder| sounds.add(folder, kind, &name, bytes))
}

/// What JavaScript's `encodeURIComponent` made of a text.
fn percent_decode(text: &str) -> String {
    let mut out = Vec::with_capacity(text.len());
    let mut rest = text.as_bytes();
    while let Some((&first, after)) = rest.split_first() {
        let hex = after.get(..2).and_then(|h| std::str::from_utf8(h).ok());
        let byte = hex.and_then(|h| u8::from_str_radix(h, 16).ok());
        match byte {
            Some(byte) if first == b'%' => {
                out.push(byte);
                rest = &after[2..];
            }
            _ => {
                out.push(first);
                rest = after;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The bytes of a sound file of the library.
#[tauri::command(async)]
fn read_sound(models: State<'_, Models>, kind: Kind, id: String) -> Result<Response, String> {
    models.with_sounds(|sounds, _| sounds.read(kind, &id).map(Response::new))
}

/// Shows a file of the library in the system's file manager: a sound of `kind`, or without one a
/// NAM model.
#[tauri::command(async)]
fn reveal_file(models: State<'_, Models>, kind: Option<Kind>, id: String) -> Result<(), String> {
    let path = match kind {
        Some(kind) => models.with_sounds(|s, _| Ok(s.path(kind, &id).map(Path::to_owned))),
        None => models.with(|library| Ok(library.path(&id).map(Path::to_owned))),
    }?
    .ok_or("the file is not in the library")?;
    tauri_plugin_opener::reveal_item_in_dir(&path)
        .map_err(|e| format!("could not show {}: {e}", path.display()))
}

/// Loads model `id` of the library for rig graphs to use as node type `nam:` + id.
#[tauri::command(async)]
fn load_model(
    audio: State<'_, Audio>,
    models: State<'_, Models>,
    id: String,
) -> Result<(), String> {
    if !audio.models().contains(&id) {
        let model = models.with(|library| library.load(&id)).map_err(|e| {
            log::error(format!("loading a NAM model: {e}"));
            e
        })?;
        audio.models().insert(id, model);
    }
    Ok(())
}

#[tauri::command(async)]
fn measure(audio: State<'_, Audio>) -> Result<MeasureReply, String> {
    audio.measure()
}

#[tauri::command]
fn test_tone(audio: State<'_, Audio>, on: bool) -> Result<(), String> {
    audio.test_tone(on)
}

/// Switches the tuner; `mute` silences the amp while it listens.
#[tauri::command]
fn set_tuner(audio: State<'_, Audio>, on: bool, mute: bool) -> Result<(), String> {
    audio.tuner(on, mute)
}

/// Starts the metronome, changes what it plays, or stops it (see `klirr_dsp::Rhythm`).
#[tauri::command]
fn set_metronome(
    audio: State<'_, Audio>,
    on: bool,
    bpm: f32,
    beats: u8,
    clicks: u8,
    level: f32,
) -> Result<(), String> {
    let rhythm = klirr_dsp::Rhythm {
        bpm,
        beats,
        clicks,
        level,
    };
    audio.metronome(on, rhythm)
}

/// Opens the hardware setup for a host and output device (empty strings: the defaults). An
/// ASIO driver's panel can keep it waiting until the user closes it, so it runs off the main
/// thread.
#[tauri::command(async)]
fn hardware_setup(audio: State<'_, Audio>, host: String, output: String) -> Result<(), String> {
    let some = |s: String| (!s.is_empty()).then_some(s);
    audio.hardware_setup(some(host), some(output))
}

/// What the Help window's report needs from the native side.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Diagnostics {
    /// The app's version, as built.
    version: &'static str,
    /// Whether this build has ASIO (and so is GPLv3, see the README).
    asio: bool,
    /// The operating system and its version, e.g. "Windows 11 Pro 10.0.26300 (64-bit)".
    os: String,
    arch: &'static str,
    /// The system webview's version (WebView2, WebKitGTK, WKWebView).
    webview: String,
    /// The log's recent lines, oldest first.
    log: Vec<String>,
    /// The last lines of the previous run, if it did not end cleanly (a crash).
    previous_log: Option<Vec<String>>,
    /// Where the log file is, with the home folder as `~`.
    log_path: Option<String>,
}

/// "Windows 11 Pro 10.0.26300": the edition where the system names one, and the version.
fn describe_os(os: &os_info::Info) -> String {
    let name = os
        .edition()
        .map_or_else(|| os.os_type().to_string(), str::to_owned);
    format!("{name} {}", os.version())
}

#[tauri::command]
fn diagnostics() -> Diagnostics {
    let os = os_info::get();
    let snapshot = log::snapshot();
    Diagnostics {
        version: env!("CARGO_PKG_VERSION"),
        asio: cfg!(feature = "asio"),
        os: format!("{} ({})", describe_os(&os), os.bitness()),
        arch: std::env::consts::ARCH,
        webview: tauri::webview_version().unwrap_or_else(|e| format!("unknown ({e})")),
        log: snapshot.lines,
        previous_log: snapshot.previous,
        log_path: snapshot.path,
    }
}

/// A line for the log from the UI: what it told the user.
#[tauri::command]
fn log_ui(message: String) {
    log::ui(message.chars().take(500).collect::<String>());
}

/// Saves a bug report as `name` in the Downloads folder and shows it there. Returns where it
/// is. The name is the UI's (it is in the email too): `klirr-report-…` and `.txt` only.
#[tauri::command(async)]
fn save_report(app: tauri::AppHandle, name: String, text: String) -> Result<String, String> {
    if !report_name_allowed(&name) {
        return Err(format!("not a report file name: {name}"));
    }
    let dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().document_dir())
        .map_err(|e| format!("no folder to save the report in: {e}"))?;
    let path = dir.join(&name);
    fs::write(&path, text).map_err(|e| format!("could not save {}: {e}", path.display()))?;
    log::info(format!("bug report saved as {name}"));
    // Showing it is a convenience: the path is shown either way.
    let _ = tauri_plugin_opener::reveal_item_in_dir(&path);
    Ok(path.display().to_string())
}

fn report_name_allowed(name: &str) -> bool {
    name.starts_with("klirr-report-")
        && name.ends_with(".txt")
        && name.len() < 64
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
        && !name.contains("..")
}

/// Where the Help window's links may lead: the support address, the website, the source.
/// An entry ending in `/` or `?` allows what follows it; the entry without it is allowed too.
const LINKS: &[&str] = &[
    "mailto:support@bechtstudio.com?",
    "https://bechtstudio.com/",
    "https://klirr.bechtstudio.com/",
    "https://github.com/MaximBecht/klirr/",
];

fn link_allowed(url: &str) -> bool {
    LINKS
        .iter()
        .any(|&prefix| url.starts_with(prefix) || url == &prefix[..prefix.len() - 1])
}

/// Opens a link of the Help window in the system's browser or mail program.
#[tauri::command]
fn open_link(url: String) -> Result<(), String> {
    if !link_allowed(&url) {
        return Err(format!("not a link Klirr opens: {url}"));
    }
    tauri_plugin_opener::open_url(&url, None::<&str>).map_err(|e| {
        log::error(format!("opening a link: {e}"));
        format!("could not open the link: {e}")
    })
}

/// How long the window may stay hidden. It opens hidden and the UI shows it once it has
/// sized it to the amp; if the UI fails before that, the window is shown anyway.
const SHOW_FALLBACK: Duration = Duration::from_secs(5);

/// The label of the main window.
const MAIN: &str = "main";

/// Builds the main window as `tauri.conf.json` has it. That it is not built from there by itself
/// (`create`) is for the panels, which the UI can open windows for.
fn open_main_window(app: &tauri::App) -> tauri::Result<WebviewWindow> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == MAIN)
        .ok_or(tauri::Error::WindowNotFound)?;
    let handle = app.handle().clone();
    WebviewWindowBuilder::from_config(app, config)?
        .on_new_window(move |url, features| panels::answer(&handle, &url, features))
        .build()
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Audio::spawn())
        .setup(|app| {
            let path = app.path();
            log::init(
                path.app_log_dir().ok().as_deref(),
                path.home_dir().ok().as_deref(),
            );
            log::info(format!(
                "Klirr {}{} on {} ({}), webview {}",
                env!("CARGO_PKG_VERSION"),
                if cfg!(feature = "asio") {
                    " with ASIO"
                } else {
                    ""
                },
                describe_os(&os_info::get()),
                std::env::consts::ARCH,
                tauri::webview_version().unwrap_or_default()
            ));
            app.manage(open_settings(app));
            app.manage(Models::new(app));
            let window = open_main_window(app)?;
            std::thread::spawn(move || {
                std::thread::sleep(SHOW_FALLBACK);
                if window.is_visible().is_ok_and(|visible| !visible) {
                    let _ = window.show();
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            hosts,
            devices,
            buffer_sizes,
            load_config,
            save_config,
            start,
            stop,
            set_params,
            set_topology,
            set_node_param,
            set_node_bypass,
            node_action,
            load_ir,
            load_recording,
            list_models,
            choose_model_folder,
            open_model_folder,
            import_model,
            load_model,
            list_sounds,
            import_sound,
            read_sound,
            reveal_file,
            measure,
            test_tone,
            set_tuner,
            set_metronome,
            hardware_setup,
            diagnostics,
            log_ui,
            save_report,
            open_link
        ])
        .build(tauri::generate_context!())
        .expect("could not start the Klirr window");
    app.run(|app, event| match event {
        // The app ends with its last window, and the panels' belong to the main one.
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::Destroyed,
            ..
        } if label == MAIN => panels::close_all(app),
        RunEvent::Exit => {
            // Close the devices cleanly (ASIO drivers in particular want that) before exiting.
            let _ = app.state::<Audio>().stop();
            log::exit();
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::{link_allowed, percent_decode, report_name_allowed};

    #[test]
    fn file_names_arrive_as_they_were() {
        assert_eq!(percent_decode("My%20caf%C3%A9%20IR.wav"), "My café IR.wav");
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("%zz%2"), "%zz%2");
    }

    #[test]
    fn reports_are_saved_under_their_own_names_only() {
        assert!(report_name_allowed("klirr-report-20261124-184307.txt"));
        assert!(!report_name_allowed("klirr-report-../../evil.txt"));
        assert!(!report_name_allowed("klirr-report-x.exe"));
        assert!(!report_name_allowed("klirr-report-a/b.txt"));
        assert!(!report_name_allowed("settings.json"));
    }

    #[test]
    fn only_the_help_panels_links_open() {
        assert!(link_allowed("mailto:support@bechtstudio.com"));
        assert!(link_allowed("mailto:support@bechtstudio.com?subject=Bug"));
        assert!(link_allowed("https://bechtstudio.com/en/work/klirr"));
        assert!(link_allowed("https://klirr.bechtstudio.com"));
        assert!(link_allowed("https://github.com/MaximBecht/klirr/releases"));
        assert!(!link_allowed("https://klirr.bechtstudio.com.example.org/"));
        assert!(!link_allowed("https://github.com/MaximBecht/klirr-fake"));
        assert!(!link_allowed("mailto:someone@example.org"));
        assert!(!link_allowed("file:///C:/Windows/System32/cmd.exe"));
    }
}
