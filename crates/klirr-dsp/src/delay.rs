//! Echo delay with a fractional, gliding delay time and a darkening feedback loop.

use crate::smooth::{FadeIn, Smoothed};
use crate::util::{flush_denormal, one_pole_coeff};

/// Longest supported delay time, in milliseconds.
pub const MAX_TIME_MS: f32 = 2000.0;
/// Highest feedback amount (kept below 1 so repeats always die out).
pub const MAX_FEEDBACK: f32 = 0.95;
/// Delay-time changes glide like a tape echo instead of jumping (which would click).
const TIME_GLIDE_MS: f32 = 120.0;
const LEVEL_SMOOTH_MS: f32 = 20.0;
/// How long the signal takes to fade into the empty delay line.
const FADE_IN_MS: f32 = 5.0;
/// Each repeat passes a gentle low-pass, so echoes get darker as they fade.
const FEEDBACK_LOWPASS_MS: f32 = 0.035; // one-pole time constant ≈ 4.5 kHz

/// The delay effect. Output is `dry + mix · echoes`.
#[derive(Clone, Debug)]
pub struct Delay {
    sample_rate: f32,
    buf: Vec<f32>,
    mask: usize,
    write: usize,
    fade_in: FadeIn,
    time: Smoothed,
    feedback: Smoothed,
    mix: Smoothed,
    lp: f32,
    lp_coeff: f32,
}

impl Delay {
    /// Creates the delay. Allocates the delay line for [`MAX_TIME_MS`].
    pub fn new(sample_rate: f32) -> Self {
        let needed = (MAX_TIME_MS / 1000.0 * sample_rate) as usize + 4;
        let len = needed.next_power_of_two();
        Self {
            sample_rate,
            buf: vec![0.0; len],
            mask: len - 1,
            write: 0,
            fade_in: FadeIn::new(FADE_IN_MS, sample_rate),
            time: Smoothed::new(
                Self::ms_to_samples(300.0, sample_rate),
                TIME_GLIDE_MS,
                sample_rate,
            ),
            feedback: Smoothed::new(0.35, LEVEL_SMOOTH_MS, sample_rate),
            mix: Smoothed::new(0.0, LEVEL_SMOOTH_MS, sample_rate),
            lp: 0.0,
            lp_coeff: one_pole_coeff(FEEDBACK_LOWPASS_MS, sample_rate),
        }
    }

    fn ms_to_samples(ms: f32, sample_rate: f32) -> f32 {
        ms.clamp(1.0, MAX_TIME_MS) / 1000.0 * sample_rate
    }

    /// Sets delay time (ms), feedback (0 – [`MAX_FEEDBACK`]) and mix (0 – 1).
    pub fn set(&mut self, time_ms: f32, feedback: f32, mix: f32) {
        self.time
            .set_target(Self::ms_to_samples(time_ms, self.sample_rate));
        self.feedback.set_target(feedback.clamp(0.0, MAX_FEEDBACK));
        self.mix.set_target(mix.clamp(0.0, 1.0));
    }

    /// Clears the delay line and jumps to the targets.
    pub fn reset(&mut self) {
        self.buf.fill(0.0);
        self.fade_in.restart();
        self.lp = 0.0;
        for s in [&mut self.time, &mut self.feedback, &mut self.mix] {
            let t = s.target();
            s.set_immediate(t);
        }
    }

    /// Processes one sample.
    #[inline]
    pub fn process(&mut self, x: f32) -> f32 {
        let (echo, fed_back) = self.read();
        self.write(x, fed_back);
        x + echo
    }

    /// Processes one sample of a stereo pair of delays with the same settings. `ping_pong` 0
    /// is two separate delays, left and right; at 1 the sum of both channels echoes on the
    /// left first and then on alternating sides. Values in between fade from one to the other.
    #[inline]
    pub fn process_stereo(pair: &mut [Self; 2], x: [f32; 2], ping_pong: f32) -> [f32; 2] {
        let [left, right] = pair;
        let (echo_l, back_l) = left.read();
        let (echo_r, back_r) = right.read();
        let straight = 1.0 - ping_pong;
        let mid = (x[0] + x[1]) * 0.5;
        // What either line gets back is a blend of the two, so never more than the larger:
        // the repeats die out however far the fade has got.
        left.write(
            x[0] * straight + mid * ping_pong,
            back_l * straight + back_r * ping_pong,
        );
        right.write(x[1] * straight, back_r * straight + back_l * ping_pong);
        [x[0] + echo_l, x[1] + echo_r]
    }

    /// The echo to add to the output, and what goes back into the line.
    #[inline]
    fn read(&mut self) -> (f32, f32) {
        let delay = f64::from(self.time.tick());
        let feedback = self.feedback.tick();
        let mix = self.mix.tick();

        // Linear interpolation between the two samples around `write - delay`.
        let pos = self.write as f64 - delay;
        let base = pos.floor();
        let frac = (pos - base) as f32;
        let i = (base as i64).rem_euclid(self.buf.len() as i64) as usize;
        let a = self.buf[i];
        let b = self.buf[(i + 1) & self.mask];
        let echo = a + (b - a) * frac;

        self.lp += (echo - self.lp) * self.lp_coeff;
        self.lp = flush_denormal(self.lp);
        (echo * mix, self.lp * feedback)
    }

    /// Puts the next sample into the line, with what comes back from it.
    #[inline]
    fn write(&mut self, x: f32, fed_back: f32) {
        self.buf[self.write] = flush_denormal(x * self.fade_in.tick() + fed_back);
        self.write = (self.write + 1) & self.mask;
    }
}
