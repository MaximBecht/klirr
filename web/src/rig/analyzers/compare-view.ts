// The picture of the Compare analyzer.

import type { Size } from '../../graph';
import { db1, hertz } from '../../ui/format';
import { el } from '../../ui/knob';
import { CompareAnalysis, type Offset } from './compare';
import { COLOR, FrequencyView, LABEL_FONT, stroke, type XY } from './view';

/** An offset that nobody hears, in ms. */
const IN_TIME_MS = 0.03;

export class CompareView extends FrequencyView<CompareAnalysis> {
  private readonly loudness = el('span');
  private readonly timing = el('span');
  private readonly polarity = el('span', 'rig-alert');

  constructor(size: Size) {
    super('Compare: the frequencies of A and B', size, (rate) => new CompareAnalysis(rate));
    this.timing.title = 'When A gets here, compared with B';
    this.polarity.title = 'A goes down where B goes up: mixed, they cancel each other';
    this.readout.append(this.loudness, this.timing, this.polarity);
  }

  protected paint(c: CanvasRenderingContext2D): void {
    const cmp = this.analysis;
    if (cmp) {
      const a = cmp.silent === 'A' ? null : this.curve((x) => cmp.a.level(this.hz(x)));
      const b = cmp.silent === 'B' ? null : this.curve((x) => cmp.b.level(this.hz(x)));
      if (a && b) this.paintBetween(c, a, b);
      if (b) stroke(c, COLOR.second, b);
      if (a) stroke(c, COLOR.line, a);
    }
    this.paintScales(c);
    this.paintKey(c);
  }

  /** Fills the space between the curves, in the colour of the louder one. */
  private paintBetween(c: CanvasRenderingContext2D, a: readonly XY[], b: readonly XY[]): void {
    a.forEach(([x, ya], i) => {
      const yb = b[i]?.[1] ?? ya;
      c.fillStyle = ya < yb ? COLOR.area : COLOR.secondArea;
      c.fillRect(x, Math.min(ya, yb), 1, Math.abs(ya - yb));
    });
  }

  /** Which curve is which. */
  private paintKey(c: CanvasRenderingContext2D): void {
    c.font = LABEL_FONT;
    c.textAlign = 'left';
    for (const [name, color, x] of [
      ['A', COLOR.line, this.size.w - 48],
      ['B', COLOR.second, this.size.w - 24],
    ] as const) {
      c.fillStyle = color;
      c.fillRect(x, 7, 8, 2);
      c.fillStyle = COLOR.label;
      c.fillText(name, x + 11, 11);
    }
  }

  protected read(): void {
    const cmp = this.analysis;
    const level = cmp?.level ?? null;
    const x = this.pointerX;
    this.timing.textContent = '';
    this.polarity.textContent = '';
    if (!cmp || level === null) {
      const { silent } = cmp ?? { silent: null };
      this.loudness.textContent = silent ? `NO SIGNAL AT ${silent}` : '–';
    } else if (x !== null) {
      const hz = this.hz(x);
      const difference = cmp.a.level(hz) - cmp.b.level(hz);
      this.loudness.textContent = `${hertz(hz)}  ${loudnessText(difference)}`;
    } else {
      this.loudness.textContent = loudnessText(level);
      if (!cmp.offset) return;
      this.timing.textContent = timingText(cmp.offset);
      if (cmp.offset.flipped) this.polarity.textContent = 'FLIPPED';
    }
  }
}

/** What A is, compared with B. */
function loudnessText(db: number): string {
  const by = db1(Math.abs(db));
  return Number(by) === 0 ? 'SAME LEVEL' : `A ${by} dB ${db > 0 ? 'LOUDER' : 'QUIETER'}`;
}

function timingText({ seconds }: Offset): string {
  const ms = Math.abs(seconds) * 1000;
  return ms < IN_TIME_MS ? 'IN TIME' : `${ms.toFixed(2)} ms ${seconds > 0 ? 'LATER' : 'EARLIER'}`;
}
