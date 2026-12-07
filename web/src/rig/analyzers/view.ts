// The pictures of the analyzer nodes.

import type { Size } from '../../graph';
import { midiOf, note } from '../../tuner';
import { db1, hertz, level, peakDb } from '../../ui/format';
import { el } from '../../ui/knob';
import { HISTORY_S, LevelAnalysis, STEPS } from './level';
import { FLOOR_DB, levelBetween, SpectrumAnalysis } from './spectrum';

/** How often the figures below a picture change, in ms: more often could not be read. */
const READOUT_MS = 150;
export const LABEL_FONT = '8px "Share Tech Mono", monospace';

export const COLOR = {
  grid: '#ffffff14',
  strong: '#ffffff38',
  label: '#8a8a98',
  area: '#e8820a55',
  line: '#ff9d20',
  held: '#8b8b9a',
  pointer: '#f0f0fa',
  alert: '#ff6060',
  track: '#ffffff0d',
  dots: '#ff9d2099',
  second: '#5aabff',
  secondArea: '#5aabff55',
} as const;

export type XY = readonly [x: number, y: number];

/** What works out what a picture shows. */
export interface Analysis {
  /** Takes samples in, channel by channel. */
  hear: (channels: readonly Float32Array[]) => void;
}

export abstract class AnalyzerView<A extends Analysis = Analysis> {
  readonly picture = el('canvas', 'rig-picture');
  /** The figures below the picture. */
  readonly readout = el('span', 'rig-readout');
  private readonly ctx = this.picture.getContext('2d');
  private readoutAt = -Infinity;
  /** Null as long as there is no signal. */
  protected analysis: A | null = null;
  private sampleRate = 0;

  constructor(
    label: string,
    protected readonly size: Size,
    private readonly analyse: (sampleRate: number) => A,
  ) {
    // Sharp also when the rig is zoomed in.
    const scale = 2 * Math.max(1, window.devicePixelRatio);
    const { picture } = this;
    picture.width = size.w * scale;
    picture.height = size.h * scale;
    picture.style.width = `${size.w}px`;
    picture.style.height = `${size.h}px`;
    picture.setAttribute('role', 'img');
    picture.setAttribute('aria-label', label);
    this.ctx?.scale(scale, scale);
  }

  /** Takes samples in, channel by channel. */
  hear(channels: readonly Float32Array[], sampleRate: number): void {
    if (!this.analysis || sampleRate !== this.sampleRate) {
      this.analysis = this.analyse(sampleRate);
      this.sampleRate = sampleRate;
    }
    this.analysis.hear(channels);
  }

  /** Forgets everything: there is no signal any more. */
  clear(): void {
    this.analysis = null;
  }

  protected abstract paint(c: CanvasRenderingContext2D): void;
  /** Fills in the figures. */
  protected abstract read(): void;

  draw(): void {
    const c = this.ctx;
    if (!c || !this.picture.isConnected) return; // in a closed lane
    c.clearRect(0, 0, this.size.w, this.size.h);
    this.paint(c);
    const now = performance.now();
    if (now - this.readoutAt < READOUT_MS) return;
    this.readoutAt = now;
    this.read();
  }

  /** Draws, with the figures in any case. */
  redraw(): void {
    this.readoutAt = -Infinity;
    this.draw();
  }
}

/** Where a picture's scale goes from and to, in dB. */
export interface Range {
  top: number;
  bottom: number;
}

export function yOf(db: number, { top, bottom }: Range, h: number): number {
  return ((top - Math.min(top, Math.max(bottom, db))) / (top - bottom)) * h;
}

/** The lines across, every 20 dB, and what they stand for. */
export function drawScale(c: CanvasRenderingContext2D, w: number, h: number, range: Range): void {
  c.font = LABEL_FONT;
  c.textAlign = 'left';
  for (let db = 0; db > range.bottom; db -= 20) {
    const y = Math.round(yOf(db, range, h)) + 0.5;
    const isStrong = db === 0 && range.top > 0;
    stroke(c, isStrong ? COLOR.strong : COLOR.grid, [
      [0, y],
      [w, y],
    ]);
    c.fillStyle = COLOR.label;
    c.fillText(level(db).replace(' dB', ''), 3, y + 8);
  }
}

export function stroke(c: CanvasRenderingContext2D, color: string, points: readonly XY[]): void {
  c.strokeStyle = color;
  c.lineWidth = 1;
  c.beginPath();
  for (const [x, y] of points) c.lineTo(x, y);
  c.stroke();
}

/** Which of two lines is which, in the top right corner of a picture `w` wide. */
export function paintKey(
  c: CanvasRenderingContext2D,
  w: number,
  [first, second]: readonly [string, string],
): void {
  c.font = LABEL_FONT;
  c.textAlign = 'left';
  for (const [name, color, x] of [
    [first, COLOR.line, w - 48],
    [second, COLOR.second, w - 24],
  ] as const) {
    c.fillStyle = color;
    c.fillRect(x, 7, 8, 2);
    c.fillStyle = COLOR.label;
    c.fillText(name, x + 11, 11);
  }
}

/** Fills the area below a line. */
function fillBelow(c: CanvasRenderingContext2D, color: string, points: readonly XY[], h: number) {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return;
  c.fillStyle = color;
  c.beginPath();
  for (const [x, y] of [[first[0], h] as const, ...points, [last[0], h] as const]) c.lineTo(x, y);
  c.fill();
}

// ── Level ──────────────────────────────────────────────────

const LEVEL_RANGE: Range = { top: 12, bottom: -60 };
const BAR_W = 7;
const BAR_GAP = 3;

export class LevelView extends AnalyzerView<LevelAnalysis> {
  constructor(size: Size) {
    super(`Level over the last ${HISTORY_S} seconds`, size, (rate) => new LevelAnalysis(rate));
  }

  protected paint(c: CanvasRenderingContext2D): void {
    const { w, h } = this.size;
    const bars = this.analysis?.bars ?? [0];
    const graphW = w - bars.length * (BAR_W + BAR_GAP);
    const y = (linear: number) => yOf(peakDb(linear), LEVEL_RANGE, h);
    const history = this.analysis?.history ?? [];
    const x = (i: number) => ((STEPS - history.length + i + 1) / STEPS) * graphW;
    const line = (of: 'peak' | 'average') => history.map((s, i): XY => [x(i), y(s[of])]);
    fillBelow(c, COLOR.area, line('peak'), h);
    stroke(c, COLOR.line, line('average'));
    drawScale(c, graphW, h, LEVEL_RANGE);
    bars.forEach((linear, i) => {
      const left = graphW + BAR_GAP + i * (BAR_W + BAR_GAP);
      c.fillStyle = COLOR.track;
      c.fillRect(left, 0, BAR_W, h);
      c.fillStyle = COLOR.line;
      c.fillRect(left, y(linear), BAR_W, h - y(linear));
    });
  }

  protected read(): void {
    const peak = db1(peakDb(this.analysis?.peak ?? 0));
    const average = db1(peakDb(this.analysis?.average ?? 0));
    this.readout.textContent = `PEAK ${peak}  AVG ${average}`;
  }
}

// ── By frequency ───────────────────────────────────────────

export const SPECTRUM_RANGE: Range = { top: 0, bottom: -100 };
const MIN_HZ = 30;
const MAX_HZ = 18_000;
const MARKS: readonly (readonly [hz: number, label: string])[] = [
  [100, '100'],
  [1000, '1k'],
  [10_000, '10k'],
];

/** A picture with the frequencies from left to right. */
export abstract class FrequencyView<A extends Analysis> extends AnalyzerView<A> {
  /** Where the pointer is on the picture; null when it is elsewhere. */
  protected pointerX: number | null = null;

  constructor(label: string, size: Size, analyse: (sampleRate: number) => A) {
    super(label, size, analyse);
    this.picture.addEventListener('pointermove', (e) => {
      // The rig may be zoomed.
      const r = this.picture.getBoundingClientRect();
      this.pointerX = ((e.clientX - r.left) / r.width) * this.size.w;
      this.redraw();
    });
    this.picture.addEventListener('pointerleave', () => {
      this.pointerX = null;
      this.redraw();
    });
  }

  protected x(hz: number): number {
    return (Math.log(hz / MIN_HZ) / Math.log(MAX_HZ / MIN_HZ)) * this.size.w;
  }

  protected hz(x: number): number {
    return MIN_HZ * (MAX_HZ / MIN_HZ) ** (x / this.size.w);
  }

  /** A curve, from the level in dB at each place. */
  protected curve(level: (x: number) => number): XY[] {
    const { w, h } = this.size;
    return Array.from({ length: w + 1 }, (_, x): XY => [x, yOf(level(x), SPECTRUM_RANGE, h)]);
  }

  /** A line from top to bottom. */
  protected upright(c: CanvasRenderingContext2D, color: string, x: number): void {
    stroke(c, color, [
      [x, 0],
      [x, this.size.h],
    ]);
  }

  /** The scales, and the pointer's line. */
  protected paintScales(c: CanvasRenderingContext2D): void {
    const { w, h } = this.size;
    drawScale(c, w, h, SPECTRUM_RANGE);
    c.textAlign = 'center';
    for (const [hz, label] of MARKS) {
      const x = Math.round(this.x(hz)) + 0.5;
      this.upright(c, COLOR.grid, x);
      c.fillStyle = COLOR.label;
      c.fillText(label, x, h - 3);
    }
    if (this.pointerX !== null) this.upright(c, COLOR.pointer, this.pointerX);
  }
}

// ── Spectrum ───────────────────────────────────────────────

/** Nothing quieter counts as the strongest frequency, in dB. */
const QUIET_DB = -80;
/** Multiples of the mains frequency that are marked when there is hum. */
const HUM_LINES = 6;

export class SpectrumView extends FrequencyView<SpectrumAnalysis> {
  private readonly figures = el('span');
  private readonly humNote = el('span', 'rig-alert');

  constructor(size: Size) {
    super('Spectrum: how strong each frequency is', size, (rate) => new SpectrumAnalysis(rate));
    this.humNote.title = 'Electrical hum from the mains, picked up by the guitar or its cable';
    this.readout.append(this.figures, this.humNote);
  }

  /** The level of a curve around the place `x` of the picture, in dB. */
  private levelAt(a: SpectrumAnalysis, curve: Float32Array, x: number): number {
    return levelBetween(curve, a.binHz, this.hz(x - 0.5), this.hz(x + 0.5));
  }

  protected paint(c: CanvasRenderingContext2D): void {
    const a = this.analysis;
    if (a) {
      a.update();
      stroke(
        c,
        COLOR.held,
        this.curve((x) => this.levelAt(a, a.held, x)),
      );
      const now = this.curve((x) => this.levelAt(a, a.curve, x));
      fillBelow(c, COLOR.area, now, this.size.h);
      stroke(c, COLOR.line, now);
      if (a.hum !== null) {
        c.setLineDash([2, 3]);
        for (let k = 1; k <= HUM_LINES; k++) this.upright(c, COLOR.alert, this.x(k * a.hum));
        c.setLineDash([]);
      }
    }
    this.paintScales(c);
  }

  protected read(): void {
    const a = this.analysis;
    const x = this.pointerX;
    const at =
      x === null
        ? (a?.strongest(MIN_HZ, QUIET_DB) ?? null)
        : { hz: this.hz(x), db: a ? this.levelAt(a, a.curve, x) : FLOOR_DB };
    if (at) {
      const { name, octave } = note(midiOf(at.hz));
      this.figures.textContent = `${hertz(at.hz)}  ${name}${octave}  ${level(at.db)}`;
    } else {
      this.figures.textContent = '–';
    }
    this.humNote.textContent = a?.hum ? `${a.hum} Hz HUM` : '';
  }
}
