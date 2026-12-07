//! Chorus pedal: the signal and a copy of it that drifts a little in time, and so in pitch, as
//! if two guitars played. The copy alone is a vibrato.

use std::f32::consts::{FRAC_PI_2, TAU};

use crate::lfo::Lfo;
use crate::smooth::Smoothed;
use crate::util::flush_denormal;

/// How late the copy is in the middle of its swing.
const CENTRE_MS: f32 = 5.0;
/// Furthest it swings either way from there, however slowly.
const MAX_SWING_MS: f32 = 4.0;
/// Furthest it bends the pitch either way, however fast (0.05 = 5 %, a bit under a semitone).
const MAX_BEND: f32 = 0.05;
/// How far the swings of neighbouring channels are apart, in cycles.
const SPREAD: f32 = 0.25;
const SWING_SMOOTH_MS: f32 = 100.0;
const LEVEL_SMOOTH_MS: f32 = 20.0;
/// How long the signal takes to fade into empty delay lines.
const FADE_IN_MS: f32 = 5.0;

/// How far the copy swings at full depth, in ms. Faster swings are smaller: at the same size
/// they would bend the pitch further.
fn swing_ms(rate_hz: f32) -> f32 {
    let by_pitch = MAX_BEND / (TAU * rate_hz) * 1000.0;
    1.0 / (1.0 / MAX_SWING_MS + 1.0 / by_pitch)
}

/// A short delay line, read between its samples.
#[derive(Clone, Debug)]
struct Line {
    buf: Vec<f32>,
    newest: usize,
}

impl Line {
    fn new(max_samples: f32) -> Self {
        let len = (max_samples as usize + 4).next_power_of_two();
        Self {
            buf: vec![0.0; len],
            newest: 0,
        }
    }

    #[inline]
    fn write(&mut self, x: f32) {
        self.newest = (self.newest + 1) & (self.buf.len() - 1);
        self.buf[self.newest] = flush_denormal(x);
    }

    /// The signal `delay` samples ago (at least 1), through a cubic (Hermite) curve: a straight
    /// line between samples would dull the highs, and more so half way between them, which is
    /// heard as a flutter when the delay moves.
    #[inline]
    fn read(&self, delay: f32) -> f32 {
        let whole = delay.floor();
        let t = delay - whole;
        let whole = whole as usize;
        let ago = |n: usize| self.buf[self.newest.wrapping_sub(n) & (self.buf.len() - 1)];
        let (a, b, c, d) = (ago(whole - 1), ago(whole), ago(whole + 1), ago(whole + 2));
        let c1 = 0.5 * (c - a);
        let c2 = a - 2.5 * b + 2.0 * c - 0.5 * d;
        let c3 = 0.5 * (d - a) + 1.5 * (b - c);
        ((c3 * t + c2) * t + c1) * t + b
    }
}

/// The chorus pedal, for one or more channels. Their copies drift one after the other, which
/// makes a stereo chorus wide.
#[derive(Clone, Debug)]
pub struct Chorus {
    samples_per_ms: f32,
    lines: Vec<Line>,
    /// How far the signal has faded into the lines since a reset (0 – 1). Without the fade, the
    /// copy would start in the middle of a wave when the pedal is engaged: a click.
    fade_in: f32,
    fade_step: f32,
    lfo: Lfo,
    /// In samples.
    swing: Smoothed,
    dry: Smoothed,
    wet: Smoothed,
}

impl Chorus {
    /// Creates the chorus. Allocates its delay lines.
    pub fn new(channels: usize, sample_rate: f32) -> Self {
        let samples_per_ms = sample_rate / 1000.0;
        let longest = (CENTRE_MS + MAX_SWING_MS) * samples_per_ms;
        let mut pedal = Self {
            samples_per_ms,
            lines: vec![Line::new(longest); channels],
            fade_in: 0.0,
            fade_step: 1.0 / (FADE_IN_MS * samples_per_ms),
            lfo: Lfo::new(1.0, sample_rate),
            swing: Smoothed::new(0.0, SWING_SMOOTH_MS, sample_rate),
            dry: Smoothed::new(1.0, LEVEL_SMOOTH_MS, sample_rate),
            wet: Smoothed::new(0.0, LEVEL_SMOOTH_MS, sample_rate),
        };
        pedal.set(0.8, 0.5, 0.5);
        pedal.reset();
        pedal
    }

    /// Sets the rate in Hz, depth (0 – 1) and mix (0 = signal only, 1 = copy only: vibrato).
    pub fn set(&mut self, rate_hz: f32, depth: f32, mix: f32) {
        let rate_hz = rate_hz.max(0.01);
        self.lfo.set_rate_hz(rate_hz);
        let swing_ms = swing_ms(rate_hz) * depth.clamp(0.0, 1.0);
        self.swing.set_target(swing_ms * self.samples_per_ms);
        // Equally loud all the way round.
        let mix = mix.clamp(0.0, 1.0) * FRAC_PI_2;
        self.dry.set_target(mix.cos());
        self.wet.set_target(mix.sin());
    }

    /// Clears the delay lines, starts a swing and jumps to the targets.
    pub fn reset(&mut self) {
        for line in &mut self.lines {
            line.buf.fill(0.0);
        }
        self.fade_in = 0.0;
        self.lfo.reset();
        for s in [&mut self.swing, &mut self.dry, &mut self.wet] {
            let t = s.target();
            s.set_immediate(t);
        }
    }

    /// Processes one sample of each channel (as many as it was created for).
    #[inline]
    pub fn process<const N: usize>(&mut self, mut x: [f32; N]) -> [f32; N] {
        let mut phase = self.lfo.tick();
        let swing = self.swing.tick();
        let (dry, wet) = (self.dry.tick(), self.wet.tick());
        let centre = CENTRE_MS * self.samples_per_ms;
        self.fade_in = (self.fade_in + self.fade_step).min(1.0);
        // Without corners, and exactly 1 in the end.
        let gain = self.fade_in * self.fade_in * (3.0 - 2.0 * self.fade_in);
        for (v, line) in x.iter_mut().zip(&mut self.lines) {
            line.write(*v * gain);
            let copy = line.read(centre + swing * (TAU * phase).sin());
            *v = *v * dry + copy * wet;
            phase += SPREAD;
        }
        x
    }
}
