//! Fuzz pedal: two clippers in a row turn a note almost into a square wave, which hardly gets
//! quieter as the note rings out.
//!
//! Unlike the overdrive it keeps the lows, and none of the clean signal. The clippers are a
//! little uneven, and the tone control goes from woolly lows to cutting highs, with the mids
//! scooped out in between.

use crate::amp::DcBlocker;
use crate::oversample::{self, FACTOR, Oversampler4x};
use crate::shaper::{AdaaTanh, curve_value};
use crate::smooth::Smoothed;
use crate::util::{db_to_gain, flush_denormal, one_pole_coeff};

/// Gain in front of the first clipper with the fuzz down and all the way up, in dB.
const FUZZ_DB: (f32, f32) = (12.0, 44.0);
/// Gain between the clippers.
const SECOND_GAIN: f32 = 10.0;
/// What shifts the wave in the first clipper, so that it clips one side of it before the other.
const BIAS: f32 = 0.4;
/// The highs above this are rounded off in front of each clipper, which keeps it from fizzing.
const ROUND_HZ: f32 = 4500.0;
/// Cutoff of the tone control's low-pass and of its high-pass.
const TONE_HZ: (f32, f32) = (400.0, 1800.0);
/// Output level in dB with the fuzz down and all the way up, for about the loudness of the
/// guitar.
const OUTPUT_DB: (f32, f32) = (-14.0, -16.0);
const SMOOTH_MS: f32 = 20.0;

/// A one-pole low-pass.
#[derive(Clone, Copy, Debug)]
struct LowPass {
    state: f32,
    coeff: f32,
}

impl LowPass {
    fn new(freq: f32, sample_rate: f32) -> Self {
        let time_ms = 1000.0 / (std::f32::consts::TAU * freq);
        Self {
            state: 0.0,
            coeff: one_pole_coeff(time_ms, sample_rate),
        }
    }

    #[inline]
    fn process(&mut self, x: f32) -> f32 {
        self.state = flush_denormal(self.state + (x - self.state) * self.coeff);
        self.state
    }
}

/// The fuzz pedal.
#[derive(Clone, Debug)]
pub struct Fuzz {
    oversampler: Oversampler4x,
    /// In front of each clipper, at the oversampled rate.
    round: [LowPass; 2],
    clippers: [AdaaTanh; 2],
    /// What the first clipper makes of the [`BIAS`] alone.
    offset: f32,
    /// Between the clippers, at the oversampled rate, and behind them.
    dc: [DcBlocker; 2],
    /// For the lows, and for what is taken off the highs.
    tone_filters: [LowPass; 2],
    fuzz: Smoothed,
    tone: Smoothed,
    level: Smoothed,
}

impl Fuzz {
    /// Latency in samples (the oversampling filters).
    pub const LATENCY: usize = oversample::LATENCY;

    /// Creates the pedal with the fuzz and tone halfway up.
    pub fn new(sample_rate: f32) -> Self {
        let smoothed = |v| Smoothed::new(v, SMOOTH_MS, sample_rate);
        let fast = sample_rate * FACTOR as f32;
        let (low, high) = TONE_HZ;
        let mut pedal = Self {
            oversampler: Oversampler4x::new(),
            round: [LowPass::new(ROUND_HZ, fast); 2],
            clippers: [AdaaTanh::at_rest(BIAS), AdaaTanh::new()],
            offset: curve_value(BIAS),
            dc: [DcBlocker::new(fast), DcBlocker::new(sample_rate)],
            tone_filters: [low, high].map(|f| LowPass::new(f, sample_rate)),
            fuzz: smoothed(1.0),
            tone: smoothed(0.5),
            level: smoothed(1.0),
        };
        pedal.set(0.5, 0.5, 0.0);
        pedal.reset();
        pedal
    }

    /// Sets fuzz and tone (each 0 – 1) and the level in dB.
    pub fn set(&mut self, fuzz: f32, tone: f32, level_db: f32) {
        let fuzz = fuzz.clamp(0.0, 1.0);
        let turned = |(down, up): (f32, f32)| down + (up - down) * fuzz;
        self.fuzz.set_target(db_to_gain(turned(FUZZ_DB)));
        self.tone.set_target(tone.clamp(0.0, 1.0));
        self.level
            .set_target(db_to_gain(level_db + turned(OUTPUT_DB)));
    }

    /// Clears the state and jumps to the targets.
    pub fn reset(&mut self) {
        self.oversampler.reset();
        self.clippers.iter_mut().for_each(AdaaTanh::reset);
        self.dc.iter_mut().for_each(DcBlocker::reset);
        for f in self.round.iter_mut().chain(&mut self.tone_filters) {
            f.state = 0.0;
        }
        for s in [&mut self.fuzz, &mut self.tone, &mut self.level] {
            let t = s.target();
            s.set_immediate(t);
        }
    }

    /// Processes one sample.
    #[inline]
    pub fn process(&mut self, x: f32) -> f32 {
        let mut block = self.oversampler.upsample(x * self.fuzz.tick());
        for v in &mut block {
            let y = self.round[0].process(*v);
            let y = self.clippers[0].process(y + BIAS) - self.offset;
            let y = self.round[1].process(self.dc[0].process(y));
            *v = self.clippers[1].process(y * SECOND_GAIN);
        }
        let y = self.dc[1].process(self.oversampler.downsample(block));
        let lows = self.tone_filters[0].process(y);
        let highs = y - self.tone_filters[1].process(y);
        (lows + (highs - lows) * self.tone.tick()) * self.level.tick()
    }
}
