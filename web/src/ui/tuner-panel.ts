// The tuner with its controls: in a panel beside the rig's canvas, or over the amp. The engine
// detects the pitch while it is in view and sends it with the meters; here it is steadied and shown.
//
// It can be in a window of its own (`rig/popout.ts`), so it draws with the frames of the window it
// is in: the main one has none while it is minimized.

import {
  findTuning,
  loadTunerPrefs,
  PitchSmoother,
  REFERENCE_MAX,
  REFERENCE_MIN,
  saveTunerPrefs,
  target,
  TUNINGS,
} from '../tuner';
import { TunerView } from './tuner-view';

export interface TunerOptions {
  storage: Storage | undefined;
  /** Switches the engine's tuner, and with it whether the amp is silent. */
  apply: (on: boolean, mute: boolean) => void;
  isRunning: () => boolean;
  /** Called when the tuner silences the amp, and when it lets it play again. */
  onMute: (isMuted: boolean) => void;
}

export class Tuner {
  /** All of it, to put where it is wanted. */
  readonly element: HTMLElement;
  private readonly off: HTMLElement;
  private readonly offWhy: HTMLElement;
  private readonly tuning: HTMLSelectElement;
  private readonly reference: HTMLElement;
  private readonly down: HTMLButtonElement;
  private readonly up: HTMLButtonElement;
  private readonly mute: HTMLButtonElement;
  private readonly view: TunerView;
  private readonly smoother = new PitchSmoother();
  private readonly prefs;
  /** The window it is in view in; null if it is not. */
  private shownIn: Window | null = null;
  /**
   * Whether it silences the amp now. It does that only from when the user opens it: a tuner that is
   * still there from the last visit must not leave them wondering why nothing is heard.
   */
  private isMuting = false;

  constructor(private readonly options: TunerOptions) {
    this.prefs = loadTunerPrefs(options.storage);
    this.element = $('tuner');
    this.off = $('tuner-off');
    this.offWhy = $('tuner-off-why');
    this.tuning = $('tuner-tuning') as HTMLSelectElement;
    this.reference = $('tuner-ref');
    this.down = $('tuner-ref-down') as HTMLButtonElement;
    this.up = $('tuner-ref-up') as HTMLButtonElement;
    this.mute = $('tuner-mute') as HTMLButtonElement;
    this.view = new TunerView({
      display: $('tuner-display'),
      gauge: document.getElementById('tuner-gauge') as unknown as SVGSVGElement,
      noteName: $('tuner-note-name'),
      octave: $('tuner-octave'),
      flat: $('tuner-flat'),
      sharp: $('tuner-sharp'),
      cents: $('tuner-cents'),
      hz: $('tuner-hz'),
      target: $('tuner-target'),
      strings: $('tuner-strings'),
    });

    const { tuning, prefs } = this;
    for (const t of TUNINGS) tuning.append(new Option(t.name, t.id));
    tuning.value = prefs.tuning;
    this.view.setTuning(findTuning(prefs.tuning));
    tuning.addEventListener('change', () => {
      prefs.tuning = tuning.value;
      this.keep();
      this.view.setTuning(findTuning(prefs.tuning));
    });
    for (const [button, step] of [
      [this.down, -1],
      [this.up, 1],
    ] as const) {
      button.addEventListener('click', () => {
        prefs.reference = Math.min(REFERENCE_MAX, Math.max(REFERENCE_MIN, prefs.reference + step));
        this.keep();
      });
    }
    this.mute.addEventListener('click', () => {
      prefs.mute = !this.isMuting;
      this.keep();
      this.setMuting(prefs.mute);
    });
    this.render();
  }

  /** The user has opened it: the amp is silent from now on, unless they do not want that. */
  opened(): void {
    this.setMuting(this.prefs.mute);
  }

  /** Lets the amp play again, this time. */
  unmute(): void {
    this.setMuting(false);
  }

  /** Says in which window it is in view now; null if it is not any more. */
  setView(view: Window | null): void {
    const was = this.shownIn;
    if (view === was) return;
    this.shownIn = view;
    if (!view || !was) {
      this.smoother.reset();
      this.view.clearTuned();
      if (!view) this.isMuting = false;
      this.apply();
    }
    if (view) this.drawIn(view);
  }

  /** What the engine has heard; 0 for nothing. */
  hear(hz: number): void {
    if (this.shownIn) this.smoother.push(hz, performance.now());
  }

  /** Shows why it hears nothing; null if it does. */
  setOff(why: string | null): void {
    this.off.hidden = why === null;
    if (why !== null) this.offWhy.textContent = why;
    if (!this.options.isRunning()) this.smoother.reset();
  }

  private setMuting(isMuting: boolean): void {
    this.isMuting = isMuting && this.shownIn !== null;
    this.apply();
  }

  private apply(): void {
    this.options.apply(this.shownIn !== null, this.isMuting);
    this.options.onMute(this.isMuting);
    this.render();
  }

  private keep(): void {
    saveTunerPrefs(this.options.storage, this.prefs);
    this.render();
  }

  private render(): void {
    const { reference } = this.prefs;
    this.reference.textContent = `A4 = ${String(reference)} Hz`;
    this.down.disabled = reference <= REFERENCE_MIN;
    this.up.disabled = reference >= REFERENCE_MAX;
    this.mute.textContent = this.isMuting ? 'ON' : 'OFF';
    this.mute.setAttribute('aria-pressed', String(this.isMuting));
  }

  /** Draws every frame of a window, for as long as it is in view there. */
  private drawIn(view: Window): void {
    const frame = () => {
      if (this.shownIn !== view) return;
      this.draw();
      view.requestAnimationFrame(frame);
    };
    frame();
  }

  private draw(): void {
    const { tuning, reference } = this.prefs;
    // Not the time of the frame: each window counts from when it was opened.
    const now = performance.now();
    const r = this.options.isRunning() ? this.smoother.reading(now) : null;
    const t = r ? target(r.hz, findTuning(tuning), reference) : null;
    this.view.show(t, r?.hz ?? 0, r?.live ?? false, reference, now);
  }
}

function $(id: string): HTMLElement {
  const e = document.getElementById(id);
  if (!e) throw new Error(`#${id} missing`);
  return e;
}
