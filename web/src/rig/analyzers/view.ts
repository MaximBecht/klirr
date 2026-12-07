// The pictures of the analyzer nodes.

import type { Size } from '../../graph';
import { midiOf, note } from '../../tuner';
import { db1, hertz, level, peakDb } from '../../ui/format';
import { el } from '../../ui/knob';
import { HISTORY_S, LevelAnalysis, STEPS } from './level';
import { FLOOR_DB, levelBetween, SpectrumAnalysis } from './spectrum';

/** How often the figures below a picture change, in ms: more often could not be read. */
const READOUT_MS = 150;
const LABEL_FONT = '8px "Share Tech Mono", monospace';

const COLOR = {
  grid: '#ffffff14',
  strong: '#ffffff38',
  label: '#8a8a98',
  area: '#e8820a55',
  line: '#ff9d20',
  held: '#8b8b9a',
  pointer: '#f0f0fa',
  hum: '#ff6060',
  track: '#ffffff0d',
} as const;

type XY = readonly [x: number, y: number];

export abstract class AnalyzerView {
  readonly picture = el('canvas', 'rig-picture');
  /** The figures below the picture. */
  readonly readout = el('span', 'rig-readout');
  private readonly ctx = this.picture.getContext('2d');
  private readoutAt = -Infinity;

  constructor(
    label: string,
    protected readonly size: Size,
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
  abstract hear(channels: readonly Float32Array[], sampleRate: number): void;
  /** Forgets everything: there is no signal any more. */
  abstract clear(): void;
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
interface Range {
  top: number;
  bottom: number;
}

function yOf(db: number, { top, bottom }: Range, h: number): number {
  return ((top - Math.min(top, Math.max(bottom, db))) / (top - bottom)) * h;
}

/** The lines across, every 20 dB, and what they stand for. */
function drawScale(c: CanvasRenderingContext2D, w: number, h: number, range: Range): void {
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

function stroke(c: CanvasRenderingContext2D, color: string, points: readonly XY[]): void {
  c.strokeStyle = color;
  c.lineWidth = 1;
  c.beginPath();
  for (const [x, y] of points) c.lineTo(x, y);
  c.stroke();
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

export class LevelView extends AnalyzerView {
  private analysis: LevelAnalysis | null = null;
  private sampleRate = 0;

  constructor(size: Size) {
    super(`Level over the last ${HISTORY_S} seconds`, size);
  }

  hear(channels: readonly Float32Array[], sampleRate: number): void {
    if (!this.analysis || sampleRate !== this.sampleRate) {
      this.analysis = new LevelAnalysis(sampleRate);
      this.sampleRate = sampleRate;
    }
    this.analysis.hear(channels);
  }

  clear(): void {
    this.analysis = null;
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

// ── Spectrum ───────────────────────────────────────────────

const SPECTRUM_RANGE: Range = { top: 0, bottom: -100 };
const MIN_HZ = 30;
const MAX_HZ = 18_000;
const MARKS: readonly (readonly [hz: number, label: string])[] = [
  [100, '100'],
  [1000, '1k'],
  [10_000, '10k'],
];
/** Nothing quieter counts as the strongest frequency, in dB. */
const QUIET_DB = -80;
/** Multiples of the mains frequency that are marked when there is hum. */
const HUM_LINES = 6;

export class SpectrumView extends AnalyzerView {
  private analysis: SpectrumAnalysis | null = null;
  private sampleRate = 0;
  /** Where the pointer is on the picture; null when it is elsewhere. */
  private pointerX: number | null = null;
  private readonly figures = el('span');
  private readonly humNote = el('span', 'rig-hum');

  constructor(size: Size) {
    super('Spectrum: how strong each frequency is', size);
    this.humNote.title = 'Electrical hum from the mains, picked up by the guitar or its cable';
    this.readout.append(this.figures, this.humNote);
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

  hear(channels: readonly Float32Array[], sampleRate: number): void {
    if (!this.analysis || sampleRate !== this.sampleRate) {
      this.analysis = new SpectrumAnalysis(sampleRate);
      this.sampleRate = sampleRate;
    }
    this.analysis.hear(channels);
  }

  clear(): void {
    this.analysis = null;
  }

  private x(hz: number): number {
    return (Math.log(hz / MIN_HZ) / Math.log(MAX_HZ / MIN_HZ)) * this.size.w;
  }

  private hz(x: number): number {
    return MIN_HZ * (MAX_HZ / MIN_HZ) ** (x / this.size.w);
  }

  /** The level of a curve around the place `x` of the picture, in dB. */
  private levelAt(a: SpectrumAnalysis, curve: Float32Array, x: number): number {
    return levelBetween(curve, a.binHz, this.hz(x - 0.5), this.hz(x + 0.5));
  }

  protected paint(c: CanvasRenderingContext2D): void {
    const { w, h } = this.size;
    const upright = (color: string, x: number) => {
      stroke(c, color, [
        [x, 0],
        [x, h],
      ]);
    };
    const a = this.analysis;
    if (a) {
      a.update();
      const line = (curve: Float32Array) =>
        Array.from({ length: w + 1 }, (_, x): XY => [
          x,
          yOf(this.levelAt(a, curve, x), SPECTRUM_RANGE, h),
        ]);
      stroke(c, COLOR.held, line(a.held));
      const now = line(a.curve);
      fillBelow(c, COLOR.area, now, h);
      stroke(c, COLOR.line, now);
      if (a.hum !== null) {
        c.setLineDash([2, 3]);
        for (let k = 1; k <= HUM_LINES; k++) upright(COLOR.hum, this.x(k * a.hum));
        c.setLineDash([]);
      }
    }
    drawScale(c, w, h, SPECTRUM_RANGE);
    c.textAlign = 'center';
    for (const [hz, label] of MARKS) {
      const x = Math.round(this.x(hz)) + 0.5;
      upright(COLOR.grid, x);
      c.fillStyle = COLOR.label;
      c.fillText(label, x, h - 3);
    }
    if (this.pointerX !== null) upright(COLOR.pointer, this.pointerX);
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
