# Klirr — project plan

> **Klirr** — the free & open-source guitar amp, in your browser (and later on your desktop).
>
> The name comes from the German *Klirrfaktor*: total harmonic distortion — exactly what an
> amp's gain stage produces.

This document records the decisions behind Klirr. It is the reference for what we build and
why. Update it when a decision changes.

---

## 1. Goals

- A **small, easy to use** guitar amp simulator: plug a guitar into a sound card, open a web
  page, play.
- **Publicly hosted** on Cloudflare at **zero cost** (the rest of the infrastructure is already
  there).
- **Clean sound**: no artefacts beyond the intended clean / crunch / high-gain character.
- **Performant** processing that also works on modest machines.
- A **public, open-source repository** following best practices: tests, CI/CD, documentation.
- Later: an optional **desktop app** with lower latency.

## 2. Decisions

| Topic | Decision |
|---|---|
| Name | **Klirr**, with a vacuum-tube logo next to the word mark |
| Tagline | "the free & open-source guitar amp" (+ "in your browser" / "and on your desktop") |
| License | **MIT** |
| DSP core | **Rust**, from the start, shared by the web and desktop versions |
| First target | **Web version** (Rust → WebAssembly in an `AudioWorklet`) |
| UI | TypeScript + Vite, ESLint + Prettier |
| Hosting | Cloudflare Workers **static assets** (no Worker code on the request path) |
| Desktop (later) | Tauri: UI in the webview, audio in the native Rust backend via `cpal` |
| Native audio backends | `cpal`: WASAPI shared + optional ASIO on Windows, Core Audio, ALSA/JACK. WASAPI exclusive through the `wasapi` crate (safe bindings, Windows only) |
| Distribution (desktop) | GitHub Releases built by CI from a version tag; the site's download button links to the releases page |
| Cabinet sound | Built-in cabinets generated in code (no third-party files) + load your own IR |
| Samples to try the amp with | Riffs of our own, played by a string synthesiser in code (no third-party files) + load your own sound files |
| Technical names | repo `klirr`, crate `klirr-dsp`, web package `klirr-web`, desktop app id `com.bechtstudio.klirr` |
| Web address | `klirr.bechtstudio.com` (the app); product page on bechtstudio.com |
| Bug reports | Email to support@bechtstudio.com from the Help window; the report (system, audio setup, log) only with the user's consent, saved as a file to attach. No server |
| Windows installer | One installer with both builds; **ASIO support (GPLv3)** is a component, selected by default |
| Release trust | `SHA256SUMS`, a GitHub build attestation per file, immutable releases; code signing later |

### Why Rust from the start

A desktop app only gets lower latency if the audio runs natively, outside the webview. That
needs the DSP in Rust anyway. Writing it once in Rust and compiling it to WebAssembly for the
web avoids a second implementation later. The trade-off is more up-front work, because the
web version cannot lean on the browser's built-in audio nodes.

### Why the audio runs on the user's machine

A server can only reach its own sound card, and sending audio to a server and back adds
50–200 ms of latency. So all processing happens locally: in the browser for the web version,
natively in the desktop app. The server only delivers files.

## 3. Artefacts the design avoids

Typical causes of sound artefacts in simple amp simulators, and how Klirr prevents each one.
Every row has a regression test in `crates/klirr-dsp/tests/regressions.rs`.

| Artefact | Typical cause | How Klirr avoids it |
|---|---|---|
| Buzz or clicks at the audio block rate | Filter state reset or rescaled at every block | Every stage runs per sample with continuous state; output is identical for any host block size |
| Lost dynamics, gain "stepping" | Normalising the distortion output per block | Static gain per setting; quiet playing stays quiet |
| Fizzy, metallic, off-pitch distortion | Aliasing from waveshaping at the base sample rate | 4× oversampling plus antiderivative anti-aliasing (ADAA) |
| Chopped note tails, clicks from the gate | Gate switching whole blocks, no attack/release | Per-sample envelope, hold time, 6 dB hysteresis, smooth fades |
| Reverb or delay blowing up | Feedback gain ≥ 1 | Feedback capped below 1 in every loop |
| Crackle while turning knobs | Coefficient jumps or state resets on parameter changes | Parameters glide; tone stack uses state-variable filters; channels and cabinets warm up before crossfading |
| DC offset, thumps | Asymmetric clipping without a DC blocker | DC blocker after every amp channel |
| Harsh digital clipping | EQ boosts or master pushing the output past 0 dBFS | Master after the EQ, safety limiter at −1 dBFS |
| Dropouts | Separate input/output streams drifting apart | Single processing callback (`AudioWorklet` / duplex stream) |

## 4. Architecture

### 4.1 Repository layout (target)

```
klirr/
├── crates/
│   ├── klirr-dsp/        # Pure Rust DSP core: no I/O, no allocation while processing
│   ├── klirr-graph/      # Generic real-time graph executor (nodes, cables, re-patching)
│   ├── klirr-rig/        # Node catalogue: the DSP stages as rig nodes; the default rig
│   ├── klirr-nam/        # Neural Amp Modeler (.nam) models: loading and playback
│   ├── klirr-wasm/       # C-ABI exports of the rig for the AudioWorklet
│   ├── klirr-native/     # Native audio host (cpal); the desktop app's audio side
│   └── klirr-asio/       # Opens an ASIO driver's own control panel (cpal has none)
├── web/                  # Vite + TypeScript UI, AudioWorklet host; also the desktop UI
├── desktop/              # Tauri app: the web UI on the native audio host
├── docs/                 # This plan; later user and developer docs
├── scripts/              # Repository tools (`version.mjs` sets the version everywhere)
└── .github/workflows/    # CI (`ci.yml`) and release builds (`release.yml`)
```

### 4.2 Signal chain

```
Audio input (interface, channel 1 or 2)
  → Input trim                         + input meter
      └→ Tuner (only while open)       YIN pitch detection at ~16 kHz, refined at the full
                                       rate; can mute the output
  → Noise gate                         smooth attack / hold / release, hysteresis
  → High-pass (70 Hz)                  removes rumble; keeps the low E (82 Hz) intact
  → Amp channel (clean / crunch / high gain), each with:
        pre-EQ (tighter high-pass for crunch / high gain) → drive
        → anti-aliased waveshaper(s) at 4× rate → DC blocker
      a new channel warms up silently for 10 ms, then crossfades in over ~10 ms
  → Tone stack                         bass (low shelf) / mid (bell) / treble (high shelf),
                                       state-variable filters that glide per sample
  → Cabinet                            built-in generated IR or your own .wav (convolution)
  → Master volume
  → Delay                              fractional delay line, darkening feedback loop
  → Reverb                             algorithmic (Freeverb-style), feedback capped < 1
  → Safety limiter                     ceiling just below 0 dBFS
  → Output                             + output meter
```

Design rules behind section 3:

- **State is continuous across blocks.** Output does not depend on the host's block size
  (tested: processing in blocks of 1, 37, 128 and 1024 samples gives identical output).
- **No per-block normalisation.** Gain is static per setting; dynamics are preserved.
- **4× oversampling plus ADAA** (antiderivative anti-aliasing) around every non-linearity.
- **Parameters glide** (smoothed over a few ms) instead of jumping. The tone stack uses
  state-variable filters, which stay clean when their gain changes every sample; filter state
  is never reset while playing.
- **Switching never starts a stage cold.** Cabinet convolvers keep running in the background;
  a newly selected amp channel warms up silently before it is crossfaded in.
- **Feedback paths are bounded** (reverb, delay) so nothing can blow up.
- **No allocation and no locks** inside `process`; everything is sized up front.

Reverb note: the earlier idea was a generated reverb IR played through a convolver. In the
Rust core an algorithmic reverb is much cheaper than a seconds-long convolution in WebAssembly,
so the core uses a stable Freeverb-style design. An IR reverb can be added later.

Latency added by the core: 23 samples (oversampling filters) + 32 samples (cabinet
convolution) ≈ 1.1 ms at 48 kHz. Measured cost of the full chain (high gain, cabinet, delay,
reverb): ~1.2 % of one CPU core natively, 81× faster than real time. WebAssembly will be
somewhat slower, still far within budget.

Measured aliasing (1760 Hz sine at maximum gain, energy off the harmonics relative to the
harmonics): clean −72 dB, crunch −68 dB, high gain −70 dB. Without oversampling, a comparable
high-gain stage measures around −22 dB.

The *sample player* sits after the input trim (it is not part of `klirr_dsp::Engine`): it adds a
recording to the guitar, so that the amp can be heard before one is plugged in.

### 4.3 Web version

- **A sample instead of a guitar.** Visitors press *Play sample* under the knobs and hear a riff
  through the amp as it is set, or load a sound file of their own (any format the browser
  decodes, up to 5 minutes; read locally, kept until the page is closed, brought to a peak of
  −6 dBFS, about what a guitar gives). This starts the audio **without asking for the
  microphone**: the worklet simply has no input. *Engage* opens the input while the sample plays
  on. Bypass plays the sample dry. The riffs (`web/src/samples/`) are written for Klirr and
  rendered when they are first played, in about 50 ms, by plucked strings after Karplus and
  Strong; they last whole bars, and what still rings at the end goes on at the start, so they
  loop without a seam. Real recordings can take their place in `library.ts`. A dropped `.wav` of
  less than 3 seconds is an impulse response, anything else a sample. The desktop app's amp view
  has no player.
- The Rust core is compiled to `wasm32-unknown-unknown` (`crates/klirr-wasm`) and loaded into
  an `AudioWorklet`. Worklets cannot `fetch`, so the main thread fetches the module bytes and
  sends them to the worklet, which instantiates them. (Sending bytes rather than a compiled
  `WebAssembly.Module` works in every browser.) Exports are a small C ABI, not wasm-bindgen
  glue; the module has no imports.
- Each worklet instance owns one engine. Audio passes through two fixed buffers in wasm
  memory; the worklet rebuilds its typed-array views whenever memory grows.
- UI → audio: knob changes are sent as messages and smoothed inside the core. Meters come back
  at ~30 fps.
- Optional later: `SharedArrayBuffer` for meters/params. It needs COOP/COEP headers, which are
  set in a static `_headers` file (still no Worker invocation). Those headers also block fonts
  from Google's servers, so **fonts are self-hosted**.

### 4.4 Input and output

- Any input device the OS exposes: PC line-in / mic, USB interface, with pedals or other
  hardware in front.
- **Device + channel selection** (many interfaces show up as one stereo device: input 1 = left,
  input 2 = right).
- `getUserMedia` with **echo cancellation, noise suppression and auto-gain turned off**.
- Input trim with a clip indicator.
- **Output device selection** with `AudioContext.setSinkId` (Chrome, Edge). Detected by
  feature (`'setSinkId' in AudioContext.prototype`), not by browser name. If missing
  (Firefox, Safari), show a **visible notice** near the device picker: audio plays on the
  system default; for full device selection use Chrome or Edge.
- Expected latency in the browser on Windows: roughly 20–40 ms string-to-ear (no ASIO in
  browsers). Fine for practice; documented in the README.
- README note: a guitar wants a high-impedance (Hi-Z / instrument) input. Line-in works but
  sounds weaker and duller; an interface or a pedal in front fixes it.

### 4.5 Cabinets and impulse responses (IRs)

- An IR is a short recording of how a speaker cabinet + mic colour the sound. Without a cabinet
  stage, distortion sounds harsh and fizzy.
- **Built-in cabinets are generated in code** from a speaker model (low bump ~100 Hz, presence
  peaks ~2–3 kHz, steep roll-off above ~5 kHz), e.g. a 1×12 combo and a 4×12 stack. Our own
  work, so it is MIT-licensed with no third-party files.
- **Load your own IR**: drag a `.wav` onto the page. It is read locally and never uploaded.
- Third-party IR packs are **not** shipped: their licenses often forbid redistribution.
- Side project: record your own IRs with the Behringer ECM-8000. Play a sine sweep through the
  cab (clean power amp or the amp's FX return), close-mic it, deconvolve in **REW** (Room EQ
  Wizard, free) with the mic calibration file loaded, export as `.wav`, trim to 20–100 ms with
  a short fade-out, normalise. The result is neutral (measurement mic) and can be shipped with
  the project.

### 4.6 Rig graph

The fixed chain of section 4.2 becomes the default of a **rig**: a graph of nodes patched with
cables, the way guitarists build a pedalboard. Input, pedal, amp, cab, utility and Output
nodes have jacks; a cable runs from an output jack to an input jack.

| Topic | Decision |
|---|---|
| Jacks | **One cable per jack**, like real gear. Parallel paths use a Split (A/B-Y) node and a Mix node. Mono and stereo jacks connect freely; the engine up- or down-mixes |
| Loops | None: a cable that would feed a signal back into itself is refused. A node type lists which inputs feed which outputs, so an amp's effects loop (send → pedals → return) is not taken for one |
| Models | A node switches models within its category (another amp, another pedal). A cable stays only on a jack the new model also has (same id, direction and kind); others come out. Switching never plugs a cable in |
| Lanes | Named, nestable (4 deep), closable containers for chains, with **their own jacks** on the edge: you plug into a lane like into a node. Grouping a selection into a lane routes its outside cables through new jacks, as does dragging a cable or a node across its edge; dissolving a lane joins them again. Lanes are an editor idea only: they are flattened away before the graph reaches the engine, down to the nodes that bypass them |
| Copy and paste | Ctrl+C / Ctrl+V on nodes and lanes, also between graphs and tabs (versioned JSON on the system clipboard). Only cables wholly inside the copy come along |
| Auto-align | "Tidy up" lays every chain out left to right in signal order (longest-path columns, rows ordered to keep cables from crossing; a chain that starts later than others lines up with them where they meet), lane by lane from the inside out, on a 16 px grid |
| Limits | 64 nodes per graph, so the engine can size everything up front (it allows for the hidden ones that bypass lanes on top) |

Layers, each tested on its own:

```
web/src/graph/      editor core (pure TypeScript, no DOM, no audio): model, connection rules,
                    model switching, lanes, undo, signal order, clipboard, auto-align, geometry
web/src/rig/        the engine's node types, the rig being edited, its link to the engine, and the
                    canvas: node faces, lanes, jacks, cables, inspector
crates/klirr-graph  real-time executor: runs a flat graph without allocating (section 4.7)
crates/klirr-rig    the factory nodes, built from klirr-dsp stages (section 4.7)
```

The editor hands the engine a flat graph (`flatten` in `web/src/graph/order.ts`): the nodes on
a path from an Input to an Output, in signal order, with every cable resolved to node jacks.
Nodes off every such path are "unplugged": drawn dimmed, not processed. Stored graphs, presets
and clipboard snippets are read defensively: broken entries are dropped or repaired, and a
node whose type this machine lacks (a model file that is not here) is kept with its cables.

The canvas is behind a flag, and nothing links to it, until it is tested well and offers
enough to become the normal view: `?rig` in the address, or (desktop)
`klirr.rig-canvas` set to `on` in the window's storage. The rig being edited is kept in the
window's storage; on the desktop in `settings.json`, which takes over one that an earlier build
left in the storage. Only a change of the patch itself is sent to the engine as a graph; knobs
and footswitches are sent as such, and moving nodes changes nothing there.

The desktop window around the canvas is the user's to size and maximize, and opens as they left
it; the canvas takes what the menus, the toolbar and the panels leave, as in a browser window. It is
never narrower than the amp. Around the amp the window stays as large as the amp.

**Where something new goes.** A control is on the thing it controls:

| It is about | Place |
|---|---|
| The app or the computer | The upper row: the menus, *Settings*, *Help*; at the right how it goes |
| The rig, all the time while playing | The toolbar |
| The rig, now and then | The menu *Rig*, *Edit* or *View* |
| The view of the canvas | On the canvas, in its corner |
| One node, lane or cable | On it, in its right-click menu, and in the inspector |

What opens is one of three kinds:

- A **panel** is for what one uses with the rig in view: the library, the inspector, the tuner,
  the metronome. It docks beside the canvas, stays open, can go into a window of its own, and is open again on the next
  visit. It has a button in the toolbar, which is lit while it is open, and an entry in *View*.
- A **window** is for what one opens, finishes and leaves: the settings, the help, the presets. It
  lies over the dimmed app, and Escape or a click beside it closes it.
- A **menu** is a choice about what was just clicked. It closes with the choice.

Each has one button that opens it, and its menu entry; what else leads there only links to a page of
it. Nothing else opens over the rig. What the app has to say is a line at the lower edge of the
canvas, and covers nothing that can be clicked.

The **library**, the **inspector**, the **tuner** and the **metronome** are panels beside the canvas
(`web/src/rig/dock.ts`), on either side or one below the other: dragged there by the title bar, or moved with the button in it. The
lines between them size them. In a narrow window one panel at a time lies over the canvas. The
inspector has the settings of what is selected, one to a row, and scrolls, so it has room for nodes
with many of them; what is done with a node is in the node's menu. The layout is kept as `layout`,
next to the rig.

Above the canvas are two low rows. The upper one is about the app: its name, the menus, and at the
right how it goes (*Amp muted*, the power state, the meters). The toolbar is for what is used while
playing: the sound on and off, the panels, *Add* and undo. They are the amp page's own elements, moved
there by `main.ts`. What the audio runs on is in the tooltip of the state, and beside it in a wide
window; what is wrong with it (dropouts, a silent input) is said beside it in any case, or on a phone
by an amber light.

The menus *Rig*, *Edit* and *View* (`web/src/rig/rig-menus.ts`) have everything that can be done with
the rig, with its keys; the toolbar repeats what is used all the time. They are built with the menu of
a right click. Cut, copy and paste are not in *Edit*: a page may not read the clipboard without asking.

What only changes the view of the canvas is on the canvas: zoom and *Fit*, in its lower right corner,
or at the left where a panel lies over the right side. Messages share that line, or go above it, and
the framed rig stays clear of it.

Each panel can go into a window of its own (`web/src/rig/popout.ts`), for users with several
displays. The window is an empty page without scripts: the panel's element moves into it, and the
main window's code goes on working on it. So what is in a panel asks its own element for the document
and the window, and tests elements with `web/src/ui/dom.ts`, as `instanceof` fails between windows. The
windows close with the main one, are not opened again on the next visit (browsers block that), and
their size and place are kept in `layout`. What moves in a panel is drawn with the frames of the window
it is in, as a minimized main window has none. In the desktop app `desktop/src-tauri/src/panels.rs`
answers `window.open`: it makes windows for the panels and for nothing else. There a page cannot close
its window or bring it to the front, so the UI asks for both with a title that the app knows.

The tuner (`web/src/ui/tuner-panel.ts`) keeps the amp silent from when the user opens it until it is
closed, unless *Mute amp* is off. The header says *Amp muted* meanwhile, and a click there lets the amp
play again for this time. A tuner that is still open on the next visit does not mute. On the amp page
the same tuner opens over the amp.

The metronome (`web/src/ui/metronome-panel.ts`) clicks in the engine (`klirr-dsp`'s `metronome`
module), sample by sample, so it does not drift. `Rig` mixes it in at the very end: neither the
tuner's mute nor *Bypass all* silences it, and no effect changes it. It goes on while its panel is
closed, and a lamp on its button blinks with it. It needs no guitar, and stops with the audio.

Presets saved on the canvas hold the whole rig. They are kept in a list of their own, apart
from the amp's presets: the amp cannot show a rig, and neither it nor an older Klirr must
damage one by saving its own list. The canvas opens both kinds; an amp preset opens as the
default rig, with its knobs, and stays as it is. Opening one is a step that undo takes back.

The settings and the help are each a window over the dimmed app (`web/src/ui/paged-window.ts`), with
a search and a list of pages. A page is a `section` with a `data-page` in `web/index.html`, and
nothing else has to know of it. The search finds every setting and every topic of the help by its
name, its text and its `data-keywords`, and leads to it. A setting is there if it is about the app
or the computer; what belongs to one tool, like the reference pitch of the tuner, stays with the
tool. Changes count at once.

**Keyboard shortcuts** can be changed on a page of the settings. Every command is one entry in
`web/src/ui/commands.ts`, with its name and the keys it has at first; the handlers, the menus, the
tooltips, the help and the settings all go by that list, and `Shortcuts` (`shortcuts.ts`) has the
keys as the user set them. What a command does is handed to `Shortcuts.provide`, so the amp page
shows only what is there. Keys count by what they say, not by where they are, and never for two
commands: the page names the one that has them, and asks. Keys typed into a field are the field's,
what is open comes first, and a key without Ctrl or Alt is left to a control that uses it. Fixed are
copy, cut and paste, which come as events of the clipboard, and what is the same everywhere: Escape,
Tab, the arrows and the menu key. Only what differs from the defaults is kept, as `shortcuts` in the
settings file or in the browser. What is stored for commands that this version does not know stays,
so shortcuts for nodes can use the same list.

On the canvas the presets have a window (`web/src/rig/gallery.ts`) that is made for hundreds of
them. At the left are a search and filters: favourites, whose they are, the kind of sound, and the
user's tags. They count together, and each says how many presets it would leave. In the middle are
the user's own and then what comes with Klirr, as cards or as a list, each with a small picture of
its rig. At the bottom is the form that saves the rig, with a name and tags. Only the middle scrolls,
and pictures are drawn only when they come into view. In a narrow window the filters fold away.

*Listen* puts a preset on the canvas and plays a sample through it, so what the app can do is heard
before a guitar is connected. Presets listened to one after the other are one step to undo, which
brings the user's own rig back.

What the user says about a preset is kept with it in the list: its `tags`, whether it is a
`favourite`, and when it was `saved`. All three may be missing. Saving over a preset keeps its tags
and its star unless they are changed, and it cannot be renamed to the name of another. A tag with the
name of a kind of sound (*Clean*, *Lead*) puts a preset among those. What comes with Klirr can only be
a favourite, which has a small list of its own (`favouritePresets` in the settings file).

A **first visit** (no rig stored) starts a tour: six stops, each at the thing itself, which can be
tried right there while the tour waits. It covers only what cannot be guessed from looking: the
sample player, the red light that bypasses, the right click that adds, presets, and lanes. One
click skips it, and it does not come back by itself (`tourSeen` in the settings); Help has it
again, with a list of all the gestures. The most useful ones are also below the canvas, in one line
that is always there; messages lie on the canvas's lower edge. The stops are in
`web/src/rig/tour-stops.ts`, the gestures in `gestures.ts`.

The Add menu opens with a right click: on the canvas, or on a cable, to put a node into it. It
also opens where a new cable is let go, and the node is then plugged in. It lists what fits
there, as category and name, and says at the bottom what the highlighted entry does (`NODE_ABOUT`
in `web/src/rig/catalogue.ts`; a test wants a line for every node type). A search finds all three,
names first. A double click on a cable, or a plug dragged out of its jack, unplugs. After something
was copied, the menu can paste it, which on a phone is the only way.

On a node, a lane's title bar or a closed lane, a right click opens the menu of what can be done
with it: bypass, reset the knobs, unplug, duplicate, copy, cut, group and delete; for a lane also
fold, rename and save. On one of several that are selected, it is for all of them. The menu key
and Shift+F10 open it for what has the keyboard. Each entry is one step to undo, and shows the
keys that do the same. *Unplug* takes the cables out and does not join what was on either side:
deleting a node does not either. The entries are in `web/src/rig/item-menu.ts`.

With **fingers**, holding is a right click, and two fingers zoom and move the view. *Select more*
in the menu makes taps add to the selection, so a lane can be made without a keyboard. *Fit* goes
as far out as the whole rig needs, also on a phone. A finger has to move a little before it turns
a knob, and far away it turns none: it may only have landed there.

**Icons** are in `web/src/ui/icons.ts`: drawn for Klirr, in one line style on a grid of 16 pixels.
An icon stands alone only where everyone knows it (undo, redo, zoom, fit, stop, delete, close), and
then has a name and a `title` with its shortcut; anything else keeps its text beside the icon. What
rigs are made of has an icon and a colour each, the same in the Add menu and the library.

Lanes on the canvas: Ctrl+G packs the selection into a lane, Ctrl+Shift+G dissolves it, and the
Add menu has an empty one, with a cable right through it. What is dragged goes into the lane
under the pointer, and stays connected: a connection takes the shortest way to where things are
now, through a jack at each lane's edge it has to cross. A cable dragged across an edge gets its
jacks the same way, and shows them before it is let go. Spare jacks are used first. A jack made
for a cable goes when nothing is plugged into it any more; the ones a lane starts with, or that
the user adds or names, stay until they are removed. A right click on a lane's jack names or
removes it. An open lane grows with its contents, and what stands around it makes way. A closed
one is a small block: its
input jack stays where it was, and the rig closes up around it, to move apart again when it
opens. Saved lanes form a library, kept next to the presets, and are in the Add menu of every
rig.

A lane with nodes in it, one way in and one way out can be **bypassed**: by the light in the
corner of its title bar, as on a node, or by the footswitch it has when it is closed. The signal
then goes past it, and the nodes in it keep their own switches. Echoes in it ring out, or, as
*When bypassed* says for each lane, are cut off; it then takes no CPU time either. That is part
of the rig's sound, so it is kept with the lane and is not a setting of the app. The engine gets
a hidden A/B-Y in front of such a lane and a hidden mixer behind it
(`web/src/graph/footswitch.ts`), so a press of the switch re-patches nothing.

The library has everything there is to build rigs from: NAM models, cabinets (the built-in ones and
impulse responses), samples, presets and lanes. It has a search, says of each asset where it is and which rigs and lanes use it, and puts it into the rig:
into the selected node, or wherever it is dragged. It is made for thousands of files: the list
(`web/src/ui/virtual-list.ts`) scrolls through all of them and draws only what is in view.

- It is organised with **tags** (`web/src/assets/tags.ts`). An asset can have several, which it
  could not be in several folders: a cabinet is *4×12*, *dark* and *for the band* at once. They are
  given to one asset, or to several chosen with Ctrl and Shift, and kept by the asset's key as
  `tags`, next to the rig. A file's key comes from its contents, so its tags stay when it is renamed,
  moved or deleted and added again. A tag has at most 24 characters and is the same in capitals and
  small letters. The star is the tag *Favourite*. A preset's tags and star are part of the preset:
  the library shows them and filters by them.
- **Folders** are there only where they are real, which is inside the library's folder in the
  desktop app. The library filters by them and never moves a file.
- The search, the kind, the place, the folder and the tags all count together. The menu of tags
  has only those that what is found has, so none of them leads to an empty list.
- A sample has a **player** (`web/src/ui/audio-player.ts`), which plays it as it is, past the rig,
  also while the sound is off; of an impulse response it shows the waveform. It decodes a file when it
  has been chosen for a moment, a large one only when it is played, and holds one at a time.
- In the desktop app the webview plays it, on the system's default output, while the engine has its
  own device. If that is the default one in WASAPI exclusive mode, the webview gets no sound out and
  does not notice, as Chromium goes on with an output that plays to nobody. So the player does not
  start then, and says why. With ASIO it depends on the driver, and the player says what to do if
  nothing is heard.

- Six lanes come with Klirr, tuned to be about equally loud: *Wide Rhythm* (two amps, one on each
  side), *Singing Lead*, *Swirling Fuzz*, *Glass Clean*, and for a whole mix *Open Space* and *Final
  Polish*. They are also in the Add menu, and cannot be deleted; one that is changed and saved
  becomes the user's own. `web/src/rig/built-in.ts` has them as nodes, settings and cables;
  auto-align finds their places.
- Five rigs to start from come with it, a riff and one or two of these lanes each: *Crystal Clean*,
  *Fuzzy Blues*, *Heavy Riffs*, *Soaring Solo* and *Endless Room*. A test keeps them about equally
  loud, and off the limiter.
- The *Showcase* (one more rig, in the library and the presets) shows what a rig can be: the
  four parts of *Nordlicht*, a piece written for it, each through one of these lanes, mixed in
  stereo. The guitar goes through the lane of the lead.
- An asset **comes with Klirr**, is **on this computer**, or is **missing**: something uses it, but
  its file is not here. (`Place` in `web/src/assets/library.ts`. An online source would be one more
  place, and a store next to the ones for local files.)
- Files are the user's own and are never uploaded. On the web they are copied into IndexedDB; on
  the desktop they are the files in a folder the user can choose, subfolders included. Klirr adds
  files there, but never changes or deletes one.
- A file goes by the hash of its contents, so a rig finds it again under any name. A rig whose file
  is missing keeps the reference and shows the file's name; it plays the file once that is added.
  Until then a cabinet sounds like the default one, and a sample player is silent.
- A sound file is an impulse response if it is a `.wav` of less than 3 seconds, else a sample. In
  the desktop's folder, a subfolder's name can say so instead (`IRs`, `Samples`); in the panel,
  files added while it shows only cabinets, or only samples, are added as those.
- Every cabinet has an impulse response of its own.

NAM models are nodes too. A `.nam` file comes in by dropping it on the canvas, through the Add
menu or through the library, and is an amp or a pedal as its `gear_type` says. A node whose model
is missing is kept, unplugged and named. The inspector has the model's levels and, for files that state theirs in
dBu, a Calibrate button that works them out from the audio interface's own level.

Stereo: the guitar, amps, cabinets and NAM models are mono; what comes after them can be
stereo. The overdrive and the fuzz are mono too, as they belong in front of an amp; any other
pedal, a mixer or an A/B-Y is mono or stereo as its *Channels* setting says. A *Left/Right
Split* takes a stereo signal apart into two mono ones, to play each side through nodes of its
own, and a *Left/Right Join* makes two mono signals one in stereo. New choruses, delays, reverbs
and mixers start in stereo, and so does a node that is put into a stereo cable; stored ones stay
as they are, so old rigs sound the same. The Output is always stereo, and plays a mono cable on
both sides. Stereo is drawn in pairs: a stereo jack has two sockets, a stereo cable two strands
and two plugs (one where it goes into a mono jack, which makes both sides one; the inspector
says so too). A lane's jacks look like the signal that goes through them; the output of one that
can be bypassed is stereo if its input is, even with a mono amp in it, as that is what comes
past it. The amp view plays the default rig, which is mono.

The *Looper* is a pedal that records a phrase, of up to a minute, and plays it over and over. Its
footswitch records, plays, overdubs and plays by turns, when it goes down rather than when it comes
up; buttons stop, take the last overdub back, and clear. What comes in always goes on. So where it
is decides what it records: the dry guitar right after the Input, or the finished sound further on.
With an A/B-Y in front of it, the guitar can leave it for another lane, to play a solo over chords
that have a sound of their own. Bypassing or unplugging it keeps the loop; unplugged only at its
input, it is still heard. Changing its channels would lose the loop, so that is refused until it is
cleared. Loops are not saved: they are gone when the audio stops, the node is deleted or another
rig is opened.

The *Sample Player* plays a riff that comes with Klirr, or a sound file, along with whatever comes
in. The default rig has one right after the Input, where a recording is heard like the guitar
itself; further on it can play a backing track past the amp. It plays from the start to the end,
once or round and round. Parts of one piece, which are equally long, belong together: players that
have them start and stop as one, at the same sample in the browser, so two voices never drift apart.
Bypassing a player leaves its part out. Its files are kept in the library. (The web version's amp view has no
library: there, files are kept until the page is closed.)

Analyzers are nodes that show the signal at their place in the rig and pass it on unchanged.
*Level* has the peak and the average in dB, and a graph of the last 10 seconds. *Spectrum* has
how strong each frequency is, with the recent peaks held, the frequency and note under the
pointer, and a mark on mains hum. *Stereo* has the left side drawn against the right, which of
them is louder, and how much of the sound is lost when both are played as one. *Compare* has a
second input, for a signal that it only listens to, usually from an A/B-Y. It draws the
frequencies of both, and shows how much louder, how much later and whether upside down the first
one is. *Oscilloscope* has the shape of the wave. They become mono or stereo by themselves, as the
cables into them are, so plugging one in never changes the sound. Where other nodes have a bypass
they have *Freeze*, which keeps the picture while the sound goes on. One that is unplugged shows
nothing.

### 4.7 Rig graph engine (`klirr-graph`, `klirr-rig`)

The fixed chain of 4.2 is now the *default rig*: a graph `input → player → gate → amp → cab →
delay → reverb → output` that hosts (wasm, desktop) run instead of `klirr_dsp::Engine`. The global
parameters still drive it, by node id, so the current UI works unchanged. `Engine` stays as
it was; a test checks that the default rig sounds the same (within float rounding: the amp
node owns the master volume, which now comes before the cabinet instead of after it, so a
master glide starts one cabinet latency, 32 samples, earlier).

- **`klirr-graph`** knows nothing about amps. A `Factory` declares node types (ports with
  1 or 2 channels; parameters by name) and builds `Processor`s. The `Patcher` (off the audio
  thread) parses the flat JSON description the editor sends, re-validates everything (ids,
  types, ports and directions, one cable per jack, no loops, ≤ 64 nodes, finite parameter
  values), sorts it (Kahn, ties by list order), drops nodes that are not on a path from a
  device input to a device output, builds the processors of new nodes and preallocates all
  buffers. The `Executor` (audio thread) swaps the topology after a 5 ms dip to silence and
  fades back in over 5 ms; nodes keeping id, type and configuration keep their processor
  (state survives a cable edit), and the old topology with removed processors comes back
  through `take_retired` to be freed off the audio thread. Patches that arrive during the
  dip are chained and applied at once. Mono ↔ stereo converts at inputs (duplicate /
  average). Per-node bypass crossfades the first input to the first output over 10 ms, then
  parks (resets, stops running) the node. Device outputs are summed per channel, then one
  safety limiter per pair of channels, which turns both down together so that the stereo image
  stays put. Chunks end exactly at the bottom of the dip and all ramps tick
  per sample, so output stays independent of the host's block size.
- **`klirr-rig`**: node types `input`, `gate`, `compressor`, `overdrive`, `fuzz`, `amp`, `cab`,
  `chorus`, `phaser`, `tremolo`, `delay`, `reverb`, `eq`, `looper`, `player` (Sample Player), `split`
  (A/B-Y; `mode` 0 = A, 1 = B, 2 = both), `mix` (2–4 inputs), `lr_split` (stereo to left and right), `lr_join` (left and
  right to stereo), the analyzers `level`, `spectrum`, `stereo`, `compare` and `oscilloscope`,
  `output`. Configuration (`stereo`, `channel`, `inputs`, `sample`) changes a node's shape and rebuilds
  it; parameters only change its sound. `catalogue_json()` exports the table for the web UI to
  mirror (`web/src/rig/catalogue.ts`; a Vitest test checks it against the real wasm). Amp and
  cabinet are mono.
- Bridges: `klirr-wasm` adds `klirr_set_topology`, `klirr_set_node_param`,
  `klirr_set_node_bypass`, `klirr_node_action`, `klirr_topology`, `klirr_catalogue`, `klirr_node_type` and
  `klirr_collect` (protocol in the crate docs). The desktop app adds the `set_topology`,
  `set_node_param`, `set_node_bypass` and `node_action` commands; the controller remembers the graph (with
  node changes) for the next start.
- **Pedals** that only the rig has, each a stage of `klirr-dsp` with few knobs. The *overdrive*
  adds a soft-clipped copy of the mids and highs to the clean signal, at 4× the rate like the
  amp; its drive hardly changes the loudness. The *fuzz* is two clippers in a row, which keep
  the lows and none of the clean signal, and a tone control with scooped mids. The *compressor*
  has one knob, sustain, for how far down it reaches, with make-up gain to match. The *chorus*
  limits how far it bends the pitch, so fast settings stay in tune, and is a vibrato with the
  mix all the way up. The *phaser* sweeps two notches; its feedback sharpens the peaks and
  cannot run away. The *tremolo* only ever turns down; in stereo it can pan instead.
- **Actions** are what a node can be told to do, by name: a looper's `press`, `stop`, `undo` and
  `clear`. They are no parameters, because those are part of the rig: opening a preset or undoing a
  step must not start a recording. A bypassed node ignores them, and one that finds no audio
  running is not kept for later.
- **The looper** (`klirr_dsp::looper`) sets all its memory aside when it is built, two buffers a
  channel (23 MB in mono at 48 kHz), without filling it, as that would hold up the audio thread
  in the browser. The last overdub has a buffer of its own, so undo is only a gain; the next one
  merges it into the loop, a piece at a time as it plays. The start of a loop is blended with what
  was played on after its end, so that the seam does not click. A node type can say that it holds
  sound (`holds_sound`): it is then run even when unplugged, and counts as an input when the nodes
  on a path are looked for. Its state goes to the window with the analyzers' packets.
- **The sample player** (`klirr_dsp::player`) plays a recording of any sample rate through the
  resampler of the NAM nodes. Its `sample` setting is a key; the host loads recordings under keys
  (`klirr_recording_load`, `load_recording`), before or after the graph that names them. They are
  shared, and swapped into running players like a custom IR, so the audio thread never allocates
  or frees one. While the whole rig is bypassed, what the players play is added to the dry signal.
- **NAM nodes** (`nam:<model id>`) are not in the catalogue: the types depend on the models the
  host has put into the rig's `ModelStore`. A model runs at its own sample rate, through a
  resampler (`klirr_dsp::resample`) if the device's differs. Amps are brought to a common
  loudness (−18 dB) from the file's metadata; pedals play as captured. Parsing a file takes too
  long for the audio thread, where the browser's wasm runs, so the page **prepares** it (weights
  and settled state in a compact form) and the worklet loads that in about 1 ms. The wasm is
  built with SIMD: it runs an A2 model in about 6 % of real time instead of 20 to 40 %.
- **Custom IRs** are loaded under a key, and a cabinet plays the one that its `ir` setting names,
  also when a later patch adds the cabinet. The amp has one IR, under the empty key.
- **Stereo**: the hosts run the rig with one input and two output channels. On a device with
  more outputs every pair plays left and right; a mono one plays both sides. The reverb's two
  tanks hear the sum of both sides and have delays of different lengths, so one side answers on
  both. The delay runs its lines side by side or, with `ping_pong`, to and fro. The mixer's
  pans are balances: the middle is at full level, so panning never makes an input louder.
- **Parallel paths** play in time with each other: where they meet (a mixer, several outputs) the
  executor delays the faster ones until the slowest arrives, so that an amp (23 samples) next to
  a NAM model (none at its own rate) does not partly cancel. The patcher sizes the delays for
  the case that no node is bypassed; a bypass changes them with a 10 ms crossfade, in step with
  its own. The rig's latency stays that of its slowest path, also while an A/B-Y box plays only
  the faster one. A delay or a flipped polarity that is in a NAM capture itself stays; the Compare
  analyzer shows it.
- **Analyzers** only copy what they hear into a ring; the window does the analysis and the
  drawing (`web/src/rig/analyzers/`). `Rig::take_taps` hands the samples out in packets about 30
  times a second: the worklet posts them to the page, and the desktop's audio thread puts them
  into a lock-free ring, from which the controller sends them to the webview over a Tauri
  channel of their own, as raw bytes. A packet that finds no room is lost, never waited for.
  Compare finds the timing of its signals by correlating them, each frequency weighted by how well
  its phase agrees over time rather than by its strength. It says nothing when that is not clear:
  a steady note fits at many offsets, and strong distortion of a dark sound can look flipped.
- Known gaps: the input is one device channel, so the canvas does not offer device channels or a
  stereo input yet.

## 5. Hosting and cost (Cloudflare)

- All audio processing runs on the visitor's machine. Cloudflare only serves files (HTML, JS,
  CSS, `.wasm`), so the Workers CPU limit does not apply.
- Cloudflare docs: "Requests to static assets are free and unlimited", and "Only requests that
  hit a Worker will count against your limits and your bill." → the site uses **0** of the
  free plan's 100,000 requests/day. No bandwidth charges.
- **Do not enable `run_worker_first`**: it would run Worker code on every request (counted,
  and 429 errors on the free plan once the limit is reached).
- Free-plan asset limits: 20,000 files, 25 MiB per file — far more than needed.
- Unconfirmed: whether SPA fallback (`not_found_handling`) counts as a Worker request.
  Irrelevant here: a single page needs no fallback.
- Hosted on a subdomain of the existing domain: `klirr.bechtstudio.com`.
- Only a future API (e.g. saved/shared presets in KV or D1) would count requests, and only for
  those calls.

## 6. Desktop app (later)

- Tauri uses the OS webview (WebView2 on Windows). Web Audio inside the webview would have the
  **same** latency as the browser, so the audio must run in Tauri's **native Rust backend**.
- Audio I/O via `cpal` (`crates/klirr-native`): WASAPI, and ASIO with an extra build step
  (`--features asio`: LLVM for bindgen; the SDK is downloaded by the build). Target latency
  ~5–10 ms. asio-sys's own SDK download breaks on fresh machines such as CI runners, so the
  release workflow fetches the SDK itself (checked against a SHA-256) and sets
  `CPAL_ASIO_DIR`. Builds without `asio` need no SDK; `klirr-asio` (the driver's control
  panel) builds it only with its `sdk` feature.
- cpal's WASAPI is **shared mode only**, with the period Windows picks (usually 10 ms), and
  keeps its client buffer (about 22 ms) full. The low latency comes from ASIO on Windows and
  Core Audio on macOS.
- **WASAPI exclusive mode** (`--host wasapi-exclusive`, `crates/klirr-native/src/exclusive.rs`)
  bypasses the Windows mixer with the device's smallest period, needs no SDK and keeps the
  Windows build MIT, but takes the device away from other programs. It uses the `wasapi`
  crate's safe bindings, so the workspace keeps `unsafe_code = "forbid"`. One thread runs both
  endpoints: the input is event driven and sets the pace; the output is polled and kept only
  as full as the driver needs (learned at start: the largest chunk the driver takes between
  two input periods, plus one period). Event-driven exclusive output was unreliable on the
  Focusrite (its event fired only every second period).
- **Measured** with a loopback cable on a Focusrite Scarlett at 48 kHz (string to ear, engine
  included): ASIO 6.6 ms at 32 frames, 9.0 ms at 64, 15.8 ms at 128, 26.9 ms at 256; WASAPI
  exclusive 11.1 ms with the driver buffer at 32 frames, 14.2 ms at 64, 25.2 ms at 256;
  WASAPI shared about 89 ms whatever the driver buffer. The driver reports none of its own
  latency to WASAPI, and its WASAPI path follows the ASIO buffer size last set, so a small
  driver buffer matters for both.
- cpal opens input and output as two streams. The input pushes into a lock-free ring, the
  output pulls from it and runs the engine (one processing callback, as in section 3). The
  ring is trimmed to a small safety margin so a random phase between the streams adds no
  latency; an underrun plays one block of silence and raises the margin. With ASIO both
  callbacks run in the driver's cycle, input first, so the ring adds nothing.
- `klirr-native measure` runs the same loopback probe as the web app, for a direct
  browser-vs-native comparison.
- The webview only shows the UI and sends parameter changes to the Rust side. The UI is
  `web/` built with `vite --mode desktop`: an `AmpEngine` interface has two implementations,
  the browser's (`AudioEngine`, AudioWorklet + wasm) and the desktop's (`NativeEngine`, Tauri
  IPC), and each build contains only its own. One controller thread in `desktop/src-tauri`
  owns the cpal streams (which must stay on the thread that opened them); commands send it
  requests. Parameters reach the audio thread through a lock-free command ring. A custom IR
  is prepared off the audio thread (`klirr_dsp::CustomIr`) and swapped in, the old one sent
  back to be freed, so the audio thread never allocates. Meters go to the webview 30 times a
  second over a Tauri channel, latency figures once a second.
- The **Settings** window has the whole audio setup: on its *Device* page the driver, the devices, the
  sample rate where the driver lets Klirr choose it, Hardware setup and the test tone; on its
  *Latency* page the buffer size, the figures and the loopback measurement. When an ASIO driver
  asks for a restart, the app reopens the devices by itself. Settings live in a versioned
  `settings.json`; a log survives a crash.
- Installers are small because no browser is bundled. Measured for 0.1.0-alpha.1: Windows
  installer (both builds) 3.3 MiB, macOS universal `.dmg` 6.3 MiB; the Linux AppImage and
  `.deb` together 82 MiB (the AppImage bundles its libraries).
- **Distribution:** `.github/workflows/release.yml` runs on a version tag: Windows installer,
  macOS universal disk image (signed ad hoc, not notarised), Linux AppImage and `.deb`, and a
  source tarball with the ASIO SDK the Windows build used. It drafts a GitHub release with
  `SHA256SUMS` and a build attestation for each file; the draft is published by hand, and
  immutable releases fix the assets and tag once published. Pull requests that touch release
  files run the same builds as a dry run. `scripts/version.mjs set <version>` writes the
  version to every file that holds it. **0.1.0-alpha.1 was published on 2026-11-24** as a
  pre-release. Download button → `github.com/MaximBecht/klirr/releases` (`/releases/latest`
  skips pre-releases). Tauri's updater can read from the same releases. No Google Drive.
- **Licensing per target.** The ASIO SDK is dual-licensed since October 2025: proprietary or
  GPLv3. GPL obligations attach to the binaries that contain the SDK, not to the repository:
  - The source stays **MIT** everywhere. The SDK is not in the repository; the `asio` build
    feature downloads it at build time.
  - **Web, macOS and Linux** builds contain no ASIO and stay **MIT**.
  - The **Windows build with `--features asio`** is a combined work with the SDK and is
    distributed under **GPLv3** (MIT code may be combined into a GPLv3 work). The installer
    ships the GPLv3 text, a notice naming the SDK, and a link to the exact source tag with
    build steps; all dependencies of that build must be GPLv3-compatible (MIT and Apache-2.0
    are). The "ASIO" name and logo follow Steinberg's trademark rules.
  - **Decided:** one Windows installer holds both builds. *ASIO support (GPLv3)* is a
    component, selected by default, that installs the ASIO build in place of the MIT
    (WASAPI-only) one; `/ASIO=0` or `/ASIO=1` sets it for silent installs. The GPLv3 text and
    the source link ship whatever the choice. The NSIS template is Tauri's, with the changes
    marked, in `desktop/src-tauri/windows/`.
  - Release builds install `THIRD-PARTY-NOTICES.txt` (every crate, npm package and prebuilt
    library with its license), generated by `npm run notices` with cargo-about.
  - Alternative, if ever needed: Steinberg's proprietary ASIO license, which would keep the
    Windows binary MIT as well.
- **Code signing:** unsigned Windows installers show a SmartScreen warning (SignPath offers
  free signing for open source; Azure Trusted Signing ≈ $10/month). macOS needs an Apple
  Developer account ($99/year) for signing + notarisation. The alpha launched unsigned; the
  release notes explain how to start it (Windows: *More info › Run anyway*; macOS 15 and
  newer: *System Settings › Privacy & Security › Open Anyway*, since right-click › *Open* no
  longer gets past Gatekeeper).

## 7. Quality and project hygiene

- **Tests:** Rust unit + regression tests for the DSP (block-size invariance, stability,
  aliasing limit, gate smoothness, no NaN/Inf, limiter ceiling). Vitest for the UI and a
  Playwright smoke test with Chrome's fake microphone (a generated pluck-and-silence WAV;
  checks that sound flows, stays finite and under the limiter ceiling, and stops).
- **CI (GitHub Actions):** `cargo fmt --check`, `clippy -D warnings`, tests, a
  `wasm32-unknown-unknown` build, and web lint/format/typecheck/test/build/smoke test on every
  push/PR. Desktop release builds on version tags (`release.yml`; a dry run on PRs that touch
  release files). Production deploy on `main` via `wrangler` (the `deploy` job, after all
  other jobs pass). Later: preview deploy per PR.
- **Merging:** a branch per piece of work, a PR with CI green on all three OSes, merged with
  **squash and merge**: one commit per PR keeps the history on `main` straight. When `main`
  moves under a PR, merge `main` into the branch (no rebase, no force-push); the squash
  folds that merge away. Rebase and merge only for a PR whose separate commits matter.
- **Docs:** README to start. When the project grows: a `docs/` folder (user guide, DSP design,
  contributing).
- Dependabot for Cargo, npm and GitHub Actions.

## 8. Roadmap

### Phase 1 — DSP core (`crates/klirr-dsp`)
- [x] Workspace, MIT license, README, CI (fmt, clippy, docs, tests on 3 OSes, wasm build, MSRV)
- [x] Gate, high-pass, three amp channels with 4× oversampling + ADAA, DC blocker
- [x] Tone stack (SVF), generated cabinets + custom IR convolution
- [x] Delay, reverb, safety limiter, parameter smoothing, meters
- [x] Regression tests for every artefact in section 3 (46 DSP tests in total)
- [x] Offline `render` example (process a DI `.wav`) and `bench` example
- [x] First version of the tube logo (`docs/assets/logo.svg`)
- [ ] Listening test with real DI recordings; tune voicings and cabinets by ear

### Phase 2 — Web version (`crates/klirr-wasm`, `web/`)
- [x] C-ABI WASM exports + AudioWorklet processor
- [x] UI in TypeScript (throttled knob messages, self-hosted fonts, settings remembered locally)
- [x] Device + channel selection, output selection with Firefox/Safari notice
- [x] Drag-and-drop IR loading
- [x] Klirr word mark + tube logo in the UI (first version; the tube glows while engaged)
- [x] Vitest unit tests (incl. the real wasm module), web CI job
- [x] Playwright smoke test with Chrome's fake microphone
- [x] Latency panel: live browser-reported breakdown, loopback measurement (on request only),
  dropout counter (audio clock vs wall clock)
- [ ] Test with a real guitar in Chrome, Edge and Firefox; measure the browser's latency with
  the loopback probe (the README's 20–40 ms is still an estimate)

### Phase 3 — Public launch
- [x] Trademark / GitHub / crates.io / domain check for "Klirr"
- [x] Make the GitHub repository public (immutable releases enabled)
- [x] First public release: **v0.1.0-alpha.1** (desktop, pre-release), published 2026-11-24
- [x] Cloudflare deployment of the web app at `klirr.bechtstudio.com`: `web/wrangler.jsonc`
  (static assets only, custom domain, no `workers.dev` address), security headers in
  `web/public/_headers`, `deploy` job in `ci.yml` on pushes to `main`
- [x] First deploy (2026-11-25): repository secrets `CLOUDFLARE_API_TOKEN` (scoped to the
  account and the bechtstudio.com zone) and `CLOUDFLARE_ACCOUNT_ID`; site and headers checked
- [ ] Preview deploys per PR
- [ ] Product page on bechtstudio.com (`/en/work/klirr`, `/de/arbeit/klirr`) with a "Try in
  browser" button and a Download button to the GitHub releases

### Phase 4 — Desktop app
- [x] Native audio host (`crates/klirr-native`, `cpal`): WASAPI, optional ASIO, Core Audio,
  ALSA/JACK; `devices`, `measure` (loopback probe, same as the web) and `play` commands
- [x] Measure native latency on real hardware (Focusrite Scarlett: ASIO, WASAPI exclusive and
  shared; figures in section 6)
- [ ] Measure the browser on the same hardware for the direct comparison (see Phase 2)
- [x] Optional WASAPI exclusive backend (`wasapi` crate, Windows only)
- [x] Tauri app with the `cpal` audio backend (`desktop/`): the web UI with a driver menu,
  live parameters and IRs, meters, latency estimate and loopback measurement
- [x] Desktop: Audio panel with buffer size and sample rate menus, Hardware Setup (ASIO
  control panel, system sound settings), test tone; reopens the devices when an ASIO driver
  asks for a restart
- [ ] Desktop: device hot-plug events (devices added or removed while the app runs)
- [x] ASIO in a release build: one Windows installer, ASIO as a pre-selected GPLv3 component;
  third-party notices installed with release builds
- [x] Help window: version and build, links, bug report by email with an optional report file
  (desktop: with the app's log, which survives a crash)
- [x] Release workflow → GitHub Releases (Windows, macOS universal, Linux AppImage + `.deb`,
  source + ASIO SDK, `SHA256SUMS`, build attestations)
- [x] Tested the 0.1.0-alpha.1 builds on real machines: Windows, macOS 26, Ubuntu
- [ ] Linux: the fixed-size window opens taller than its content (dark space below; cause not
  known yet)
- [ ] Download button on the site (with the product page, Phase 3)
- [ ] Code signing (SignPath for Windows; Apple notarisation)

### Phase 5 — Rig graph (section 4.6)
- [x] Editor core (`web/src/graph/`): model, connection rules, model switching, lanes,
  undo, signal order, clipboard, auto-align, geometry; Vitest coverage
- [x] Engine: `klirr-graph` executor and `klirr-rig` factory nodes; the default rig sounds
  exactly like today's chain; wasm and desktop bridges take a graph
- [x] Canvas, behind a flag: node faces, knob-styled cables with plug-in animation,
  inspector, Tidy up, copy and paste, undo
- [x] Presets on the canvas store rigs (amp presets open as the default rig)
- [x] First visit: presets as cards to listen to, five rigs to start from, a tour, and the
      gestures below the canvas and in Help
- [x] The desktop window is resizable around the canvas, and remembers its size
- [x] Desktop: the rig being edited is kept in `settings.json`
- [x] Lanes on the canvas: jacks, closing, nesting, a lane library to reuse lanes in any graph
- [x] NAM models as amp and pedal nodes: a model library,
  resampling when the device rate differs, levels from the file's metadata
- [x] Stereo: two output channels on the web and the desktop, stereo nodes on the canvas, pan,
  a wide reverb, a ping-pong delay
- [x] Analyzer nodes: level and spectrum
- [x] First pedals of its own: overdrive, compressor, chorus, tremolo
- [x] Phaser and fuzz pedals
- [x] Looper: record, overdub, undo
- [x] Sample player: riffs and sound files, in the default rig and in the web version's amp view
- [x] Library: NAM models, impulse responses, samples, presets and lanes in one panel, with the
  user's own files kept on their computer, and an impulse response for each cabinet
- [ ] Keyboard shortcuts for nodes: a footswitch or an action, for hands that play
- [ ] Loopers that play in time with each other: the first loop sets the length
- [ ] Loops that are kept, and loaded from `.wav` files
- [ ] MIDI footswitches and expression pedals, and a wah to go with them
- [ ] More pedals: flanger, distortion, auto-wah, octaver
- [ ] The canvas becomes the normal view, once it is tested well and complete enough; until
  then only `?rig` opens it

### Later ideas
- An online source for the library: assets to look through and download next to the local ones.
  It needs hosting, licenses for what is shared, and a check of what is uploaded
- Presets: local presets are in (saved by name; browser storage on the web, the settings
  file on the desktop). Next: preset files to export and import, optionally sharing via a
  small Worker API with KV/D1
- Tuner: first version is in (pitch detection in `klirr-dsp`, reported with the meters;
  tuner panel with tunings, reference pitch and mute). Next: test with a real guitar on
  both platforms, then decide on extras (strobe view, reference tones, flats)
- Metronome: first version is in (tempo with tap, beats in a bar, clicks to a beat, volume). Next, if
  they are missed: a count-in for the looper, delay times in time with it, a choice of sounds, and
  to start and stop it with a key
- NAM models (nodes on the rig canvas, section 4.6): `crates/klirr-nam` (pure Rust, no
  dependency on `klirr-dsp`) loads `.nam` files of format 0.5 to 0.7 (WaveNet A1 and A2, LSTM, `SlimmableContainer` with
  A2's Full and Lite sizes) and runs them per sample without allocating. Checked against
  NeuralAmpModelerCore 0.6 on its example models (A1, A2 Full and Lite, LSTM, containers):
  within float rounding (−87 dB or better); synthetic models are tested against an
  independent reference in CI. Not supported yet: grouped convolutions, FiLM, conditioning
  models, slimmable layer arrays (none used by A1 or A2). Speed: A1 standard about 9 % of one
  core, A2 Full about 12 % (the core runs A2 about twice as fast; block processing would
  help). Next: speed up A2, a choice of A2's size
- IR reverb, more amp voicings, your own recorded cabinet IRs
- TypeScript 7 once typescript-eslint supports it (planned for 7.1). 7.0 passes typecheck,
  tests, build and smoke test, but has no API for typescript-eslint; Dependabot skips 7.0.x.

## 9. Open questions

- Code-signing route for Windows (SignPath vs. Azure Trusted Signing).
- Why the Linux window opens taller than its fixed size (WebKitGTK, the window manager or
  Tauri).

Settled: the name "Klirr" is free to use (trademarks, GitHub, crates.io, npm, domains). The
ASIO SDK license for the Windows release is GPLv3 for the ASIO build, shipped as an optional
component of the one installer (section 6).
