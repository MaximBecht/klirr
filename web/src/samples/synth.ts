// An electric guitar in code, for the riffs that come with Klirr: plucked strings after Karplus
// and Strong, picked and heard through a pickup, straight into the interface, without any amp.
// It is no match for a real guitar, but it is what an amp wants to hear, it needs no download, and
// nobody else has rights in it.

import type { Sound } from './sound';

/** The open strings as MIDI notes, from the first (the high E) to the sixth. */
const OPEN = [64, 59, 55, 50, 45, 40] as const;

export interface Note {
  /** 1 (the high E) to 6. */
  string: number;
  fret: number;
  /** When it is picked and how long it rings, in beats. */
  at: number;
  length: number;
  /** How hard it is picked, 0 to 1. */
  force?: number;
  /** Damped with the palm at the bridge. */
  muted?: boolean;
  /** Bent up by so many semitones, right after it is picked. */
  bend?: number;
  vibrato?: boolean;
}

export interface Riff {
  /** Beats per minute. */
  tempo: number;
  beats: number;
  /** Where the second eighth of a beat falls: 0.5 is straight, 2/3 a shuffle. */
  swing?: number;
  notes: readonly Note[];
}

const RATE = 48000;
/** The highest peak of a riff, −6 dBFS: a guitar that is picked hard, with the gain set well. */
const PEAK = 0.5;
/** Where the string is picked and where the pickup is, as parts of an open string's length. */
const PICK_AT = 0.16;
const PICKUP_AT = 0.17;
/** The pickup and its cable: a lowpass with a slight resonance. */
const PICKUP_HZ = 3000;
const PICKUP_Q = 1.1;
/** How long a string that is let go still sounds, in seconds. */
const RELEASE = 0.03;

/** The same noise every time (mulberry32), from −1 to 1. */
function noise(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 31 - 1;
  };
}

/** How much a one-pole lowpass takes of each new sample. */
const onePole = (hz: number) => 1 - Math.exp((-2 * Math.PI * hz) / RATE);

/**
 * What the pick does to the string, one period long: a short push with some scratch in it. A
 * point of the string that the pick or the pickup is at makes the overtones weak that rest there.
 */
function pluck(period: number, note: Note, random: () => number): Float32Array {
  const force = note.force ?? 0.8;
  const n = Math.ceil(period);
  const raw = new Float32Array(n);
  const body = onePole(note.muted ? 150 : 220);
  const edge = onePole(1800 + 3200 * force);
  let [low, high] = [0, 0];
  for (let i = 0; i < n; i++) {
    const push = (i === 0 ? 1 : 0) + random() * 0.035 * Math.exp(-i / 90);
    high += edge * (push - high);
    low += body * (high - low);
    raw[i] = low + 0.05 * high;
  }
  // A fretted string is shorter, so both points are further along it.
  const along = 2 ** (note.fret / 12);
  let out = raw;
  for (const point of [PICK_AT, PICKUP_AT]) {
    const back = Math.round(period * Math.min(0.5, point * along));
    const before = out;
    out = before.map((x, i) => x - (before[(i - back + n) % n] ?? 0));
  }
  // The palm takes much of what the pick gives, so a damped string is picked harder.
  return out.map((x) => x * force * (note.muted ? 2.4 : 1));
}

/** Adds a note to `out`, whose end runs on at its start. */
function play(out: Float32Array, start: number, seconds: number, note: Note, seed: number): void {
  const random = noise(seed);
  const open = OPEN[note.string - 1] ?? OPEN[0];
  // Nobody is ever quite in tune.
  const cents = random() * 1.5;
  const hz = 440 * 2 ** ((open + note.fret - 69 + cents / 100) / 12);
  const period = RATE / hz;
  const pushed = pluck(period, note, random);
  const ring = note.muted ? 0.4 : 5.5 * (110 / hz) ** 0.45;
  // The string moves up and down, and to and fro: not quite as fast, and not as long.
  const ways = [
    { gain: 0.72, period, ring },
    { gain: 0.28, period: period * 1.0004, ring: ring * 0.35 },
  ];
  const total = Math.floor((seconds + RELEASE) * RATE);
  const held = Math.floor(seconds * RATE);
  // How much each turn along the string takes from the highs.
  const damp = note.muted ? 0.5 : 0.22;
  const size = 2048; // longer than the lowest string's period
  for (const way of ways) {
    const line = new Float32Array(size);
    const loss = 10 ** ((-3 * way.period) / RATE / way.ring);
    let last = 0;
    for (let i = 0; i < total; i++) {
      const t = i / RATE;
      let semitones = 0;
      if (note.bend) semitones += note.bend * smooth((t - 0.06) / 0.16);
      if (note.vibrato) semitones += 0.18 * smooth((t - 0.25) / 0.3) * Math.sin(34 * t);
      const length = semitones === 0 ? way.period : way.period / 2 ** (semitones / 12);
      // The lowpass in the loop delays by about this much itself.
      const x = between(line, i - (length - damp / (1 - damp)) + size, size);
      last = x * (1 - damp) + last * damp;
      const y = (pushed[i] ?? 0) * way.gain + loss * last;
      line[i % size] = y;
      const fade = i < held ? 1 : 1 - (i - held) / (total - held);
      const to = (start + i) % out.length;
      out[to] = (out[to] ?? 0) + y * fade;
    }
  }
}

/** From 0 to 1 while `x` does, without corners. */
function smooth(x: number): number {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}

/** The value of a ring buffer between two of its samples, by a cubic through the four around. */
function between(line: Float32Array, at: number, size: number): number {
  const i = Math.floor(at);
  const t = at - i;
  const a = line[(i - 1 + size) % size] ?? 0;
  const b = line[i % size] ?? 0;
  const c = line[(i + 1) % size] ?? 0;
  const d = line[(i + 2) % size] ?? 0;
  return (
    (-a * t * (t - 1) * (t - 2)) / 6 +
    (b * (t + 1) * (t - 1) * (t - 2)) / 2 -
    (c * (t + 1) * t * (t - 2)) / 2 +
    (d * (t + 1) * t * (t - 1)) / 6
  );
}

/** The pickup's lowpass. It goes round once before, so that the start follows on the end. */
function pickup(samples: Float32Array): void {
  const w = (2 * Math.PI * PICKUP_HZ) / RATE;
  const alpha = Math.sin(w) / (2 * PICKUP_Q);
  const a0 = 1 + alpha;
  const b = (1 - Math.cos(w)) / 2 / a0;
  const a1 = (-2 * Math.cos(w)) / a0;
  const a2 = (1 - alpha) / a0;
  const n = samples.length;
  let [x1, x2, y1, y2] = [0, 0, 0, 0];
  for (let i = -Math.min(n, 4096); i < n; i++) {
    const x = samples[(i + n) % n] ?? 0;
    const y = b * (x + 2 * x1 + x2) - a1 * y1 - a2 * y2;
    [x1, x2, y1, y2] = [x, x1, y, y1];
    if (i >= 0) samples[i] = y;
  }
}

/** A riff as a guitar would send it to the amp. It can be looped: its end leads into its start. */
export function render(riff: Riff): Sound {
  const beat = (60 / riff.tempo) * RATE;
  const swing = riff.swing ?? 0.5;
  /** A time in beats, in samples. */
  const time = (beats: number) => {
    const whole = Math.floor(beats);
    const part = beats - whole;
    const swung = part < 0.5 ? part * 2 * swing : swing + (part - 0.5) * 2 * (1 - swing);
    return (whole + swung) * beat;
  };
  const samples = new Float32Array(Math.round(riff.beats * beat));
  riff.notes.forEach((note, i) => {
    const start = Math.round(time(note.at));
    play(samples, start, (time(note.at + note.length) - start) / RATE, note, 7919 * (i + 1));
  });
  pickup(samples);
  const peak = samples.reduce((p, x) => Math.max(p, Math.abs(x)), 0);
  if (peak > 0) samples.forEach((x, i) => (samples[i] = (x * PEAK) / peak));
  return { samples, channels: 1, sampleRate: RATE };
}
