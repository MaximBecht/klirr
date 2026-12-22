// The picture of a sound: how loud it is along the way, as the outline of an SVG path that
// stretches to any size.

/** How many points an outline has. */
export const POINTS = 300;

/** The loudest of each of `n` parts of a sound, over all its channels, from 0 to 1. */
export function peaksOf(channels: readonly Float32Array[], n = POINTS): Float32Array {
  const peaks = new Float32Array(n);
  let loudest = 0;
  for (const channel of channels) {
    for (let i = 0; i < n; i++) {
      const to = Math.ceil(((i + 1) * channel.length) / n);
      let peak = peaks[i] ?? 0;
      for (let k = Math.floor((i * channel.length) / n); k < to; k++) {
        peak = Math.max(peak, Math.abs(channel[k] ?? 0));
      }
      peaks[i] = peak;
      loudest = Math.max(loudest, peak);
    }
  }
  // A quiet recording has a shape, too.
  return loudest > 0 ? peaks.map((p) => p / loudest) : peaks;
}

/** The path of an outline, in a box as wide as it has points, and 2 high. */
export function outline(peaks: Float32Array): string {
  // Silence is a line, not nothing.
  const up = Array.from(peaks, (p, i) => [i, Math.max(0.02, p)] as const);
  const point = ([x, y]: readonly [number, number], side: 1 | -1) =>
    `${x} ${(1 - side * y).toFixed(3)}`;
  const there = up.map((p) => point(p, 1));
  const back = up.reverse().map((p) => point(p, -1));
  return peaks.length === 0 ? '' : `M${[...there, ...back].join('L')}Z`;
}

/** How much of an impulse response there is to see: up to where it stays below 1 % of its peak. */
export function audibleLength(samples: Float32Array): number {
  const floor = samples.reduce((peak, x) => Math.max(peak, Math.abs(x)), 0) / 100;
  let end = samples.length;
  while (end > 1 && Math.abs(samples[end - 1] ?? 0) <= floor) end--;
  return end;
}

/** A time within a sound that is `total` seconds long: `0:07`, or `3.2` in a short one. */
export function clock(seconds: number, total: number): string {
  if (total < 10) return (Math.floor(seconds * 10 + 1e-6) / 10).toFixed(1);
  const s = Math.floor(seconds + 1e-6);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
