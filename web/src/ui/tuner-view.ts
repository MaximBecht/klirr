// The tuner screen: a VU-style needle gauge (±50 cents), the note in large type with flat
// and sharp lamps, the figures beneath, and the strings of the chosen tuning.

import { IN_TUNE_CENTS, hzOf, note, type Target, type Tuning } from '../tuner';
import { el } from './knob';

const SVG = 'http://www.w3.org/2000/svg';
const MINUS = '−';

/** The gauge: a shallow arc whose pivot sits below the visible window, like a VU meter. */
const PIVOT_X = 200;
const PIVOT_Y = 250;
const RADIUS = 220;
/** Needle angle at ±50 cents, in degrees. */
const SWING = 32;
/** Cents of the outermost tick. */
const RANGE = 50;

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

/** A point on a circle around the pivot, at `deg` from vertical. */
function polar(r: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [PIVOT_X + r * Math.sin(a), PIVOT_Y - r * Math.cos(a)];
}

function angle(cents: number): number {
  return (Math.max(-RANGE, Math.min(RANGE, cents)) / RANGE) * SWING;
}

function arc(r: number, from: number, to: number): string {
  const [x0, y0] = polar(r, from);
  const [x1, y1] = polar(r, to);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

function signed(n: number, digits: number): string {
  const s = Math.abs(n).toFixed(digits);
  if (Number(s) === 0) return (0).toFixed(digits);
  return (n < 0 ? MINUS : '+') + s;
}

export interface TunerElements {
  display: HTMLElement;
  gauge: SVGSVGElement;
  noteName: HTMLElement;
  octave: HTMLElement;
  flat: HTMLElement;
  sharp: HTMLElement;
  cents: HTMLElement;
  hz: HTMLElement;
  target: HTMLElement;
  strings: HTMLElement;
}

export class TunerView {
  private readonly e: TunerElements;
  private readonly needle: SVGGElement;
  private stringLamps: HTMLElement[] = [];
  /** Strings that were in tune at some point since the tuner opened. */
  private tuned = new Set<number>();
  private lastLabel = '';
  private lastLabelAt = 0;

  constructor(e: TunerElements) {
    this.e = e;
    this.needle = this.buildGauge();
  }

  private buildGauge(): SVGGElement {
    const g = this.e.gauge;
    g.replaceChildren();
    // The scale's arc, with the in-tune zone in green.
    g.append(
      svg('path', { d: arc(RADIUS, -SWING - 3, SWING + 3), class: 'tuner-arc' }),
      svg('path', {
        d: arc(RADIUS, angle(-IN_TUNE_CENTS), angle(IN_TUNE_CENTS)),
        class: 'tuner-zone',
      }),
    );
    for (let c = -RANGE; c <= RANGE; c += 5) {
      const major = c % 25 === 0;
      const [x0, y0] = polar(RADIUS - (major ? 16 : c % 10 === 0 ? 10 : 6), angle(c));
      const [x1, y1] = polar(RADIUS, angle(c));
      g.append(
        svg('line', {
          x1: x0,
          y1: y0,
          x2: x1,
          y2: y1,
          class:
            c === 0
              ? 'tuner-tick tuner-tick--zero'
              : major
                ? 'tuner-tick tuner-tick--major'
                : 'tuner-tick',
        }),
      );
      if (major) {
        const [tx, ty] = polar(RADIUS + 12, angle(c));
        const label = svg('text', { x: tx, y: ty, class: 'tuner-scale' });
        label.textContent = c === 0 ? '0' : signed(c, 0);
        g.append(label);
      }
    }
    const [fx, fy] = polar(RADIUS + 12, -SWING - 8);
    const [sx, sy] = polar(RADIUS + 12, SWING + 8);
    const flat = svg('text', { x: fx, y: fy, class: 'tuner-scale tuner-scale--sign' });
    flat.textContent = '♭';
    const sharp = svg('text', { x: sx, y: sy, class: 'tuner-scale tuner-scale--sign' });
    sharp.textContent = '♯';
    g.append(flat, sharp);

    // The needle turns around the pivot (below the window); CSS animates the turn.
    const needle = svg('g', { class: 'tuner-needle' });
    needle.style.transformOrigin = `${PIVOT_X}px ${PIVOT_Y}px`;
    // It stops short of the window's bottom edge, clear of the note below.
    const [nx0, ny0] = polar(RADIUS - 62, 0);
    const [nx1, ny1] = polar(RADIUS + 4, 0);
    needle.append(svg('line', { x1: nx0, y1: ny0, x2: nx1, y2: ny1 }));
    g.append(needle);
    return needle;
  }

  /** Shows the strings of `tuning` (none for chromatic). */
  setTuning(tuning: Tuning): void {
    this.tuned.clear();
    this.e.strings.hidden = tuning.strings.length === 0;
    this.stringLamps = tuning.strings.map((midi, i) => {
      const n = note(midi);
      const s = el('span', 'tuner-string');
      s.textContent = n.name;
      s.title = `String ${String(tuning.strings.length - i)}: ${n.name}${String(n.octave)}`;
      return s;
    });
    this.e.strings.replaceChildren(...this.stringLamps);
  }

  /** Forgets which strings were tuned (when the tuner opens again). */
  clearTuned(): void {
    this.tuned.clear();
    for (const s of this.stringLamps) s.classList.remove('is-tuned');
  }

  /**
   * Shows a reading: the target and how far off it is, the heard frequency, and whether
   * the note still sounds (`live`). Null: nothing heard.
   */
  show(t: Target | null, hz: number, live: boolean, reference: number, now: number): void {
    const d = this.e.display;
    d.classList.toggle('is-idle', !t);
    d.classList.toggle('is-held', !!t && !live);
    if (!t) {
      this.needle.style.transform = 'rotate(0deg)';
      this.e.noteName.textContent = '—';
      this.e.octave.textContent = '';
      this.e.cents.textContent = '— ¢';
      this.e.hz.textContent = '— Hz';
      this.e.target.textContent = 'play a string';
      this.e.flat.classList.remove('is-on');
      this.e.sharp.classList.remove('is-on');
      d.classList.remove('is-in-tune');
      this.lightString(null, false);
      this.label('No note', now);
      return;
    }
    const inTune = Math.abs(t.cents) <= IN_TUNE_CENTS;
    this.needle.style.transform = `rotate(${angle(t.cents).toFixed(2)}deg)`;
    this.e.noteName.textContent = t.note.name;
    this.e.octave.textContent = String(t.note.octave);
    this.e.cents.textContent = `${signed(t.cents, 1)} ¢`;
    this.e.hz.textContent = `${hz.toFixed(2)} Hz`;
    this.e.target.textContent = `target ${hzOf(t.note.midi, reference).toFixed(2)} Hz`;
    d.classList.toggle('is-in-tune', inTune);
    // Off the scale: the lamps say which way, the needle rests at the end stop.
    this.e.flat.classList.toggle('is-on', !inTune && t.cents < 0);
    this.e.sharp.classList.toggle('is-on', !inTune && t.cents > 0);
    if (inTune && live && t.string !== null) this.tuned.add(t.string);
    this.lightString(t.string, inTune);
    const where = inTune
      ? 'in tune'
      : `${Math.abs(Math.round(t.cents)).toString()} cents ${t.cents < 0 ? 'flat' : 'sharp'}`;
    this.label(`${t.note.name}${String(t.note.octave)}, ${where}`, now);
    this.e.gauge.setAttribute('aria-valuenow', Math.round(t.cents).toString());
  }

  /** Lights the string being played, green while in tune; the others that were tuned since
   * the tuner opened stay green. */
  private lightString(active: number | null, inTune: boolean): void {
    this.stringLamps.forEach((s, i) => {
      s.classList.toggle('is-active', i === active);
      s.classList.toggle('is-tuned', i === active ? inTune : this.tuned.has(i));
    });
  }

  /** The gauge's text for screen readers, a few times a second at most. */
  private label(text: string, now: number): void {
    if (text === this.lastLabel || now - this.lastLabelAt < 400) return;
    this.lastLabel = text;
    this.lastLabelAt = now;
    this.e.gauge.setAttribute('aria-valuetext', text);
  }
}
