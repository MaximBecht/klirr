// The picture of the Stereo analyzer.

import type { Size } from '../../graph';
import { db, db1 } from '../../ui/format';
import { el } from '../../ui/knob';
import { StereoAnalysis, type StereoReading } from './stereo';
import { AnalyzerView, COLOR, LABEL_FONT, stroke, type XY } from './view';

/** Width of the two meters, and their height. */
const METER_W = 112;
const METER_H = 8;
/** What the balance meter goes to on either side, in dB. */
const BALANCE_DB = 12;
/** A difference between the sides that nobody hears, in dB. */
const CENTERED_DB = 0.5;
/** From here on, one side is as good as silent, or the sound in mono is, in dB. */
const ONLY_DB = 30;
const SILENT_DB = -40;
/** From here on, what is lost in mono is a problem, in dB. */
const LOST_DB = -6;

export class StereoView extends AnalyzerView<StereoAnalysis> {
  private readonly balance = el('span');
  private readonly mono = el('span');

  constructor(size: Size) {
    super('Stereo: the left side against the right', size, (rate) => new StereoAnalysis(rate));
    this.mono.title = 'How much quieter it gets when both sides are played as one';
    this.readout.append(this.balance, this.mono);
  }

  protected paint(c: CanvasRenderingContext2D): void {
    const { w, h } = this.size;
    this.paintSides(c, h / 2, h / 2 - 4);
    const reading = this.analysis?.reading ?? null;
    const x = w - METER_W - 8;
    const balance = reading && Math.max(-1, Math.min(1, reading.balance / BALANCE_DB));
    this.paintMeter(c, [x, 40], ['LEFT', 'RIGHT'], balance, COLOR.line);
    const color = reading && reading.mono < LOST_DB ? COLOR.alert : COLOR.line;
    this.paintMeter(c, [x, 96], ['CANCELS OUT', 'SAME'], reading && reading.likeness, color);
  }

  /** The diamond: up is what both sides have in common, sideways what they have not. */
  private paintSides(c: CanvasRenderingContext2D, middle: number, radius: number): void {
    const at = (l: number, r: number): XY => [
      middle + (radius * (r - l)) / 2,
      middle - (radius * (r + l)) / 2,
    ];
    stroke(c, COLOR.strong, [at(1, 1), at(-1, 1), at(-1, -1), at(1, -1), at(1, 1)]);
    stroke(c, COLOR.grid, [at(1, 0), at(-1, 0)]);
    stroke(c, COLOR.grid, [at(0, 1), at(0, -1)]);
    c.font = LABEL_FONT;
    c.fillStyle = COLOR.label;
    c.textAlign = 'center';
    const [left, right] = [at(1.2, 0), at(0, 1.2)];
    c.fillText('L', left[0], left[1]);
    c.fillText('R', right[0], right[1]);
    const a = this.analysis;
    if (!a) return;
    const [l, r] = a.trace;
    c.fillStyle = COLOR.dots;
    for (let i = 0; i < l.length; i++) {
      const [x, y] = at((l[i] ?? 0) / a.peak, (r[i] ?? 0) / a.peak);
      c.fillRect(x - 0.5, y - 0.5, 1, 1);
    }
  }

  /** A bar from -1 to 1 with a name at either end, and where it is at; nowhere if null. */
  private paintMeter(
    c: CanvasRenderingContext2D,
    [x, y]: XY,
    [low, high]: readonly [string, string],
    value: number | null,
    color: string,
  ): void {
    c.font = LABEL_FONT;
    c.fillStyle = COLOR.label;
    c.textAlign = 'left';
    c.fillText(low, x, y - 5);
    c.textAlign = 'right';
    c.fillText(high, x + METER_W, y - 5);
    c.fillStyle = COLOR.track;
    c.fillRect(x, y, METER_W, METER_H);
    c.fillStyle = COLOR.strong;
    c.fillRect(x + METER_W / 2 - 0.5, y - 2, 1, METER_H + 4);
    if (value === null) return;
    c.fillStyle = color;
    c.fillRect(x + ((value + 1) / 2) * (METER_W - 4), y, 4, METER_H);
  }

  protected read(): void {
    const reading = this.analysis?.reading ?? null;
    const isMono = this.analysis?.mono === true;
    this.balance.textContent = reading ? (isMono ? 'MONO' : balanceText(reading)) : '–';
    this.mono.textContent =
      reading && !isMono
        ? reading.mono < SILENT_DB
          ? 'SILENT IN MONO'
          : `${db(reading.mono)} IN MONO`
        : '';
    this.mono.classList.toggle('rig-alert', reading !== null && reading.mono < LOST_DB);
  }
}

function balanceText({ balance }: StereoReading): string {
  const side = balance < 0 ? 'LEFT' : 'RIGHT';
  const by = Math.abs(balance);
  if (by > ONLY_DB) return `${side} ONLY`;
  return by < CENTERED_DB ? 'CENTERED' : `${side} ${db1(by)} dB LOUDER`;
}
