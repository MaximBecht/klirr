//! Low-frequency oscillator, the slow wave that moves a modulation effect.

use crate::smooth::Smoothed;

const RATE_SMOOTH_MS: f32 = 50.0;

/// The clock of a modulation effect: counts through its cycles, at a rate that glides.
#[derive(Clone, Debug)]
pub struct Lfo {
    sample_rate: f64,
    rate_hz: Smoothed,
    /// `f64`: a slow cycle moves by less per sample than `f32` can tell apart.
    phase: f64,
}

impl Lfo {
    /// Creates an oscillator at `rate_hz`.
    pub fn new(rate_hz: f32, sample_rate: f32) -> Self {
        Self {
            sample_rate: f64::from(sample_rate),
            rate_hz: Smoothed::new(rate_hz, RATE_SMOOTH_MS, sample_rate),
            phase: 0.0,
        }
    }

    /// Sets the rate in Hz.
    pub fn set_rate_hz(&mut self, rate_hz: f32) {
        self.rate_hz.set_target(rate_hz);
    }

    /// Starts a cycle and jumps to the target rate.
    pub fn reset(&mut self) {
        let t = self.rate_hz.target();
        self.rate_hz.set_immediate(t);
        self.phase = 0.0;
    }

    /// Where in its cycle the oscillator is (0 to below 1); then advances one sample.
    #[inline]
    pub fn tick(&mut self) -> f32 {
        let phase = self.phase;
        self.phase = (phase + f64::from(self.rate_hz.tick()) / self.sample_rate).fract();
        phase as f32
    }
}
