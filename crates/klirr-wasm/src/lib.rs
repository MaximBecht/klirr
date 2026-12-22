//! # klirr-wasm
//!
//! The WebAssembly bridge of **Klirr**: a small C ABI around the rig graph
//! ([`klirr_rig::Rig`]), loaded by the web app's `AudioWorklet`. No wasm-bindgen glue: the module has no imports, and the
//! worklet talks to it through the exported functions below and the module's linear memory.
//!
//! Each WebAssembly instance holds exactly one rig (one instance per worklet), so the state
//! lives in a module-level slot instead of behind a pointer handed to JavaScript. It starts
//! as the default rig (`input → player → gate → amp → cab → delay → reverb → output`), which the
//! global parameters below drive exactly like the fixed engine they replace.
//!
//! ## Protocol
//!
//! 1. `klirr_init(sample_rate)` creates the rig (allocates).
//! 2. `klirr_input_ptr()` and `klirr_output_ptr(channel)` (0 = left, 1 = right) give the
//!    addresses of `f32` buffers of `klirr_max_block()` samples. They never move, but the memory's `ArrayBuffer` is replaced
//!    whenever memory grows, so JavaScript must refresh its typed-array views when
//!    `memory.buffer` changes.
//! 3. Per audio block: write the input samples, call `klirr_process(len)`, read the output.
//! 4. `klirr_set_param(index, value)` with the indices of [`klirr_dsp::Param`]: the global
//!    parameters, which go to the nodes of the default rig by id (`amp`, `delay`, ...; see
//!    [`klirr_rig::global_param`]); `Bypass` bypasses the whole rig.
//! 5. `klirr_take_meters()` returns the address of seven `f32`s: input peak, output peak,
//!    gate open (0/1), limiter gain reduction in dB, the tuner's pitch in Hz (0 for none),
//!    its clarity (0..1) and where in the bar the metronome is (in beats, from 1 on; 0 while off).
//! 6. Custom cabinet IR: `klirr_ir_buffer(len)` returns the address to write `len` samples
//!    to, then `klirr_ir_load(key_len, ir_sample_rate)` loads them for the cabinets whose `ir`
//!    setting is the key in the text buffer (none, or an empty one, for the default rig's).
//!    It allocates: call it from the worklet's message handler, never inside `process`.
//! 7. `klirr_set_tuner(on, mute)` switches the tuner on or off (0/1 each); its reading
//!    comes with the meters. `klirr_set_metronome(on, bpm, beats, clicks, level)` starts, changes
//!    or stops the metronome (see [`klirr_dsp::Rhythm`]).
//!
//! ### Rig graph
//!
//! Text goes in and out as UTF-8 through two buffers: `klirr_text_buffer(len)` returns the
//! address to write `len` bytes to (allocates), and a call that returns text leaves it at
//! `klirr_text_ptr()` with `klirr_text_len()` bytes (valid until the next such call). These
//! work before `klirr_init`.
//!
//! 8. `klirr_set_topology(len)` replaces the graph with the JSON description written to the
//!    text buffer (the shape documented in `klirr_graph::Description`): 0 on success (the
//!    output dips for about 10 ms around the swap, and nodes that keep their id, type and
//!    configuration keep their state), otherwise an error code ([`ERR_TEXT`],
//!    [`ERR_GRAPH`], [`ERR_NOT_INITIALISED`]) with the reason as text. Allocates; call it from
//!    the message handler.
//! 9. `klirr_set_node_param(id_len, name_len, value)`: the text buffer holds a node id
//!    (`id_len` bytes) followed by a parameter name (`name_len` bytes). Returns 1 if the
//!    node has that parameter, else 0.
//! 10. `klirr_set_node_bypass(id_len, on)`: the text buffer holds a node id; `on` = 1
//!     bypasses it (a 10 ms crossfade to its dry input), 0 engages it. Returns 1 if found.
//!     `klirr_node_action(id_len, name_len)`: the text buffer holds a node id, then the name of
//!     an action (such as a looper's `press`), which the node does. Returns 1 if the node has that
//!     action and is not bypassed, else 0.
//! 11. `klirr_topology()` leaves the current description (with the node changes made since)
//!     as text and returns its length.
//! 12. `klirr_catalogue()` leaves the node catalogue (`klirr_rig::catalogue_json`) as text and
//!     returns its length; `klirr_node_type(type_len, config_len)` does the same for one type
//!     with a configuration (the text buffer holds the type key, then the configuration as a
//!     JSON object), or returns 0 with the reason as text.
//! 13. `klirr_collect()` frees the graphs a re-patch replaced. Call it from the message
//!     handler now and then; `klirr_set_topology` does it too.
//!
//! ### NAM models
//!
//! Loading a `.nam` file takes too long for the audio thread. So the main thread does it, in an
//! instance of its own (no `klirr_init` needed), and the worklet gets the result.
//!
//! 14. On the main thread, with a file's bytes in the text buffer: `klirr_model_info(len)` loads
//!     it as a test and leaves what it is (`klirr_rig::ModelInfo`) as JSON text;
//!     `klirr_model_prepare(len)` leaves the bytes for the worklet in place of text. Both
//!     return the length, or 0 with the reason as text if the file cannot be played.
//! 15. In the worklet, `klirr_model_load(id_len, len)`: the text buffer holds the model's id,
//!     then the prepared bytes. Node type `nam:` + id plays it from then on. Returns 0 on
//!     success, otherwise an error code ([`ERR_TEXT`], [`ERR_MODEL`],
//!     [`ERR_NOT_INITIALISED`]) with the reason as text. Allocates.
//!
//! ### Analyzers
//!
//! 16. `klirr_take_taps()` collects what the analyzer nodes heard since the previous call, and the
//!     state of loopers and sample players (call it about 30 times a second), leaves it at `klirr_taps_ptr()` and returns its length in bytes.
//!     The format is that of `klirr_rig::Rig::take_taps`. Real-time safe.
//!
//! ### Recordings
//!
//! 17. For the sample players: `klirr_recording_buffer(len)` returns the address to write `len`
//!     samples to, all of the left channel and then, in stereo, all of the right; or null if there
//!     is no memory for them. Then `klirr_recording_load(key_len, channels, sample_rate)` loads them
//!     for the players whose `sample` setting is the key in the text buffer (the one in the default
//!     rig has the empty key), now and later. Returns 0 on success, otherwise [`ERR_TEXT`],
//!     [`ERR_RECORDING`] or [`ERR_NOT_INITIALISED`] with the reason as text. Allocates.
//!
//! Every function is a no-op (or returns 0 / null / NaN) before `klirr_init`.

use std::cell::RefCell;
use std::sync::Arc;

use klirr_dsp::{IrError, Param, Rhythm};
use klirr_rig::{Recording, Rig, RigControl, TAP_BYTES};

/// Largest block `klirr_process` accepts. Web Audio uses 128-sample render quanta today;
/// the headroom covers configurable render sizes.
pub const MAX_BLOCK: usize = 2048;

/// Output channels: left and right.
pub const OUTPUTS: usize = 2;

/// Number of values written by [`klirr_take_meters`].
pub const METER_COUNT: usize = 7;

struct State {
    rig: Rig,
    control: RigControl,
    input: Vec<f32>,
    output: [Vec<f32>; OUTPUTS],
    meters: [f32; METER_COUNT],
    taps: Vec<u8>,
    ir: Vec<f32>,
    recording: Vec<f32>,
}

/// Text passed in and out (works before init).
struct Text {
    input: Vec<u8>,
    output: Vec<u8>,
}

thread_local! {
    // wasm32-unknown-unknown is single-threaded, so these are plain statics there.
    static STATE: RefCell<Option<State>> = const { RefCell::new(None) };
    static TEXT: RefCell<Text> = const {
        RefCell::new(Text {
            input: Vec::new(),
            output: Vec::new(),
        })
    };
}

fn with_state<R>(default: R, f: impl FnOnce(&mut State) -> R) -> R {
    STATE.with(|s| s.borrow_mut().as_mut().map_or(default, f))
}

/// Creates (or re-creates) the engine. Returns 1 on success, 0 for an unsupported sample rate.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_init(sample_rate: f32) -> u32 {
    if !(sample_rate.is_finite() && sample_rate >= 8000.0) {
        return 0;
    }
    let (rig, control) = Rig::with_channels(sample_rate, 1, OUTPUTS);
    let state = State {
        rig,
        control,
        input: vec![0.0; MAX_BLOCK],
        output: std::array::from_fn(|_| vec![0.0; MAX_BLOCK]),
        meters: [0.0; METER_COUNT],
        taps: vec![0; TAP_BYTES],
        ir: Vec::new(),
        recording: Vec::new(),
    };
    STATE.with(|s| *s.borrow_mut() = Some(state));
    1
}

/// Largest block size accepted by [`klirr_process`].
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_max_block() -> u32 {
    MAX_BLOCK as u32
}

/// Address of the input buffer ([`MAX_BLOCK`] samples), or null before init.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_input_ptr() -> *mut f32 {
    with_state(std::ptr::null_mut(), |s| s.input.as_mut_ptr())
}

/// Address of the output buffer of `channel` (0 = left, 1 = right; [`MAX_BLOCK`] samples), or
/// null before init or for another channel.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_output_ptr(channel: u32) -> *mut f32 {
    with_state(std::ptr::null_mut(), |s| {
        s.output
            .get_mut(channel as usize)
            .map_or(std::ptr::null_mut(), |o| o.as_mut_ptr())
    })
}

/// Processes the first `len` samples of the input buffer into the output buffers.
/// `len` is capped at [`MAX_BLOCK`]. Real-time safe.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_process(len: u32) {
    with_state((), |s| {
        let n = (len as usize).min(MAX_BLOCK);
        let [left, right] = &mut s.output;
        s.rig
            .process_channels(&[&s.input[..n]], &mut [&mut left[..n], &mut right[..n]]);
    });
}

/// Sets parameter `index` (see [`Param`]). Unknown indices and NaN are ignored.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_set_param(index: u32, value: f32) {
    if let Some(p) = Param::from_index(index) {
        with_state((), |s| s.rig.set_param(p, value));
    }
}

/// Current (target) value of parameter `index`, or NaN.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_get_param(index: u32) -> f32 {
    match Param::from_index(index) {
        Some(p) => with_state(f32::NAN, |s| s.rig.param(p)),
        None => f32::NAN,
    }
}

/// Number of parameters. Works before init.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_param_count() -> u32 {
    Param::COUNT as u32
}

/// Smallest value of parameter `index`, or NaN. Works before init.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_param_min(index: u32) -> f32 {
    Param::from_index(index).map_or(f32::NAN, |p| p.info().min)
}

/// Largest value of parameter `index`, or NaN. Works before init.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_param_max(index: u32) -> f32 {
    Param::from_index(index).map_or(f32::NAN, |p| p.info().max)
}

/// Default value of parameter `index`, or NaN. Works before init.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_param_default(index: u32) -> f32 {
    Param::from_index(index).map_or(f32::NAN, |p| p.info().default)
}

/// 1 if parameter `index` only takes whole numbers, 0 otherwise. Works before init.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_param_stepped(index: u32) -> u32 {
    Param::from_index(index).is_some_and(|p| p.info().stepped) as u32
}

/// Reads the meters accumulated since the previous call into a buffer of [`METER_COUNT`]
/// floats and returns its address (null before init).
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_take_meters() -> *const f32 {
    with_state(std::ptr::null(), |s| {
        let m = s.rig.take_meters();
        s.meters = [
            m.input_peak,
            m.output_peak,
            if m.gate_open { 1.0 } else { 0.0 },
            m.limiter_reduction_db,
            m.pitch.map_or(0.0, |p| p.hz),
            m.pitch.map_or(0.0, |p| p.clarity),
            m.beat.unwrap_or(0.0),
        ];
        s.meters.as_ptr()
    })
}

/// Collects what the analyzer nodes heard since the previous call and returns its length in bytes
/// (0 before init); it is at [`klirr_taps_ptr`]. Real-time safe.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_take_taps() -> u32 {
    with_state(0, |s| s.rig.take_taps(&mut s.taps) as u32)
}

/// Address of what [`klirr_take_taps`] collected, or null before init. It never moves.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_taps_ptr() -> *const u8 {
    with_state(std::ptr::null(), |s| s.taps.as_ptr())
}

/// Switches the tuner on (`on` = 1) or off (0); `mute` = 1 silences the output while it is
/// on. Real-time safe.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_set_tuner(on: u32, mute: u32) {
    with_state((), |s| s.rig.set_tuner(on != 0, mute != 0));
}

/// Starts the metronome (`on` = 1), changes what it plays, or stops it (0). Values out of range are
/// clamped (see [`klirr_dsp::Rhythm`]). Real-time safe.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_set_metronome(on: u32, bpm: f32, beats: u32, clicks: u32, level: f32) {
    let small = |n: u32| u8::try_from(n).unwrap_or(u8::MAX);
    let rhythm = Rhythm {
        bpm,
        beats: small(beats),
        clicks: small(clicks),
        level,
    };
    with_state((), |s| s.rig.set_metronome(on != 0, rhythm));
}

/// Processing latency of the rig in samples (0 before init). It changes with the graph.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_latency_samples() -> u32 {
    with_state(0, |s| s.rig.latency_samples() as u32)
}

/// Clears all audio state (tails, filters).
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_reset() {
    with_state((), |s| s.rig.reset());
}

/// Makes room for a custom IR of `len` samples and returns the address to write them to
/// (null before init or for `len` = 0). **Allocates.**
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_ir_buffer(len: u32) -> *mut f32 {
    if len == 0 {
        return std::ptr::null_mut();
    }
    with_state(std::ptr::null_mut(), |s| {
        s.ir.clear();
        s.ir.resize(len as usize, 0.0);
        s.ir.as_mut_ptr()
    })
}

/// Loads the samples written to [`klirr_ir_buffer`] as the custom IR of the cabinets whose `ir`
/// setting is the key in the first `key_len` bytes of the text buffer, then frees the samples.
/// Returns 0 on success; otherwise an [`ir_error_code`] or [`ERR_TEXT`]. **Allocates.**
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_ir_load(key_len: u32, ir_sample_rate: f32) -> u32 {
    read_text(key_len, 0, |text| {
        let Some((key, _)) = text else {
            return ERR_TEXT;
        };
        with_state(ERR_NOT_INITIALISED, |s| {
            let ir = std::mem::take(&mut s.ir);
            match s
                .rig
                .load_custom_ir(&mut s.control, key, &ir, ir_sample_rate)
            {
                Ok(()) => 0,
                Err(e) => ir_error_code(e),
            }
        })
    })
}

/// Makes room for `len` samples of a recording and returns the address to write them to (null
/// before init, for `len` = 0, or if there is not enough memory). **Allocates.**
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_recording_buffer(len: u32) -> *mut f32 {
    if len == 0 {
        return std::ptr::null_mut();
    }
    with_state(std::ptr::null_mut(), |s| {
        s.recording = Vec::new();
        if s.recording.try_reserve_exact(len as usize).is_err() {
            return std::ptr::null_mut();
        }
        s.recording.resize(len as usize, 0.0);
        s.recording.as_mut_ptr()
    })
}

/// Loads the samples written to [`klirr_recording_buffer`] for the sample players that play the
/// key in the first `key_len` bytes of the text buffer. Returns 0 on success, otherwise an error
/// code with the reason left as text. **Allocates.**
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_recording_load(key_len: u32, channels: u32, sample_rate: f32) -> u32 {
    let result = read_text(key_len, 0, |text| {
        let (key, _) = text.ok_or_else(|| (ERR_TEXT, "the key is not UTF-8 text".to_owned()))?;
        with_state(
            Err((ERR_NOT_INITIALISED, "not initialised".to_owned())),
            |s| {
                let samples = std::mem::take(&mut s.recording);
                let recording = Recording::new(samples, channels as usize, sample_rate)
                    .map_err(|e| (ERR_RECORDING, e.to_string()))?;
                s.rig
                    .load_recording(&mut s.control, key, Arc::new(recording));
                Ok(())
            },
        )
    });
    write_status(result)
}

/// Returned by [`klirr_ir_load`], [`klirr_set_topology`], [`klirr_model_load`] and
/// [`klirr_recording_load`] before [`klirr_init`].
pub const ERR_NOT_INITIALISED: u32 = 100;
/// Returned by [`klirr_ir_load`], [`klirr_set_topology`], [`klirr_model_load`] and
/// [`klirr_recording_load`] for text that is not UTF-8.
pub const ERR_TEXT: u32 = 101;
/// Returned by [`klirr_set_topology`] for an invalid graph description.
pub const ERR_GRAPH: u32 = 102;
/// Returned by [`klirr_model_load`] for a model that cannot be played.
pub const ERR_MODEL: u32 = 103;
/// Returned by [`klirr_recording_load`] for samples that cannot be played.
pub const ERR_RECORDING: u32 = 104;

/// Makes room for `len` bytes of text and returns the address to write them to (null for
/// `len` = 0). **Allocates.** Works before init.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_text_buffer(len: u32) -> *mut u8 {
    if len == 0 {
        return std::ptr::null_mut();
    }
    TEXT.with(|t| {
        let mut t = t.borrow_mut();
        t.input.clear();
        t.input.resize(len as usize, 0);
        t.input.as_mut_ptr()
    })
}

/// Address of the text the last text-returning call left.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_text_ptr() -> *const u8 {
    TEXT.with(|t| t.borrow().output.as_ptr())
}

/// Length in bytes of the text the last text-returning call left.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_text_len() -> u32 {
    TEXT.with(|t| t.borrow().output.len() as u32)
}

/// The first `a` bytes of the text buffer and the `b` after them, as strings.
fn read_text<R>(a: u32, b: u32, f: impl FnOnce(Option<(&str, &str)>) -> R) -> R {
    read_bytes(a, b, |parts| {
        let text = parts
            .and_then(|(x, y)| Some((std::str::from_utf8(x).ok()?, std::str::from_utf8(y).ok()?)));
        f(text)
    })
}

/// The first `a` bytes of the text buffer and the `b` after them.
fn read_bytes<R>(a: u32, b: u32, f: impl FnOnce(Option<(&[u8], &[u8])>) -> R) -> R {
    TEXT.with(|t| {
        let t = t.borrow();
        let (a, b) = (a as usize, b as usize);
        f(t.input.get(..a).zip(t.input.get(a..a.saturating_add(b))))
    })
}

/// Leaves `bytes` for [`klirr_text_ptr`] and returns their length.
fn write_bytes(bytes: &[u8]) -> u32 {
    TEXT.with(|t| {
        let mut t = t.borrow_mut();
        t.output.clear();
        t.output.extend_from_slice(bytes);
        t.output.len() as u32
    })
}

/// Leaves `text` for [`klirr_text_ptr`] and returns its length.
fn write_text(text: &str) -> u32 {
    write_bytes(text.as_bytes())
}

/// Leaves what worked and returns its length, or leaves the reason why not and returns 0.
fn write_result(result: Result<impl AsRef<[u8]>, String>) -> u32 {
    match result {
        Ok(bytes) => write_bytes(bytes.as_ref()),
        Err(reason) => {
            write_text(&reason);
            0
        }
    }
}

/// Leaves the reason for an error as text, or none, and returns its code or 0.
fn write_status(result: Result<(), (u32, String)>) -> u32 {
    let (code, reason) = result.err().unwrap_or_default();
    write_text(&reason);
    code
}

/// Replaces the graph with the JSON description in the first `len` bytes of the text
/// buffer. Returns 0 on success, otherwise an error code with the reason left as text.
/// **Allocates.**
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_set_topology(len: u32) -> u32 {
    let result = read_text(len, 0, |text| {
        let Some((json, _)) = text else {
            return Err((ERR_TEXT, "the description is not UTF-8 text".to_owned()));
        };
        with_state(
            Err((ERR_NOT_INITIALISED, "not initialised".to_owned())),
            |s| {
                drop(s.rig.take_retired());
                let patch = s
                    .control
                    .compile_json(json)
                    .map_err(|e| (ERR_GRAPH, e.to_string()))?;
                s.rig.submit(patch);
                Ok(())
            },
        )
    });
    write_status(result)
}

/// Sets parameter `name` of node `id` (the text buffer holds `id`, then `name`). Returns 1
/// if the node has that parameter, 0 otherwise (or for a value that is not finite).
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_set_node_param(id_len: u32, name_len: u32, value: f32) -> u32 {
    read_text(id_len, name_len, |text| {
        let Some((id, name)) = text else { return 0 };
        with_state(0, |s| match s.control.set_param(id, name, value) {
            Some((handle, index)) => u32::from(s.rig.set_node_param(handle, index, value)),
            None => 0,
        })
    })
}

/// Bypasses (`on` = 1) or engages (0) node `id` (the text buffer holds `id`). Returns 1 if
/// the node exists.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_set_node_bypass(id_len: u32, on: u32) -> u32 {
    read_text(id_len, 0, |text| {
        let Some((id, _)) = text else { return 0 };
        with_state(0, |s| match s.control.set_bypass(id, on != 0) {
            Some(handle) => u32::from(s.rig.set_node_bypass(handle, on != 0)),
            None => 0,
        })
    })
}

/// Has node `id` do action `name` (the text buffer holds `id`, then `name`). Returns 1 if the
/// node has that action and is not bypassed, 0 otherwise.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_node_action(id_len: u32, name_len: u32) -> u32 {
    read_text(id_len, name_len, |text| {
        let Some((id, name)) = text else { return 0 };
        with_state(0, |s| match s.control.action(id, name) {
            Some((handle, index)) => u32::from(s.rig.node_action(handle, index)),
            None => 0,
        })
    })
}

/// Leaves the current graph description as text and returns its length (0 before init).
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_topology() -> u32 {
    match with_state(None, |s| Some(s.control.description().to_json())) {
        Some(json) => write_text(&json),
        None => write_text(""),
    }
}

/// Leaves the node catalogue as JSON text and returns its length. Works before init.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_catalogue() -> u32 {
    write_text(&klirr_rig::catalogue_json())
}

/// Leaves one node type's catalogue entry for a configuration as JSON text and returns its
/// length; the text buffer holds the type key (`type_len` bytes), then the configuration as
/// a JSON object (`config_len` bytes, may be 0). Returns 0 with the reason as text for an
/// unknown type or invalid configuration. Works before init.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_node_type(type_len: u32, config_len: u32) -> u32 {
    let result = read_text(type_len, config_len, |text| match text {
        Some((node_type, config)) => klirr_rig::node_type_json(node_type, config),
        None => Err("the text is not UTF-8".to_owned()),
    });
    write_result(result)
}

/// Loads the `.nam` file in the first `len` bytes of the text buffer as a test. Leaves its
/// [`klirr_rig::ModelInfo`] as JSON text and returns its length, or 0 with the reason as text.
/// **Allocates**, and takes long. Works before init.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_model_info(len: u32) -> u32 {
    write_result(read_bytes(len, 0, |bytes| {
        let file = bytes.map_or(&[][..], |(file, _)| file);
        klirr_rig::load_model(file)?;
        Ok(klirr_rig::ModelInfo::read(file)?.to_json())
    }))
}

/// Loads the `.nam` file in the first `len` bytes of the text buffer for [`klirr_model_load`] in
/// another instance: leaves the bytes to give it in place of text and returns their length, or
/// 0 with the reason as text. **Allocates**, and takes long. Works before init.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_model_prepare(len: u32) -> u32 {
    write_result(read_bytes(len, 0, |bytes| {
        klirr_rig::prepare_model(bytes.map_or(&[], |(file, _)| file))
    }))
}

/// Loads a model for node type `nam:` + id: the text buffer holds the id, then the `len` bytes
/// from [`klirr_model_prepare`]. Returns 0 on success, otherwise an error code with the reason
/// left as text. **Allocates.**
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_model_load(id_len: u32, len: u32) -> u32 {
    write_status(read_bytes(id_len, len, |parts| {
        let (id, prepared) = parts
            .and_then(|(id, prepared)| Some((std::str::from_utf8(id).ok()?, prepared)))
            .ok_or_else(|| (ERR_TEXT, "the model's id is not UTF-8 text".to_owned()))?;
        with_state(
            Err((ERR_NOT_INITIALISED, "not initialised".to_owned())),
            |s| {
                let model = klirr_rig::load_prepared_model(prepared).map_err(|e| (ERR_MODEL, e))?;
                s.control.models().insert(id, model);
                Ok(())
            },
        )
    }))
}

/// Frees the graphs a re-patch replaced. **Frees memory**: call it from the message handler.
#[allow(unsafe_code)]
#[unsafe(no_mangle)]
pub extern "C" fn klirr_collect() {
    with_state((), |s| drop(s.rig.take_retired()));
}

/// Stable numeric codes for [`IrError`], as returned by [`klirr_ir_load`].
pub fn ir_error_code(e: IrError) -> u32 {
    match e {
        IrError::Empty => 1,
        IrError::NotFinite => 2,
        IrError::InvalidSampleRate => 3,
        IrError::Silent => 4,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Each test runs on its own thread, so each gets a fresh engine slot.

    #[allow(unsafe_code)]
    fn write(ptr: *mut f32, data: &[f32]) {
        // SAFETY: test-only stand-in for JavaScript writing into linear memory; `ptr` points to
        // a live buffer of at least `data.len()` samples and no Rust reference to it is held.
        unsafe { std::ptr::copy_nonoverlapping(data.as_ptr(), ptr, data.len()) }
    }

    #[allow(unsafe_code)]
    fn read(ptr: *const f32, len: usize) -> Vec<f32> {
        // SAFETY: as above, for reading.
        unsafe { std::slice::from_raw_parts(ptr, len).to_vec() }
    }

    #[test]
    fn everything_is_inert_before_init() {
        assert!(klirr_input_ptr().is_null());
        assert!(klirr_take_meters().is_null());
        assert_eq!(klirr_take_taps(), 0);
        assert!(klirr_taps_ptr().is_null());
        assert!(klirr_get_param(0).is_nan());
        assert_eq!(klirr_ir_load(0, 48_000.0), ERR_NOT_INITIALISED);
        klirr_process(128);
        klirr_set_param(0, 1.0);
        assert_eq!(klirr_param_count(), Param::COUNT as u32);
        assert_eq!(klirr_param_default(Param::Gain as u32), 0.5);
    }

    #[test]
    fn rejects_bad_sample_rates() {
        assert_eq!(klirr_init(f32::NAN), 0);
        assert_eq!(klirr_init(100.0), 0);
        assert_eq!(klirr_init(48_000.0), 1);
    }

    #[test]
    fn processes_like_the_rig() {
        assert_eq!(klirr_init(48_000.0), 1);
        let mut reference = Rig::new(48_000.0);
        for (p, v) in [
            (Param::Channel, 2.0),
            (Param::Gain, 0.8),
            (Param::ReverbMix, 0.3),
        ] {
            klirr_set_param(p as u32, v);
            reference.set_param(p, v);
        }
        assert_eq!(klirr_get_param(Param::Channel as u32), 2.0);

        let input: Vec<f32> = (0..1024).map(|i| 0.3 * (i as f32 * 0.05).sin()).collect();
        let mut expected = vec![0.0; input.len()];
        reference.process(&input, &mut expected);

        let mut got = Vec::new();
        for block in input.chunks(128) {
            write(klirr_input_ptr(), block);
            klirr_process(block.len() as u32);
            got.extend(read(klirr_output_ptr(0), block.len()));
            // The default rig is mono: it plays the same on both sides.
            assert_eq!(
                read(klirr_output_ptr(1), block.len()),
                got[got.len() - 128..]
            );
        }
        assert_eq!(got, expected);
        assert!(klirr_output_ptr(2).is_null());

        let meters = read(klirr_take_meters(), METER_COUNT);
        assert!(
            meters[0] > 0.29 && meters[0] <= 0.3,
            "input peak {}",
            meters[0]
        );
        assert!(meters[1] > 0.0);
    }

    #[test]
    fn loads_custom_ir_and_reports_errors() {
        assert_eq!(klirr_init(48_000.0), 1);
        let mut ir = vec![0.0_f32; 2400];
        ir[0] = 1.0;
        ir[10] = -0.4;
        let ptr = klirr_ir_buffer(ir.len() as u32);
        write(ptr, &ir);
        assert_eq!(klirr_ir_load(0, 44_100.0), 0);

        let ptr = klirr_ir_buffer(16);
        write(ptr, &[0.0; 16]);
        assert_eq!(klirr_ir_load(0, 48_000.0), ir_error_code(IrError::Silent));
        assert!(klirr_ir_buffer(0).is_null());
        // Buffer was consumed: loading again sees an empty IR.
        assert_eq!(klirr_ir_load(0, 48_000.0), ir_error_code(IrError::Empty));
    }

    #[test]
    fn tuner_reading_comes_with_the_meters() {
        assert_eq!(klirr_init(48_000.0), 1);
        klirr_set_tuner(1, 1);
        let mut out = Vec::new();
        for block in 0..150 {
            let g: Vec<f32> = (0..128)
                .map(|i| {
                    let t = (block * 128 + i) as f32 / 48_000.0;
                    0.3 * (std::f32::consts::TAU * 196.0 * t).sin()
                })
                .collect();
            write(klirr_input_ptr(), &g);
            klirr_process(128);
            out = read(klirr_output_ptr(0), 128);
        }
        let meters = read(klirr_take_meters(), METER_COUNT);
        assert!((meters[4] - 196.0).abs() < 0.1, "pitch {}", meters[4]);
        assert!(meters[5] > 0.9, "clarity {}", meters[5]);
        assert!(out.iter().all(|&s| s.abs() < 1e-4), "muted");

        klirr_set_tuner(0, 0);
        assert_eq!(read(klirr_take_meters(), METER_COUNT)[4], 0.0);
    }

    #[test]
    fn metronome_is_heard_and_reports_its_beat() {
        assert_eq!(klirr_init(48_000.0), 1);
        write(klirr_input_ptr(), &[0.0; 128]);
        klirr_set_tuner(1, 1); // mutes the amp, not the metronome
        let run = |blocks: u32| {
            (0..blocks).fold(0.0_f32, |peak, _| {
                klirr_process(128);
                read(klirr_output_ptr(1), 128)
                    .iter()
                    .fold(peak, |p, s| p.max(s.abs()))
            })
        };
        run(20);
        assert_eq!(read(klirr_take_meters(), METER_COUNT)[6], 0.0);
        klirr_set_metronome(1, 120.0, 4, 1, 1.0);
        assert!(run(20) > 0.3);
        let beat = read(klirr_take_meters(), METER_COUNT)[6];
        assert!((beat - 1.107).abs() < 0.01, "{beat}"); // 20 blocks are 53 ms
        run(180);
        let beat = read(klirr_take_meters(), METER_COUNT)[6];
        assert!((beat - 2.067).abs() < 0.01, "{beat}");
        klirr_set_metronome(0, 120.0, 4, 1, 1.0);
        run(100);
        assert!(run(300) < 1e-3);
        assert_eq!(read(klirr_take_meters(), METER_COUNT)[6], 0.0);
        klirr_set_tuner(0, 0);
    }

    #[test]
    fn process_caps_the_block_length() {
        assert_eq!(klirr_init(48_000.0), 1);
        klirr_process(u32::MAX); // must not panic
        assert!(klirr_latency_samples() > 0);
    }

    fn put_text(parts: &[&str]) {
        let all: String = parts.concat();
        let ptr = klirr_text_buffer(all.len() as u32);
        // SAFETY: as in `write`, for bytes.
        #[allow(unsafe_code)]
        unsafe {
            std::ptr::copy_nonoverlapping(all.as_ptr(), ptr, all.len())
        }
    }

    #[allow(unsafe_code)]
    fn take_text() -> String {
        // SAFETY: as in `read`, for bytes.
        let bytes = unsafe {
            std::slice::from_raw_parts(klirr_text_ptr(), klirr_text_len() as usize).to_vec()
        };
        String::from_utf8(bytes).unwrap()
    }

    const DELAY_ONLY: &str = r#"{
        "nodes": [
            { "id": "in", "type": "input" },
            { "id": "echo", "type": "delay", "params": { "time_ms": 10, "mix": 1, "feedback": 0 } },
            { "id": "out", "type": "output" }
        ],
        "cables": [
            { "from": { "node": "in", "port": "out" }, "to": { "node": "echo", "port": "in" } },
            { "from": { "node": "echo", "port": "out" }, "to": { "node": "out", "port": "in" } }
        ]
    }"#;

    fn run_block(value: f32) -> Vec<f32> {
        write(klirr_input_ptr(), &[value; 128]);
        klirr_process(128);
        read(klirr_output_ptr(0), 128)
    }

    #[test]
    fn sets_a_topology_and_node_params() {
        assert_eq!(klirr_init(48_000.0), 1);
        let default_latency = klirr_latency_samples();
        put_text(&[DELAY_ONLY]);
        assert_eq!(klirr_set_topology(DELAY_ONLY.len() as u32), 0);
        for _ in 0..10 {
            run_block(0.0); // through the dip
        }
        assert_eq!(klirr_latency_samples(), 0);
        assert_ne!(default_latency, 0);
        // The dry signal plus one echo, 10 ms later.
        for _ in 0..10 {
            run_block(0.25);
        }
        let out = run_block(0.25);
        assert!((out[127] - 0.5).abs() < 1e-6, "{}", out[127]);

        put_text(&["echo", "mix"]);
        assert_eq!(klirr_set_node_param(4, 3, 0.0), 1);
        put_text(&["echo", "volume"]);
        assert_eq!(klirr_set_node_param(4, 6, 0.0), 0);
        put_text(&["nope", "mix"]);
        assert_eq!(klirr_set_node_param(4, 3, 0.0), 0);
        for _ in 0..200 {
            run_block(0.25); // the mix glides down
        }
        let out = run_block(0.25);
        assert!((out[127] - 0.25).abs() < 1e-4, "{}", out[127]);

        put_text(&["echo"]);
        assert_eq!(klirr_set_node_bypass(4, 1), 1);
        put_text(&["nope"]);
        assert_eq!(klirr_set_node_bypass(4, 1), 0);

        klirr_topology();
        let json = take_text();
        assert!(json.contains("\"bypass\":true"), "{json}");
        assert!(json.contains("\"mix\":0.0"), "{json}");
        klirr_collect();
    }

    #[test]
    fn actions_reach_the_looper() {
        assert_eq!(klirr_init(48_000.0), 1);
        let json = DELAY_ONLY
            .replace("delay", "looper")
            .replace(r#""time_ms": 10, "mix": 1, "feedback": 0"#, "");
        put_text(&[&json]);
        assert_eq!(klirr_set_topology(json.len() as u32), 0, "{}", take_text());
        for _ in 0..10 {
            run_block(0.0); // through the dip
        }
        let press = || {
            put_text(&["echo", "press"]);
            klirr_node_action(4, 5)
        };
        assert_eq!(press(), 1);
        for _ in 0..100 {
            run_block(0.25);
        }
        assert_eq!(press(), 1);
        for _ in 0..50 {
            run_block(0.0);
        }
        assert!((run_block(0.0)[127] - 0.25).abs() < 1e-6);
        put_text(&["echo", "dance"]);
        assert_eq!(klirr_node_action(4, 5), 0);
        put_text(&["nope", "press"]);
        assert_eq!(klirr_node_action(4, 5), 0);
    }

    #[test]
    fn recordings_play_in_the_default_rig() {
        put_text(&[""]);
        assert!(klirr_recording_buffer(4).is_null());
        assert_eq!(klirr_recording_load(0, 1, 48_000.0), ERR_NOT_INITIALISED);
        assert_eq!(klirr_init(48_000.0), 1);
        let tone: Vec<f32> = (0..9600).map(|i| 0.3 * (i as f32 * 0.05).sin()).collect();
        let load = |key: &str, channels, rate| {
            write(klirr_recording_buffer(tone.len() as u32), &tone);
            put_text(&[key]);
            klirr_recording_load(key.len() as u32, channels, rate)
        };
        let peak = || {
            (0..100)
                .flat_map(|_| run_block(0.0))
                .fold(0.0_f32, |p, y| p.max(y.abs()))
        };
        assert_eq!(klirr_take_taps(), 0, "nothing in it");
        assert_eq!(load("", 2, 44_100.0), 0);
        assert!(peak() < 1e-3);
        put_text(&["player", "play"]);
        assert_eq!(klirr_node_action(6, 4), 1);
        assert!(peak() > 0.05);
        // The header, the id with its padding, three values.
        assert_eq!(klirr_take_taps(), 12 + 8 + 3 * 4);

        assert_eq!(load("another", 1, 48_000.0), 0);
        assert!(peak() > 0.05, "that is not for this player");
        assert_eq!(load("", 3, 48_000.0), ERR_RECORDING);
        assert!(take_text().contains("stereo"));
        assert!(peak() > 0.05, "it plays on");
    }

    #[test]
    fn refuses_bad_topologies() {
        put_text(&[DELAY_ONLY]);
        assert_eq!(
            klirr_set_topology(DELAY_ONLY.len() as u32),
            ERR_NOT_INITIALISED
        );
        assert_eq!(klirr_init(48_000.0), 1);
        let bad = DELAY_ONLY.replace("\"echo\", \"port\": \"in\"", "\"echo\", \"port\": \"in9\"");
        put_text(&[&bad]);
        assert_eq!(klirr_set_topology(bad.len() as u32), ERR_GRAPH);
        assert!(take_text().contains("in9"));
        let ptr = klirr_text_buffer(2);
        put_bytes(ptr, &[0xff, 0xfe]);
        assert_eq!(klirr_set_topology(2), ERR_TEXT);
        // Too long a length reads nothing.
        assert_eq!(klirr_set_topology(1000), ERR_TEXT);
        // The default rig still plays.
        klirr_topology();
        assert!(take_text().contains("\"amp\""));
    }

    #[allow(unsafe_code)]
    fn put_bytes(ptr: *mut u8, data: &[u8]) {
        // SAFETY: as in `write`, for bytes.
        unsafe { std::ptr::copy_nonoverlapping(data.as_ptr(), ptr, data.len()) }
    }

    #[test]
    fn models_go_from_the_main_thread_to_the_worklet() {
        let file = include_str!("../../klirr-rig/tests/boost.nam");
        put_text(&[file]);
        assert!(klirr_model_info(file.len() as u32) > 0);
        let info = take_text();
        assert!(info.contains(r#""gearType":"pedal""#), "{info}");
        let len = klirr_model_prepare(file.len() as u32) as usize;
        assert!(len > 0);
        #[allow(unsafe_code)]
        // SAFETY: as in `read`, for bytes.
        let prepared = unsafe { std::slice::from_raw_parts(klirr_text_ptr(), len).to_vec() };
        let load = || {
            let bytes = [b"boost".as_slice(), &prepared].concat();
            put_bytes(klirr_text_buffer(bytes.len() as u32), &bytes);
            klirr_model_load(5, len as u32)
        };
        assert_eq!(load(), ERR_NOT_INITIALISED);
        assert_eq!(klirr_init(48_000.0), 1);

        let rig = DELAY_ONLY.replace("\"delay\"", "\"nam:boost\"");
        let rig = rig.replace(r#""time_ms": 10, "mix": 1, "feedback": 0"#, "");
        put_text(&[&rig]);
        assert_eq!(klirr_set_topology(rig.len() as u32), ERR_GRAPH);
        assert!(take_text().contains("not loaded"));
        assert_eq!(load(), 0);
        put_text(&[&rig]);
        assert_eq!(klirr_set_topology(rig.len() as u32), 0);
        for _ in 0..10 {
            run_block(0.0); // through the dip
        }
        let out = run_block(0.1);
        assert!((out[0] - 0.2).abs() < 1e-3, "{}", out[0]);
    }

    #[test]
    fn refuses_bad_models() {
        assert_eq!(klirr_init(48_000.0), 1);
        put_text(&["RIFF"]);
        assert_eq!(klirr_model_info(4), 0);
        assert!(take_text().contains(".nam"));
        assert_eq!(klirr_model_prepare(4), 0);
        assert_eq!(klirr_model_load(1, 3), ERR_MODEL);
        assert_eq!(klirr_model_load(1, 1000), ERR_TEXT);
    }

    #[test]
    fn exports_the_catalogue_before_init() {
        let len = klirr_catalogue();
        assert!(len > 100);
        assert!(take_text().contains("\"out_a\""));
        put_text(&["mix", r#"{"inputs":4}"#]);
        assert!(klirr_node_type(3, 12) > 0);
        assert!(take_text().contains("\"in4\""));
        put_text(&["mix", r#"{"inputs":9}"#]);
        assert_eq!(klirr_node_type(3, 12), 0);
        put_text(&["nope"]);
        assert_eq!(klirr_node_type(4, 0), 0);
    }
}
