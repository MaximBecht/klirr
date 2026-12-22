# Guitar test checklist

For one session with a real guitar, before the next alpha release. Tick what works. Where
something is off, write down what you did, what you heard and the settings. In **Help**, tick the box
under *Report a bug* and press **Save File** for a report of the setup.

**Stops the release:** clicks, dropouts or silence in normal playing, a wrong tuner, a lost rig or
preset, a crash. Everything else goes on the list for later.

## 1. Setup

- [ ] Guitar in the interface's **Hi-Z / instrument** input, direct monitoring **off**, wired
      headphones, volume low to start
- [ ] Interface at 48 kHz, driver buffer at 64 frames; other audio programs closed
- [ ] Browser: open `https://klirr.bechtstudio.com/?rig` for the canvas, without `?rig` for the amp
- [ ] Desktop: run the current `main`, as the published alpha has no tuner, presets or canvas:
      `git switch main`, `git pull`, `npm install` in `web/` and `desktop/`, then in `desktop/`
      `npm run dev -- --features asio`
- [ ] Desktop canvas: press Ctrl+Shift+I, enter `localStorage.setItem('klirr.rig-canvas', 'on')` in
      the console and restart the app (`'off'` brings the amp back)
- [ ] Play hard: the input meter gets close to the top but does not clip

Interface: ____________  Guitar and pickups: ____________  Build (Help): ____________

## 2. Latency

Connect a cable from an interface output to the input selected in Klirr. **Turn speakers and
headphones down first**, then **Engage**, and **Latency › Measure**. Three runs each; note the middle one.

| Setup | Expected | Measured | Dropouts after 5 min of playing |
|---|---|---|---|
| Chrome | 20–40 ms (estimate) | | |
| Edge | 20–40 ms (estimate) | | |
| Firefox | around 50 ms (estimate) | | |
| Desktop, ASIO, 64 frames | 9.0 ms | | |
| Desktop, WASAPI exclusive, driver at 64 | 14.2 ms | | |
| Desktop, WASAPI shared | about 89 ms | | |

The desktop figures were measured on the Focusrite Scarlett, so expect others on another interface.

- [ ] The three runs agree within about 1 ms
- [ ] Guitar back in: fast playing feels tight on ASIO, and usable in Chrome
- [ ] The README's "20–40 ms" holds, or note the figure it should say: ______

## 3. Tuner

Compare with a tuner you trust. Do it once in the browser and once on the desktop.

- [ ] **Standard:** all six strings show the right note, low E included
- [ ] In tune here (green, within 3 cents) is in tune on the other tuner
- [ ] The needle settles quickly, and stays calm while a note rings out
- [ ] A soft pluck and a hard one give the same reading
- [ ] It never jumps to another octave or string as the note fades
- [ ] A string a whole step flat still points at its own note
- [ ] **Drop D**, then **Chromatic** with fretted notes up the neck
- [ ] **Mute amp** on: silence while the tuner is open; the sound is back when it closes
- [ ] Canvas: the header says **Amp muted** meanwhile, and a click there brings the sound back
- [ ] Canvas: in a window of its own, the needle keeps moving while the main window is minimized

### Metronome (canvas)

- [ ] It is easy to play along: loud enough over high gain, and still in time after some minutes
- [ ] The first beat stands out, and eighths, triplets and sixteenths are quieter than the beats
- [ ] **TAP** finds the tempo of a song within a few BPM
- [ ] It goes on with its panel closed, and the lamp on its button blinks with what is heard

## 4. Amp and cabinet sound

In the amp view, with delay and reverb off. First gain at 5.0 and tone flat, then set to taste.

| Channel | 1×12 | 4×12 | Too much / too little of |
|---|---|---|---|
| Clean | | | |
| Crunch | | | |
| High gain | | | |

- [ ] Clean stays clean with hard strumming
- [ ] Crunch cleans up with the guitar's volume knob
- [ ] High gain is tight on palm mutes, not muddy or fizzy
- [ ] Single notes high up the neck have no odd tones underneath
- [ ] The three channels are about equally loud
- [ ] The gate is quiet between notes and does not cut off a long, fading one
- [ ] Turning any knob, or switching channel or cabinet while a chord rings, makes no click
- [ ] Bass, mid and treble are useful over their whole range
- [ ] With your own IR loaded, it sounds as it does elsewhere
- [ ] Record 30 seconds dry (clean chords, riffs, single notes) into `audio/`, for tuning the
      sound later without playing

## 5. Rig canvas

**Playing**

- [ ] **Default Rig** sounds like the amp view with the same settings
- [ ] Each pedal in front of the amp: overdrive, fuzz, compressor. Sounds right, no click on bypass
- [ ] Each effect after the cabinet: chorus, phaser, tremolo, delay, reverb. The same, in stereo
- [ ] A NAM model dropped on the canvas plays, about as loud as the built-in amp
- [ ] Two amps in parallel (A/B-Y into Mixer) sound full, not thin or hollow
- [ ] Looper: record, play, overdub, undo. The loop closes in time and without a click
- [ ] The Level and Spectrum analyzers follow what you play

**Editing while a chord rings**

- [ ] Add a node on a cable (right click), pull a cable out, plug it back in: a short dip at most
- [ ] Group into a lane (Ctrl+G), close it, bypass it, dissolve it (Ctrl+Shift+G)
- [ ] Undo and redo bring back both the picture and the sound
- [ ] **Tidy Up** and **Fit** leave a rig you can read

**Two displays**

- [ ] Open the inspector and the library in windows of their own, and move them to the other display
- [ ] Turn settings there while you play, and drag a sample or a cabinet from there onto the canvas
- [ ] Close the windows and open them again: they are where they were

**Keeping**

- [ ] Save the rig as a preset, open another, come back: it sounds the same
- [ ] Reload the page or restart the app: the rig is as you left it
- [ ] Play 15 minutes on your largest rig: no dropouts (**Latency** panel)

**Ready to be the normal view?**

- [ ] You could build your usual sound without looking anything up
- [ ] You did not miss anything the amp view has: ____________
- [ ] What you reached for with your hands on the guitar (shortcuts, footswitch): ____________

## 6. Result

- Stops the release: ____________
- Fix soon: ____________
- Canvas as the normal view: yes / not yet, because ____________
