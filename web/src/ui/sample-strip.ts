// The amp's own sample player: something to hear before a guitar is plugged in.

import type { Tap } from '../audio/types';
import type { Sample, Samples } from '../samples/library';
import { setLabel } from './icons';
import { playerProgress, playerStatus, playerText, type PlayerStatus } from '../samples/status';

/** The sample player in the engine's default rig, and what it has for its `sample` setting. */
const NODE = 'player';
const SETTING = '';

export interface SampleStripElements {
  play: HTMLButtonElement;
  menu: HTMLSelectElement;
  bar: HTMLElement;
  time: HTMLElement;
}

export class SampleStrip {
  private status: PlayerStatus | null = null;
  private busy = false;

  constructor(
    private readonly e: SampleStripElements,
    private readonly samples: Samples,
    private readonly say: (message: string, isError?: boolean) => void,
  ) {
    this.offer();
    samples.onChange(() => {
      this.offer();
    });
    e.play.addEventListener('click', () => {
      if (this.playing) samples.stop(NODE);
      else this.play();
    });
    e.menu.addEventListener('change', () => {
      this.changed(this.playing);
    });
    this.render();
  }

  get playing(): boolean {
    return this.status?.playing === true;
  }

  /** Chooses a sample, and plays it if audio runs. */
  choose(sample: Sample, running: boolean): void {
    this.e.menu.value = sample.key;
    this.changed(running);
  }

  hear(taps: readonly Tap[]): void {
    const tap = taps.find((t) => t.node === NODE);
    const status = playerStatus(tap?.channels[0]);
    if (!status) return;
    this.status = status;
    this.render();
  }

  /** The audio starts or stops. */
  setState(state: 'stopped' | 'starting' | 'running'): void {
    this.busy = state === 'starting';
    if (state !== 'running') this.status = null;
    this.render();
  }

  private changed(play: boolean): void {
    if (play) this.play();
    else this.status = null; // of the one before
    this.render();
  }

  private play(): void {
    this.samples
      .play({ node: NODE, key: this.e.menu.value, setting: SETTING })
      .catch((err: unknown) => {
        this.say(
          `Could not play the sample: ${err instanceof Error ? err.message : String(err)}`,
          true,
        );
      });
  }

  private offer(): void {
    const { menu } = this.e;
    const chosen = menu.value;
    menu.replaceChildren(...this.samples.list().map((s) => new Option(s.name, s.key)));
    if (chosen) menu.value = chosen;
  }

  private render(): void {
    const { play, bar, time } = this.e;
    play.disabled = this.busy;
    if (this.playing) setLabel(play, 'stop', 'STOP SAMPLE');
    else setLabel(play, 'play', 'PLAY SAMPLE');
    play.classList.toggle('btn--start', !this.playing);
    play.classList.toggle('btn--stop', this.playing);
    bar.style.width = `${playerProgress(this.status) * 100}%`;
    time.textContent = playerText(this.status);
  }
}
