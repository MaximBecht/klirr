// The metronome with its controls, in a panel beside the rig's canvas. The engine makes the clicks
// and says with the meters where in the bar it is; here that lights a lamp for each beat.
//
// It goes on while the panel is closed: its button in the toolbar has a lamp, too.

import {
  BEATS_MAX,
  BPM_MAX,
  BPM_MIN,
  CLICKS,
  DEFAULT_PREFS,
  loadMetronomePrefs,
  saveMetronomePrefs,
  TapTempo,
  toBpm,
  toRhythm,
  type Rhythm,
} from '../metronome';
import { setIcon, setLabel } from './icons';
import { el, Knob } from './knob';

export interface MetronomeOptions {
  storage: Storage | undefined;
  /** Starts the engine's metronome, changes what it plays, or stops it. */
  apply: (on: boolean, rhythm: Rhythm) => void;
  /** Starts the audio if it is off; whether it runs then. */
  start: () => Promise<boolean>;
}

/** How far a step goes with Shift. */
const FAST = 10;

export class Metronome {
  /** All of it, to put where it is wanted. */
  readonly element = el('div', 'metronome');
  /** Blinks in time while it runs: for the button that shows the panel. */
  readonly lamp = el('span', 'metronome-lamp');
  private readonly lamps = el('div', 'metronome-lamps');
  private readonly tempo = el('input', 'metronome-tempo');
  private readonly run = el('button', 'btn btn--start metronome-run');
  private readonly down: HTMLButtonElement;
  private readonly up: HTMLButtonElement;
  private readonly taps = new TapTempo();
  private readonly prefs;
  private isOn = false;
  /** It waits for the audio. */
  private isStarting = false;

  constructor(private readonly options: MetronomeOptions) {
    const prefs = loadMetronomePrefs(options.storage);
    this.prefs = prefs;
    this.lamp.hidden = true;
    this.lamps.setAttribute('aria-hidden', 'true');

    const { tempo } = this;
    tempo.type = 'number';
    tempo.min = String(BPM_MIN);
    tempo.max = String(BPM_MAX);
    tempo.setAttribute('aria-label', 'Tempo in beats per minute');
    tempo.addEventListener('change', () => {
      this.setTempo(tempo.value === '' ? prefs.bpm : Number(tempo.value));
    });
    tempo.addEventListener('focus', () => {
      tempo.select();
    });
    this.down = this.step('remove', 'Slower', -1);
    this.up = this.step('add', 'Faster', 1);
    const row = el('div', 'metronome-row');
    row.append(this.down, tempo, this.up);
    const unit = el('span', 'section-label');
    unit.textContent = 'BPM';
    const display = el('div', 'metronome-display');
    display.append(this.lamps, row, unit);

    this.run.type = 'button';
    this.run.addEventListener('click', () => void this.toggle());
    const tap = el('button', 'btn btn--ghost metronome-tap');
    tap.type = 'button';
    tap.textContent = 'TAP';
    tap.title = 'Click here in time to set the tempo';
    // As the button goes down, which is in time; the click comes when it is let go.
    tap.addEventListener('pointerdown', (e) => {
      if (e.button === 0) this.tap();
    });
    tap.addEventListener('keydown', (e) => {
      if ((e.key !== ' ' && e.key !== 'Enter') || e.repeat) return;
      e.preventDefault();
      this.tap();
    });
    // What assistive technology does is a click alone.
    tap.addEventListener('click', (e) => {
      if (e.detail === 0) this.tap();
    });
    const buttons = el('div', 'metronome-buttons');
    buttons.append(this.run, tap);

    const beats = this.choice(
      'BEATS',
      'Beats in a bar',
      Array.from({ length: BEATS_MAX }, (_, i) => String(i + 1)),
      prefs.beats,
      (n) => {
        prefs.beats = n;
      },
    );
    beats.title = 'How many beats a bar has. The first one is accented.';
    const clicks = this.choice('CLICKS', 'Clicks to a beat', CLICKS, prefs.clicks, (n) => {
      prefs.clicks = n;
    });
    clicks.title = 'What is clicked in a beat. The clicks between the beats are quieter.';
    const volume = new Knob({
      spec: { min: 0, max: 1, default: DEFAULT_PREFS.volume, stepped: false },
      label: 'VOLUME',
      format: (v) => `${Math.round(v * 100)} %`,
      scrollNeedsFocus: true,
      onInput: (v) => {
        prefs.volume = v;
        this.changed();
      },
    });
    volume.setValue(prefs.volume);
    const controls = el('div', 'metronome-controls');
    controls.append(beats, clicks, volume.element);

    this.element.append(display, buttons, controls);
    this.render();
  }

  /** Where in the bar the engine is, in beats from 1 on; 0 while it is off. */
  hear(beat: number): void {
    const at = this.isOn ? beat : 0;
    const light = at >= 1 ? 1 - (at % 1) : 0;
    const now = at >= 1 ? Math.floor(at - 1) % this.prefs.beats : -1;
    for (const [i, lamp] of [...this.lamps.children].entries())
      (lamp as HTMLElement).style.setProperty('--light', i === now ? light.toFixed(2) : '0');
    this.lamp.style.setProperty('--light', light.toFixed(2));
    this.lamp.classList.toggle('is-first', now === 0 && this.prefs.beats > 1);
  }

  /** The audio is off: it does not begin by itself when that comes back. */
  stop(): void {
    if (this.isOn) this.set(false);
  }

  private async toggle(): Promise<void> {
    if (this.isStarting) return;
    if (this.isOn) {
      this.set(false);
      return;
    }
    this.isStarting = true;
    this.render();
    try {
      if (await this.options.start()) this.isOn = true;
    } finally {
      this.isStarting = false;
      this.set(this.isOn);
    }
  }

  private set(on: boolean): void {
    this.isOn = on;
    this.options.apply(on, toRhythm(this.prefs));
    this.hear(0);
    this.render();
  }

  private tap(): void {
    const bpm = this.taps.tap(performance.now());
    if (bpm !== null) this.setTempo(bpm);
  }

  private setTempo(bpm: number): void {
    this.prefs.bpm = toBpm(bpm);
    this.changed();
  }

  /** A setting is another one: kept, shown, and heard at once. */
  private changed(): void {
    saveMetronomePrefs(this.options.storage, this.prefs);
    if (this.isOn) this.options.apply(true, toRhythm(this.prefs));
    this.render();
  }

  private render(): void {
    const { bpm, beats } = this.prefs;
    this.tempo.value = String(bpm);
    this.down.disabled = bpm <= BPM_MIN;
    this.up.disabled = bpm >= BPM_MAX;
    if (this.lamps.childElementCount !== beats)
      this.lamps.replaceChildren(...Array.from({ length: beats }, () => el('i')));
    this.run.disabled = this.isStarting;
    if (this.isStarting) this.run.textContent = 'WARMING UP…';
    else setLabel(this.run, this.isOn ? 'stop' : 'play', this.isOn ? 'STOP' : 'START');
    this.run.classList.toggle('btn--start', !this.isOn);
    this.run.classList.toggle('btn--stop', this.isOn);
    this.lamp.hidden = !this.isOn;
  }

  private step(name: 'add' | 'remove', label: string, by: number): HTMLButtonElement {
    const b = el('button', 'btn btn--ghost btn--icon');
    b.type = 'button';
    setIcon(b, name, label);
    b.title = `${label} (with Shift: by ${FAST})`;
    b.addEventListener('click', (e) => {
      this.setTempo(this.prefs.bpm + by * (e.shiftKey ? FAST : 1));
    });
    return b;
  }

  /** A menu of things that are counted from 1 on; `what` is its name in full. */
  private choice(
    name: string,
    what: string,
    options: readonly string[],
    value: number,
    choose: (n: number) => void,
  ): HTMLLabelElement {
    const label = el('label', 'metronome-control');
    const text = el('span', 'section-label');
    text.textContent = name;
    const select = el('select', 'device-select');
    select.setAttribute('aria-label', what);
    options.forEach((o, i) => {
      const option = el('option');
      option.value = String(i + 1);
      option.textContent = o;
      select.append(option);
    });
    select.value = String(value);
    select.addEventListener('change', () => {
      choose(Number(select.value));
      this.changed();
    });
    label.append(text, select);
    return label;
  }
}
