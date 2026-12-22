//! Running a process at a sample rate of its own inside a stream at another rate.
//!
//! A neural amp model only sounds right at the rate it was trained at. [`RateAdapter`] takes
//! the stream to that rate, runs the model and brings the result back, with windowed-sinc
//! interpolation both ways. Positions are exact fractions, so it never drifts, and its
//! latency is a whole number of samples.

/// Half the length of the interpolation filters, in samples of the slower rate.
const HALF: usize = 16;
/// Where the filters cut off, relative to the slower rate (half of which is its limit).
const CUTOFF: f64 = 0.455;
/// Shape of the Kaiser window: about 70 dB of attenuation.
const KAISER_BETA: f64 = 6.8;
/// Most filter phases kept. Every pair of usual rates needs fewer; for odd ones, positions
/// are rounded to this many steps between two samples.
const MAX_PHASES: usize = 1024;

/// Modified Bessel function of the first kind, order 0.
fn bessel_i0(x: f64) -> f64 {
    let (mut sum, mut term) = (1.0, 1.0);
    for k in 1..40 {
        let f = x / (2.0 * f64::from(k));
        term *= f * f;
        sum += term;
    }
    sum
}

fn gcd(a: usize, b: usize) -> usize {
    if b == 0 { a } else { gcd(b, a % b) }
}

/// Reads a signal between its samples, at positions that advance by the fraction
/// `step / denominator`.
#[derive(Clone)]
pub(crate) struct Reader {
    /// Samples on each side of the position that count.
    half: usize,
    /// `phases` filters of `2 · half` taps.
    table: Vec<f32>,
    phases: usize,
    step: usize,
    denominator: usize,
    /// The next position: a buffer index and a numerator below `denominator`.
    index: usize,
    fraction: usize,
}

impl std::fmt::Debug for Reader {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Reader")
            .field("step", &self.step)
            .field("denominator", &self.denominator)
            .field("index", &self.index)
            .finish_non_exhaustive()
    }
}

impl Reader {
    /// A reader of a signal at the rate `from` for output at the rate `to`, both in Hz, that starts
    /// at the signal's first sample.
    pub(crate) fn between(from: u32, to: u32) -> Self {
        let (from, to) = (from as usize, to as usize);
        let g = gcd(from, to);
        Self::new(from / g, to / g)
    }

    /// A reader of a signal at rate `from` for output at rate `to` (reduced by their common
    /// divisor).
    fn new(from: usize, to: usize) -> Self {
        // In samples of the signal read.
        let widen = (from as f64 / to as f64).max(1.0);
        let half = (HALF as f64 * widen).ceil() as usize;
        let cutoff = 2.0 * CUTOFF / widen;
        let phases = to.min(MAX_PHASES);
        let mut table = Vec::with_capacity(phases * 2 * half);
        for p in 0..phases {
            let fraction = p as f64 / phases as f64;
            let taps: Vec<f64> = (0..2 * half)
                .map(|t| {
                    let x = t as f64 - (half - 1) as f64 - fraction;
                    let phase = std::f64::consts::PI * cutoff * x;
                    let sinc = if phase.abs() < 1e-9 {
                        1.0
                    } else {
                        phase.sin() / phase
                    };
                    let w = (1.0 - (x / half as f64).powi(2)).max(0.0);
                    sinc * bessel_i0(KAISER_BETA * w.sqrt())
                })
                .collect();
            // Every phase passes a constant unchanged.
            let sum: f64 = taps.iter().sum();
            table.extend(taps.iter().map(|t| (t / sum) as f32));
        }
        Self {
            half,
            table,
            phases,
            step: from,
            denominator: to,
            index: 0,
            fraction: 0,
        }
    }

    /// The buffer length the next value needs.
    fn needs(&self) -> usize {
        self.index + self.half + 1
    }

    /// The value at the current position; moves on to the next.
    #[inline]
    fn read(&mut self, buffer: &[f32]) -> f32 {
        let window = &buffer[self.index + 1 - self.half..][..2 * self.half];
        let value = self.filter().iter().zip(window).map(|(f, x)| f * x).sum();
        self.advance();
        value
    }

    /// The filter for the current position.
    #[inline]
    fn filter(&self) -> &[f32] {
        let phase = self.fraction * self.phases / self.denominator;
        let taps = 2 * self.half;
        &self.table[phase * taps..][..taps]
    }

    /// The value at the current position of a signal that `sample` has; it is also asked for
    /// samples before the first and after the last.
    #[inline]
    pub(crate) fn interpolate(&self, sample: impl Fn(isize) -> f32) -> f32 {
        let first = self.index as isize + 1 - self.half as isize;
        self.filter()
            .iter()
            .zip(first..)
            .map(|(f, i)| f * sample(i))
            .sum()
    }

    /// Moves on to the next position, and returns the sample it is at or after.
    #[inline]
    pub(crate) fn advance(&mut self) -> usize {
        self.fraction += self.step;
        self.index += self.fraction / self.denominator;
        self.fraction %= self.denominator;
        self.index
    }

    /// Goes back to the first sample.
    pub(crate) fn rewind(&mut self) {
        (self.index, self.fraction) = (0, 0);
    }

    /// Goes to another sample, as far after it as it was after the one before.
    pub(crate) fn jump_to(&mut self, index: usize) {
        self.index = index;
    }
}

/// Runs a process at an inner sample rate inside a stream at an outer one.
///
/// [`RateAdapter::process`] and [`RateAdapter::reset`] are real-time safe, and the output does
/// not depend on the block size (if the process's does not).
pub struct RateAdapter {
    max_block: usize,
    latency: usize,
    /// Reads the outer signal at the inner rate.
    to_inner: Reader,
    /// The outer signal: `2 · half` past samples, then the current block.
    outer: Vec<f32>,
    /// Reads the inner signal at the outer rate.
    to_outer: Reader,
    /// The inner signal; the first `inner_len` samples count.
    inner: Vec<f32>,
    inner_len: usize,
    /// How `to_outer` and `inner` start: the position's numerator, and the samples of silence.
    start: (usize, usize),
}

impl std::fmt::Debug for RateAdapter {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RateAdapter")
            .field("outer", &self.to_outer.denominator)
            .field("inner", &self.to_inner.denominator)
            .field("latency", &self.latency)
            .finish_non_exhaustive()
    }
}

impl RateAdapter {
    /// An adapter between the rates `outer` and `inner` (Hz) for blocks of up to `max_block`
    /// outer samples. Allocates.
    ///
    /// # Panics
    ///
    /// If a rate or `max_block` is 0.
    pub fn new(outer: u32, inner: u32, max_block: usize) -> Self {
        assert!(outer > 0 && inner > 0 && max_block > 0);
        let (o, i) = (outer as usize, inner as usize);
        let g = gcd(o, i);
        let (o, i) = (o / g, i / g);
        let to_inner = Reader::new(o, i);
        let to_outer = Reader::new(i, o);
        // An inner sample waits for `to_inner.half` outer samples after it, an output sample
        // for `to_outer.half` inner ones.
        let latency = to_inner.half + (to_outer.half * o).div_ceil(i);
        // Output starts `latency` outer samples before the first inner one.
        let lead = (latency * i).div_ceil(o);
        let start = (lead * o - latency * i, to_outer.half + lead);
        let most_per_block = (max_block * i).div_ceil(o) + 1;
        let room = start.1 + 2 * to_outer.half + 2 + most_per_block;
        let mut adapter = Self {
            max_block,
            latency,
            outer: vec![0.0; 2 * to_inner.half + max_block],
            to_inner,
            to_outer,
            inner: vec![0.0; room],
            inner_len: 0,
            start,
        };
        adapter.reset();
        adapter
    }

    /// Latency in outer samples.
    pub fn latency(&self) -> usize {
        self.latency
    }

    /// Clears the state.
    pub fn reset(&mut self) {
        self.outer.fill(0.0);
        self.to_inner.index = 2 * self.to_inner.half;
        self.to_inner.fraction = 0;
        self.inner.fill(0.0);
        (self.to_outer.fraction, self.inner_len) = self.start;
        self.to_outer.index = self.to_outer.half;
    }

    /// Processes `buffer` (outer rate) in place: `process` gets the signal at the inner rate,
    /// in pieces of any length (also none), to change in place.
    pub fn process(&mut self, buffer: &mut [f32], mut process: impl FnMut(&mut [f32])) {
        for block in buffer.chunks_mut(self.max_block) {
            self.process_block(block, &mut process);
        }
    }

    fn process_block(&mut self, block: &mut [f32], process: &mut impl FnMut(&mut [f32])) {
        let n = block.len();
        let past = 2 * self.to_inner.half;
        self.outer[past..past + n].copy_from_slice(block);
        let first = self.inner_len;
        while self.to_inner.needs() <= past + n {
            self.inner[self.inner_len] = self.to_inner.read(&self.outer[..past + n]);
            self.inner_len += 1;
        }
        self.outer.copy_within(n..n + past, 0);
        self.to_inner.index -= n;

        process(&mut self.inner[first..self.inner_len]);

        for y in block.iter_mut() {
            debug_assert!(self.to_outer.needs() <= self.inner_len);
            *y = self.to_outer.read(&self.inner[..self.inner_len]);
        }
        // Keep what the next position reads.
        let done = self.to_outer.index - self.to_outer.half;
        self.inner.copy_within(done..self.inner_len, 0);
        self.inner_len -= done;
        self.to_outer.index -= done;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAIRS: [(u32, u32); 9] = [
        (44_100, 48_000),
        (48_000, 44_100),
        (96_000, 48_000),
        (88_200, 48_000),
        (192_000, 48_000),
        (48_000, 96_000),
        (8_000, 48_000),
        (16_000, 44_100),
        (47_999, 48_000),
    ];

    fn sine(freq: f64, rate: u32, len: usize) -> Vec<f32> {
        (0..len)
            .map(|n| (std::f64::consts::TAU * freq * n as f64 / f64::from(rate)).sin() as f32)
            .collect()
    }

    /// Largest error against the input delayed by the latency, once it has settled.
    fn error(outer: u32, inner: u32, freq: f64) -> f32 {
        let input = sine(freq, outer, 6000);
        let mut out = input.clone();
        let mut adapter = RateAdapter::new(outer, inner, 128);
        adapter.process(&mut out, |_| {});
        let l = adapter.latency();
        (l + 500..out.len())
            .map(|n| (out[n] - input[n - l]).abs())
            .fold(0.0, f32::max)
    }

    #[test]
    fn passes_the_signal_after_exactly_its_latency() {
        for (outer, inner) in PAIRS {
            for freq in [100.0, 1000.0, 3000.0] {
                let e = error(outer, inner, freq);
                assert!(e < 3e-3, "{outer} / {inner} Hz, {freq} Hz: error {e}");
            }
        }
        // Up to the top of what a guitar amp puts out.
        assert!(error(44_100, 48_000, 14_000.0) < 0.01);
        assert!(error(96_000, 48_000, 16_000.0) < 0.01);
    }

    #[test]
    fn rejects_what_the_inner_rate_cannot_hold() {
        // 30 kHz would fold down to 18 kHz at 48 kHz.
        let mut out = sine(30_000.0, 96_000, 6000);
        RateAdapter::new(96_000, 48_000, 128).process(&mut out, |_| {});
        let peak = out[500..].iter().fold(0.0_f32, |m, v| m.max(v.abs()));
        assert!(peak < 1e-3, "peak {peak}");
    }

    #[test]
    fn gives_the_process_the_inner_rate() {
        for (outer, inner) in PAIRS {
            let mut count = 0;
            let mut buffer = vec![0.0; 10 * outer as usize];
            RateAdapter::new(outer, inner, 128).process(&mut buffer, |b| count += b.len());
            let expected = 10.0 * f64::from(inner);
            assert!(
                (f64::from(count as u32) - expected).abs() < 200.0,
                "{outer} / {inner} Hz: {count} samples"
            );
        }
    }

    #[test]
    fn block_size_does_not_matter() {
        // A process with a memory, so that a sample out of place would be heard.
        fn run(outer: u32, inner: u32, sizes: &[usize]) -> Vec<f32> {
            let mut out = sine(440.0, outer, 3000);
            let mut adapter = RateAdapter::new(outer, inner, 128);
            let mut last = 0.0;
            let mut at = 0;
            for &n in sizes.iter().cycle() {
                let end = (at + n).min(out.len());
                adapter.process(&mut out[at..end], |b| {
                    for x in b {
                        last = 0.5 * last + (*x * 3.0).tanh();
                        *x = last;
                    }
                });
                at = end;
                if at == out.len() {
                    break;
                }
            }
            out
        }
        for (outer, inner) in PAIRS {
            let whole = run(outer, inner, &[128]);
            for sizes in [&[1][..], &[37], &[64, 1, 128, 5], &[1000]] {
                assert_eq!(
                    run(outer, inner, sizes),
                    whole,
                    "{outer} / {inner} {sizes:?}"
                );
            }
        }
    }

    #[test]
    fn reset_starts_over() {
        let input = sine(440.0, 44_100, 1000);
        let mut adapter = RateAdapter::new(44_100, 48_000, 128);
        let mut first = input.clone();
        adapter.process(&mut first, |_| {});
        adapter.reset();
        let mut second = input.clone();
        adapter.process(&mut second, |_| {});
        assert_eq!(first, second);
    }

    #[test]
    fn adds_under_a_millisecond_at_the_usual_rates() {
        for (outer, inner) in [(44_100, 48_000), (96_000, 48_000), (48_000, 44_100)] {
            let l = RateAdapter::new(outer, inner, 128).latency();
            assert!((l as f32) < 0.001 * outer as f32, "{outer} / {inner}: {l}");
        }
    }
}
