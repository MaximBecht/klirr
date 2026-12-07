// The picture of the Oscilloscope.

import type { Size } from '../../graph';
import { db1, peakDb } from '../../ui/format';
import { el } from '../../ui/knob';
import { OscilloscopeAnalysis } from './oscilloscope';
import { AnalyzerView, COLOR, LABEL_FONT, paintKey, stroke, type XY } from './view';

/** The picture is divided into this many parts. */
const PARTS = 5;
/** Space above and below the highest wave. */
const MARGIN = 8;

export class OscilloscopeView extends AnalyzerView<OscilloscopeAnalysis> {
  private readonly peak = el('span');
  private readonly span = el('span');

  constructor(size: Size) {
    super('Oscilloscope: the shape of the wave', size, (rate) => new OscilloscopeAnalysis(rate));
    this.span.title = 'How much time the picture shows';
    this.readout.append(this.peak, this.span);
  }

  protected paint(c: CanvasRenderingContext2D): void {
    const { w, h } = this.size;
    const a = this.analysis;
    a?.update();
    const line = (color: string, points: readonly XY[]) => {
      stroke(c, color, points);
    };
    line(COLOR.strong, [
      [0, h / 2],
      [w, h / 2],
    ]);
    c.font = LABEL_FONT;
    c.textAlign = 'center';
    for (let part = 1; part < PARTS; part++) {
      const x = Math.round((part / PARTS) * w) + 0.5;
      line(COLOR.grid, [
        [x, 0],
        [x, h],
      ]);
      if (!a) continue;
      c.fillStyle = COLOR.label;
      c.fillText(`${+((a.span * 1000 * part) / PARTS).toFixed(1)} ms`, x, h - 3);
    }
    if (!a) return;
    const [left, right] = a.trace;
    const wave = (samples: Float32Array): XY[] =>
      Array.from(samples, (v, i): XY => [
        (i / (samples.length - 1)) * w,
        h / 2 - (v / a.top) * (h / 2 - MARGIN),
      ]);
    c.lineJoin = 'round';
    if (right) line(COLOR.second, wave(right));
    if (left) line(COLOR.line, wave(left));
    if (right) paintKey(c, w, ['L', 'R']);
  }

  protected read(): void {
    const a = this.analysis;
    this.peak.textContent = `PEAK ${db1(peakDb(a?.peak ?? 0))}`;
    this.span.textContent = a ? `${a.span * 1000} ms` : '';
  }
}
