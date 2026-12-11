//! Phaser pedal: the signal and a copy of it whose phase is turned, by more the higher the
//! frequency. Where the two are opposed they cancel out: two notches, which sweep up and down.

use std::f32::consts::{FRAC_PI_2, PI, TAU};

use crate::lfo::Lfo;
use crate::smooth::Smoothed;
use crate::util::flush_denormal;

/// How many all-pass filters turn the copy's phase. Every two of them make a notch.
const STAGES: usize = 4;
/// Their frequency in the middle of the sweep. The notches are 1.3 octaves below and above it,
/// with a peak in between.
const CENTRE_HZ: f32 = 700.0;
/// How far full depth sweeps either way from there.
const MAX_SWEEP_OCTAVES: f32 = 2.0;
/// The feedback with the knob all the way up.
const MAX_FEEDBACK: f32 = 0.75;
/// How far the sweeps of neighbouring channels are apart, in cycles.
const SPREAD: f32 = 0.25;
const SWEEP_SMOOTH_MS: f32 = 100.0;
const LEVEL_SMOOTH_MS: f32 = 20.0;

/// All-pass filters in a row, with feedback around them.
///
/// With `A` for the row, this is `(A − f) / (1 − f·A)`: again an all-pass, with the same notches
/// and peaks, so however high the feedback, it only makes the peaks sharper and cannot run away.
#[derive(Clone, Copy, Debug)]
struct Phase {
    stages: [f32; STAGES],
}

impl Phase {
    const SILENT: Self = Self {
        stages: [0.0; STAGES],
    };

    /// Processes one sample. `g` is `tan(π · frequency / sample rate)`.
    #[inline]
    fn process(&mut self, x: f32, g: f32, feedback: f32) -> f32 {
        // Each stage gives back `direct` times what goes in, and `stored` times its state.
        let direct = (g - 1.0) / (g + 1.0);
        let stored = 1.0 - direct;
        // What goes in depends on what comes out, at once: a delay in the loop would move the
        // notches. So solve for it.
        let rest = self.stages.iter().fold(0.0, |y, s| y * direct + s * stored);
        let through = direct.powi(STAGES as i32);
        let input = (x + feedback * rest) / (1.0 - feedback * through);
        let mut y = input;
        for s in &mut self.stages {
            let out = y * direct + *s * stored;
            // The low-pass inside the all-pass is the mean of its input and output.
            *s = flush_denormal(y + out - *s);
            y = out;
        }
        y - feedback * input
    }
}

/// The phaser pedal, for one or more channels. Their notches sweep one after the other, which
/// makes a stereo phaser wide.
#[derive(Clone, Debug)]
pub struct Phaser {
    sample_rate: f32,
    phases: Vec<Phase>,
    lfo: Lfo,
    /// In octaves.
    sweep: Smoothed,
    feedback: Smoothed,
    dry: Smoothed,
    wet: Smoothed,
}

impl Phaser {
    /// Creates the phaser. Allocates.
    pub fn new(channels: usize, sample_rate: f32) -> Self {
        let mut pedal = Self {
            sample_rate,
            phases: vec![Phase::SILENT; channels],
            lfo: Lfo::new(0.4, sample_rate),
            sweep: Smoothed::new(0.0, SWEEP_SMOOTH_MS, sample_rate),
            feedback: Smoothed::new(0.0, LEVEL_SMOOTH_MS, sample_rate),
            dry: Smoothed::new(1.0, LEVEL_SMOOTH_MS, sample_rate),
            wet: Smoothed::new(0.0, LEVEL_SMOOTH_MS, sample_rate),
        };
        pedal.set(0.4, 0.7, 0.3, 0.5);
        pedal.reset();
        pedal
    }

    /// Sets the rate in Hz, depth, feedback (each 0 – 1) and mix (0 = signal only, 0.5 = deepest
    /// notches, 1 = copy only: a vibrato).
    pub fn set(&mut self, rate_hz: f32, depth: f32, feedback: f32, mix: f32) {
        self.lfo.set_rate_hz(rate_hz.max(0.0));
        self.sweep
            .set_target(depth.clamp(0.0, 1.0) * MAX_SWEEP_OCTAVES);
        let feedback = feedback.clamp(0.0, 1.0) * MAX_FEEDBACK;
        self.feedback.set_target(feedback);
        let mix = mix.clamp(0.0, 1.0) * FRAC_PI_2;
        let (wet, dry) = mix.sin_cos();
        // Sharper peaks leave less between them: make up for what is lost on average.
        let makeup = 1.0 / (1.0 - 2.0 * dry * wet * feedback).sqrt();
        self.dry.set_target(dry * makeup);
        self.wet.set_target(wet * makeup);
    }

    /// Clears the filters, starts a sweep and jumps to the targets.
    pub fn reset(&mut self) {
        self.phases.fill(Phase::SILENT);
        self.lfo.reset();
        for s in [
            &mut self.sweep,
            &mut self.feedback,
            &mut self.dry,
            &mut self.wet,
        ] {
            let t = s.target();
            s.set_immediate(t);
        }
    }

    /// Processes one sample of each channel (as many as it was created for).
    #[inline]
    pub fn process<const N: usize>(&mut self, mut x: [f32; N]) -> [f32; N] {
        let mut cycle = self.lfo.tick();
        let sweep = self.sweep.tick();
        let feedback = self.feedback.tick();
        let (dry, wet) = (self.dry.tick(), self.wet.tick());
        for (v, phase) in x.iter_mut().zip(&mut self.phases) {
            let hz = CENTRE_HZ * (sweep * (TAU * cycle).sin()).exp2();
            let g = (PI * (hz / self.sample_rate).min(0.45)).tan();
            *v = *v * dry + phase.process(*v, g, feedback) * wet;
            cycle += SPREAD;
        }
        x
    }
}
