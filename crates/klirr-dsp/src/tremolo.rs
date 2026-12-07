//! Tremolo pedal: turns the volume down and up again, over and over. In stereo it can take
//! turns between the sides instead (auto-pan).

use std::f32::consts::TAU;

use crate::lfo::Lfo;
use crate::smooth::Smoothed;
use crate::util::one_pole_coeff;

/// Rounds the edges of the square wave, which would click.
const EDGE_MS: f32 = 1.5;
const SMOOTH_MS: f32 = 20.0;

/// How the volume moves.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wave {
    /// Swells smoothly.
    Sine,
    /// Switches on and off.
    Square,
}

impl Wave {
    /// Maps a parameter value (rounded) to a wave.
    pub fn from_value(value: f32) -> Self {
        if value.round() >= 1.0 {
            Self::Square
        } else {
            Self::Sine
        }
    }
}

/// The tremolo pedal. It only ever turns the signal down.
#[derive(Clone, Debug)]
pub struct Tremolo {
    lfo: Lfo,
    wave: Wave,
    depth: Smoothed,
    /// 1 if both sides move together, -1 if in turns.
    other_side: Smoothed,
    /// The wave (1 = loudest, -1 = quietest) through two low-passes, and their coefficient.
    edges: [f32; 2],
    edge_coeff: f32,
}

impl Tremolo {
    /// Creates the tremolo.
    pub fn new(sample_rate: f32) -> Self {
        Self {
            lfo: Lfo::new(5.0, sample_rate),
            wave: Wave::Sine,
            depth: Smoothed::new(0.5, SMOOTH_MS, sample_rate),
            other_side: Smoothed::new(1.0, SMOOTH_MS, sample_rate),
            edges: [1.0; 2],
            edge_coeff: one_pole_coeff(EDGE_MS, sample_rate),
        }
    }

    /// Sets the rate in Hz, depth (0 – 1), wave, and whether the sides take turns.
    pub fn set(&mut self, rate_hz: f32, depth: f32, wave: Wave, auto_pan: bool) {
        self.lfo.set_rate_hz(rate_hz.max(0.0));
        self.depth.set_target(depth.clamp(0.0, 1.0));
        self.wave = wave;
        self.other_side
            .set_target(if auto_pan { -1.0 } else { 1.0 });
    }

    /// Starts at full volume and jumps to the targets.
    pub fn reset(&mut self) {
        self.lfo.reset();
        self.edges = [1.0; 2];
        for s in [&mut self.depth, &mut self.other_side] {
            let t = s.target();
            s.set_immediate(t);
        }
    }

    /// Processes one sample of each channel: left or mono first, then right.
    #[inline]
    pub fn process<const N: usize>(&mut self, mut x: [f32; N]) -> [f32; N] {
        let sine = (TAU * self.lfo.tick()).cos();
        let mut wave = match self.wave {
            Wave::Sine => sine,
            Wave::Square => 1.0_f32.copysign(sine),
        };
        for edge in &mut self.edges {
            *edge += (wave - *edge) * self.edge_coeff;
            wave = *edge;
        }
        let depth = self.depth.tick();
        let other_side = self.other_side.tick();
        for (ch, v) in x.iter_mut().enumerate() {
            let wave = if ch == 0 { wave } else { wave * other_side };
            *v *= 1.0 - depth * 0.5 * (1.0 - wave);
        }
        x
    }
}
