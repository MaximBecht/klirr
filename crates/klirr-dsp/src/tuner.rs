//! Pitch detection for the tuner.
//!
//! The tuner listens to the input after the trim (the gate would cut decaying notes short).
//! It low-passes the signal, decimates it to about [`ANALYSIS_RATE`] and keeps the last few
//! tens of milliseconds. Every [`HOP_SECONDS`] it takes a snapshot of them and runs the YIN
//! algorithm (de Cheveigné & Kawahara, 2002) on it:
//!
//! 1. the difference function `d(τ) = Σ (x[j] − x[j + τ])²` for every lag τ up to the
//!    period of [`MIN_HZ`],
//! 2. normalised by its running mean, so `d'(τ)` is about 1 for noise and near 0 at the
//!    period of a clean tone,
//! 3. the first dip below [`THRESHOLD`] is the period (the first one, not the deepest:
//!    multiples of the period dip just as deep, and picking one of them would read an
//!    octave low),
//! 4. the dip is looked at again at the full sample rate (three lags around it), and a
//!    parabola through them gives the period to a small fraction of a sample. At the
//!    analysis rate alone, the parabola would be off by up to half a cent on high notes.
//!
//! The difference function is the expensive part (a few hundred multiply-adds per lag). It
//! is spread over the samples that follow the snapshot, a few lags per sample, so the cost
//! per audio block stays flat instead of spiking whenever an analysis is due. Nothing runs
//! while the tuner is off.

use crate::biquad::{Biquad, Coeffs};

/// Lowest pitch the tuner reads, in Hz: below a 7-string's low B (61.7 Hz) and drop A
/// (55 Hz).
pub const MIN_HZ: f32 = 50.0;
/// Highest pitch the tuner reads, in Hz: above the 24th fret of the high E (1319 Hz).
pub const MAX_HZ: f32 = 1500.0;
/// The rate the analysis runs at (roughly; the decimation factor is a whole number).
pub const ANALYSIS_RATE: f32 = 16_000.0;
/// Time between two analyses.
pub const HOP_SECONDS: f32 = 0.02;
/// Highest normalised difference `d'` a dip may have to count as the period. Lower is
/// stricter: noise and the attack of a note are rejected, at the cost of losing quiet tails.
pub const THRESHOLD: f32 = 0.15;
/// Quietest input (RMS of the analysed stretch, linear) the tuner listens to: −60 dBFS.
pub const MIN_LEVEL: f32 = 0.001;
/// Cut-off of the low-pass before decimating: removes upper harmonics and noise, which
/// make the dip sharper and the interpolation less exact, and keeps the decimation free of
/// aliases.
const LOWPASS_HZ: f32 = 2_000.0;
/// The analysed stretch is this many times the longest period: at least one period of the
/// lowest note fits, with room to spare.
const WINDOW_PERIODS: f32 = 1.5;

/// A detected pitch.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Pitch {
    /// Fundamental frequency in Hz.
    pub hz: f32,
    /// How periodic the signal is, 0..1 (1 − the dip's depth `d'`); at least
    /// `1 − THRESHOLD`.
    pub clarity: f32,
}

/// The pitch detector. Real-time safe once created: no allocation, no locks.
#[derive(Debug)]
pub struct Tuner {
    enabled: bool,
    lowpass: [Biquad; 2],
    /// Input samples per analysed sample.
    factor: usize,
    /// Input samples since the last analysed sample.
    phase: usize,
    /// Sample rate of the input.
    sample_rate: f32,
    /// The latest low-passed input samples (at the full rate), circular.
    ring: Box<[f32]>,
    ring_pos: usize,
    /// Input samples since the tuner was switched on (saturates at the ring's length).
    filled: usize,
    /// The ring at the last snapshot, oldest sample first.
    full_frame: Box<[f32]>,
    /// Every `factor`-th sample of `full_frame`: what the analysis runs on,
    /// `window + max_lag + 1` samples.
    frame: Box<[f32]>,
    /// The difference function `d(τ)` of the snapshot, for τ in `0..=max_lag`.
    diff: Box<[f32]>,
    /// Samples summed per lag.
    window: usize,
    min_lag: usize,
    max_lag: usize,
    /// Next lag of `diff` to compute; above `max_lag` when no analysis is running.
    next_lag: usize,
    lags_per_sample: usize,
    /// Analysed samples between two snapshots.
    hop: usize,
    since_hop: usize,
    pitch: Option<Pitch>,
}

impl Tuner {
    /// Creates a tuner for `sample_rate`, switched off. Allocates.
    pub fn new(sample_rate: f32) -> Self {
        let factor = (sample_rate / ANALYSIS_RATE).round().max(1.0) as usize;
        let rate = sample_rate / factor as f32;
        let max_lag = (rate / MIN_HZ).ceil() as usize;
        let min_lag = ((rate / MAX_HZ).floor() as usize).max(2);
        let window = (max_lag as f32 * WINDOW_PERIODS).ceil() as usize;
        let frame_len = window + max_lag + 1;
        let hop = ((HOP_SECONDS * rate).round() as usize).max(1);
        // The difference function is complete well before the next snapshot is due.
        let lags_per_sample = max_lag.div_ceil((hop * 3 / 4).max(1));
        // Fourth-order Butterworth: two biquads with these Q values.
        let lowpass = [0.541_196_1, 1.306_563]
            .map(|q| Biquad::new(Coeffs::lowpass(LOWPASS_HZ.min(0.4 * rate), q, sample_rate)));
        Self {
            enabled: false,
            lowpass,
            factor,
            phase: 0,
            sample_rate,
            ring: vec![0.0; frame_len * factor].into_boxed_slice(),
            ring_pos: 0,
            filled: 0,
            full_frame: vec![0.0; frame_len * factor].into_boxed_slice(),
            frame: vec![0.0; frame_len].into_boxed_slice(),
            diff: vec![0.0; max_lag + 1].into_boxed_slice(),
            window,
            min_lag,
            max_lag,
            next_lag: usize::MAX,
            lags_per_sample,
            hop,
            since_hop: 0,
            pitch: None,
        }
    }

    /// Switches the tuner on or off. Switching it on starts from silence: the first reading
    /// comes once enough input has arrived (about 50 ms).
    pub fn set_enabled(&mut self, on: bool) {
        if on != self.enabled {
            self.enabled = on;
            self.reset();
        }
    }

    /// Whether the tuner is on.
    pub fn is_enabled(&self) -> bool {
        self.enabled
    }

    /// The pitch found by the latest analysis; None when the tuner is off, the input is
    /// too quiet or not periodic enough (noise, chords, the attack of a note).
    pub fn pitch(&self) -> Option<Pitch> {
        self.pitch
    }

    /// Forgets everything heard so far.
    pub fn reset(&mut self) {
        for f in &mut self.lowpass {
            f.reset();
        }
        self.phase = 0;
        self.ring.fill(0.0);
        self.ring_pos = 0;
        self.filled = 0;
        self.next_lag = usize::MAX;
        self.since_hop = 0;
        self.pitch = None;
    }

    /// Feeds one input sample. Does nothing while the tuner is off.
    #[inline]
    pub fn process(&mut self, x: f32) {
        if !self.enabled {
            return;
        }
        let y = self.lowpass.iter_mut().fold(x, |s, f| f.process(s));
        self.ring[self.ring_pos] = y;
        self.ring_pos = (self.ring_pos + 1) % self.ring.len();
        self.filled = (self.filled + 1).min(self.ring.len());
        self.phase += 1;
        if self.phase >= self.factor {
            self.phase = 0;
            self.step();
        }
    }

    /// Work done once per sample at the analysis rate.
    fn step(&mut self) {
        if self.next_lag <= self.max_lag {
            let end = (self.next_lag + self.lags_per_sample).min(self.max_lag + 1);
            for lag in self.next_lag..end {
                self.diff[lag] = difference(&self.frame, self.window, lag);
            }
            self.next_lag = end;
            if end > self.max_lag {
                self.pitch = self.estimate();
            }
        }

        self.since_hop += 1;
        if self.since_hop >= self.hop && self.next_lag > self.max_lag {
            self.since_hop = 0;
            self.snapshot();
        }
    }

    /// Copies the ring into the frame, oldest first, and starts an analysis if the input is
    /// loud enough.
    fn snapshot(&mut self) {
        if self.filled < self.ring.len() {
            return;
        }
        let (newer, older) = self.ring.split_at(self.ring_pos);
        self.full_frame[..older.len()].copy_from_slice(older);
        self.full_frame[older.len()..].copy_from_slice(newer);
        // The newest sample is the last of the frame, at both rates.
        let offset = self.factor - 1;
        for (f, &s) in self
            .frame
            .iter_mut()
            .zip(self.full_frame[offset..].iter().step_by(self.factor))
        {
            *f = s;
        }
        let energy: f32 = self.frame.iter().map(|s| s * s).sum();
        let rms = (energy / self.frame.len() as f32).sqrt();
        if rms < MIN_LEVEL {
            self.pitch = None;
            return;
        }
        self.diff[0] = 0.0;
        self.next_lag = 1;
    }

    /// YIN steps 2–4 on the finished difference function.
    fn estimate(&self) -> Option<Pitch> {
        let d = &self.diff;
        // The cumulative mean normalised difference d'(τ) = d(τ) · τ / Σ_{k=1..τ} d(k),
        // computed on the fly while searching for the first dip below the threshold.
        let normalised = |lag: usize, sum: f32| {
            if sum > 0.0 {
                d[lag] * lag as f32 / sum
            } else {
                1.0
            }
        };
        let mut sum = 0.0;
        let mut lag = 1;
        while lag <= self.max_lag {
            sum += d[lag];
            if lag >= self.min_lag && normalised(lag, sum) < THRESHOLD {
                // Walk down to the bottom of this dip.
                let mut best = normalised(lag, sum);
                while lag < self.max_lag {
                    let next_sum = sum + d[lag + 1];
                    let next = normalised(lag + 1, next_sum);
                    if next >= best {
                        break;
                    }
                    best = next;
                    sum = next_sum;
                    lag += 1;
                }
                return Some(Pitch {
                    hz: self.sample_rate / self.refine(lag),
                    clarity: (1.0 - best).clamp(0.0, 1.0),
                });
            }
            lag += 1;
        }
        None
    }

    /// The period, in input samples, of the dip found at `lag` (in analysed samples): the
    /// difference function at the full rate around `lag · factor`, walked down to its
    /// lowest point, with a parabola through that point and its neighbours.
    fn refine(&self, lag: usize) -> f32 {
        let f = &self.full_frame;
        let window = self.window * self.factor;
        let d = |l: usize| difference(f, window, l);
        let last = f.len() - window - 1; // the largest lag with room for its neighbour
        let mut l = (lag * self.factor).clamp(1, last);
        let (mut a, mut b, mut c) = (d(l - 1), d(l), d(l + 1));
        // The minimum at the full rate lies within a sample or two at the analysis rate.
        for _ in 0..2 * self.factor {
            if a < b && l > 1 {
                l -= 1;
                (b, c) = (a, b);
                a = d(l - 1);
            } else if c < b && l < last {
                l += 1;
                (a, b) = (b, c);
                c = d(l + 1);
            } else {
                break;
            }
        }
        let curvature = a - 2.0 * b + c;
        let offset = if curvature > 0.0 {
            (0.5 * (a - c) / curvature).clamp(-0.5, 0.5)
        } else {
            0.0
        };
        l as f32 + offset
    }
}

/// `Σ (x[j] − x[j + lag])²` over `window` samples.
#[inline]
fn difference(frame: &[f32], window: usize, lag: usize) -> f32 {
    frame[..window]
        .iter()
        .zip(&frame[lag..lag + window])
        .map(|(a, b)| (a - b) * (a - b))
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::TAU;

    /// A plucked-string-like tone: harmonics falling off as 1/n, the second one strongest
    /// relative to its neighbours (as on a guitar's low strings), slowly decaying.
    fn pluck(hz: f32, sample_rate: f32, seconds: f32, level: f32) -> Vec<f32> {
        let n = (seconds * sample_rate) as usize;
        (0..n)
            .map(|i| {
                let t = i as f32 / sample_rate;
                let env = level * (-t * 1.5).exp();
                let mut s = 0.0;
                for (k, a) in [(1.0, 0.6), (2.0, 1.0), (3.0, 0.4), (4.0, 0.3), (5.0, 0.15)] {
                    if hz * k < 0.45 * sample_rate {
                        s += a * (TAU * hz * k * t + k).sin();
                    }
                }
                env * s / 2.45
            })
            .collect()
    }

    /// Runs `signal` through a tuner and returns every reading after the first `skip_s`.
    fn readings(signal: &[f32], sample_rate: f32, skip_s: f32) -> Vec<Option<Pitch>> {
        let mut tuner = Tuner::new(sample_rate);
        tuner.set_enabled(true);
        let skip = (skip_s * sample_rate) as usize;
        let every = (sample_rate * HOP_SECONDS) as usize;
        let mut out = Vec::new();
        for (i, &x) in signal.iter().enumerate() {
            tuner.process(x);
            if i >= skip && i % every == 0 {
                out.push(tuner.pitch());
            }
        }
        out
    }

    fn cents(hz: f32, reference: f32) -> f32 {
        1200.0 * (hz / reference).log2()
    }

    #[test]
    fn reads_every_open_string_within_half_a_cent() {
        // Standard tuning, a 7-string's low B, and the high E's 12th and 24th frets.
        let notes = [
            61.74, 82.41, 110.0, 146.83, 196.0, 246.94, 329.63, 659.26, 1318.5,
        ];
        for sample_rate in [44_100.0, 48_000.0, 96_000.0] {
            for hz in notes {
                let signal = pluck(hz, sample_rate, 1.0, 0.3);
                let got = readings(&signal, sample_rate, 0.15);
                assert!(!got.is_empty());
                for r in got {
                    let p = r.unwrap_or_else(|| panic!("no pitch for {hz} Hz at {sample_rate}"));
                    let off = cents(p.hz, hz);
                    assert!(
                        off.abs() < 0.5,
                        "{hz} Hz at {sample_rate} Hz read as {} Hz ({off:+.2} cents)",
                        p.hz
                    );
                    assert!(p.clarity > 0.85, "clarity {}", p.clarity);
                }
            }
        }
    }

    #[test]
    fn follows_a_string_being_tuned_up() {
        // An A string 30 cents flat, gliding up to pitch.
        let sr = 48_000.0;
        let mut tuner = Tuner::new(sr);
        tuner.set_enabled(true);
        let mut phase = 0.0_f32;
        let mut last = None;
        for i in 0..(2.0 * sr) as usize {
            let t = i as f32 / sr;
            let off = -30.0 * (1.0 - t / 2.0);
            let hz = 110.0 * 2f32.powf(off / 1200.0);
            phase = (phase + hz / sr).fract();
            tuner.process(0.3 * (TAU * phase).sin() + 0.2 * (2.0 * TAU * phase).sin());
            if let Some(p) = tuner.pitch() {
                last = Some((p.hz, hz));
            }
        }
        let (read, actual) = last.expect("a pitch");
        // The reading lags the glide by at most one analysis.
        assert!(cents(read, actual).abs() < 1.0, "{read} vs {actual}");
    }

    #[test]
    fn stays_quiet_on_silence_noise_and_when_off() {
        let sr = 48_000.0;
        let quiet = pluck(110.0, sr, 0.5, 0.0003);
        assert!(readings(&quiet, sr, 0.1).iter().all(Option::is_none));

        // White noise from a simple LCG: loud, but not periodic.
        let mut seed = 1_u32;
        let noise: Vec<f32> = (0..(sr as usize))
            .map(|_| {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                (seed >> 8) as f32 / (1 << 24) as f32 * 0.6 - 0.3
            })
            .collect();
        let got = readings(&noise, sr, 0.1);
        let detected = got.iter().filter(|r| r.is_some()).count();
        assert!(
            detected * 20 < got.len(),
            "{detected} of {} on noise",
            got.len()
        );

        let mut tuner = Tuner::new(sr);
        for x in pluck(110.0, sr, 0.5, 0.3) {
            tuner.process(x);
        }
        assert_eq!(tuner.pitch(), None);
    }

    #[test]
    fn forgets_the_note_when_switched_off() {
        let sr = 48_000.0;
        let mut tuner = Tuner::new(sr);
        tuner.set_enabled(true);
        for x in pluck(196.0, sr, 0.3, 0.3) {
            tuner.process(x);
        }
        assert!(tuner.pitch().is_some());
        tuner.set_enabled(false);
        assert_eq!(tuner.pitch(), None);
        tuner.set_enabled(true);
        assert_eq!(tuner.pitch(), None);
    }

    #[test]
    fn low_rates_work_without_decimation() {
        let sr = 8_000.0;
        let got = readings(&pluck(82.41, sr, 1.0, 0.3), sr, 0.15);
        let p = got.last().copied().flatten().expect("a pitch");
        assert!(cents(p.hz, 82.41).abs() < 1.0, "{}", p.hz);
    }
}
