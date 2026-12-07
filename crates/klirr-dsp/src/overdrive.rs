//! Overdrive pedal, after the classic green one: the clean signal plus a soft-clipped copy of
//! its mids and highs.
//!
//! The drive turns the lows up far less than the mids, so in front of a distorted amp the pedal
//! tightens the low end and pushes the mids. With the drive down and the level up it is a
//! booster.

use crate::amp::DcBlocker;
use crate::oversample::{self, FACTOR, Oversampler4x};
use crate::shaper::AdaaTanh;
use crate::smooth::Smoothed;
use crate::util::{db_to_gain, flush_denormal, one_pole_coeff};

/// Below this, the drive works less and less (by 6 dB per octave).
const CLIP_ABOVE_HZ: f32 = 720.0;
/// The level that the clipped signal does not exceed.
const CLIP_LEVEL: f32 = 0.25;
/// Gain in front of the clipper at full drive, in dB; none at 0.
const MAX_DRIVE_DB: f32 = 40.0;
/// How much quieter full drive is made, in dB, so that the knob changes the sound more than the
/// loudness.
const DRIVE_MAKEUP_DB: f32 = -9.0;
/// Cutoff of the tone control's low-pass at 0 and at 1.
const TONE_HZ: (f32, f32) = (700.0, 7000.0);
const SMOOTH_MS: f32 = 20.0;

/// The overdrive pedal.
#[derive(Clone, Debug)]
pub struct Overdrive {
    sample_rate: f32,
    oversampler: Oversampler4x,
    /// What is taken off in front of the clipper, and the coefficient of the low-pass that
    /// finds it, at the oversampled rate.
    lows: f32,
    lows_coeff: f32,
    clipper: AdaaTanh,
    dc: DcBlocker,
    tone: f32,
    tone_coeff: Smoothed,
    drive: Smoothed,
    level: Smoothed,
}

/// Time constant of a one-pole filter at `freq`.
fn time_ms(freq: f32) -> f32 {
    1000.0 / (std::f32::consts::TAU * freq)
}

impl Overdrive {
    /// Latency in samples (the oversampling filters).
    pub const LATENCY: usize = oversample::LATENCY;

    /// Creates the pedal with the drive and tone halfway up.
    pub fn new(sample_rate: f32) -> Self {
        let smoothed = |v| Smoothed::new(v, SMOOTH_MS, sample_rate);
        let mut pedal = Self {
            sample_rate,
            oversampler: Oversampler4x::new(),
            lows: 0.0,
            lows_coeff: one_pole_coeff(time_ms(CLIP_ABOVE_HZ), sample_rate * FACTOR as f32),
            clipper: AdaaTanh::new(),
            dc: DcBlocker::new(sample_rate),
            tone: 0.0,
            tone_coeff: smoothed(1.0),
            drive: smoothed(1.0),
            level: smoothed(1.0),
        };
        pedal.set(0.5, 0.5, 0.0);
        pedal.reset();
        pedal
    }

    /// Sets drive and tone (each 0 – 1) and the level in dB.
    pub fn set(&mut self, drive: f32, tone: f32, level_db: f32) {
        let drive = drive.clamp(0.0, 1.0);
        self.drive.set_target(db_to_gain(drive * MAX_DRIVE_DB));
        let (dark, bright) = TONE_HZ;
        let cutoff = dark * (bright / dark).powf(tone.clamp(0.0, 1.0));
        self.tone_coeff
            .set_target(one_pole_coeff(time_ms(cutoff), self.sample_rate));
        self.level
            .set_target(db_to_gain(level_db + drive * DRIVE_MAKEUP_DB));
    }

    /// Clears the state and jumps to the targets.
    pub fn reset(&mut self) {
        self.oversampler.reset();
        self.lows = 0.0;
        self.clipper.reset();
        self.dc.reset();
        self.tone = 0.0;
        for s in [&mut self.tone_coeff, &mut self.drive, &mut self.level] {
            let t = s.target();
            s.set_immediate(t);
        }
    }

    /// Processes one sample.
    #[inline]
    pub fn process(&mut self, x: f32) -> f32 {
        let drive = self.drive.tick() / CLIP_LEVEL;
        let mut block = self.oversampler.upsample(x);
        for v in &mut block {
            self.lows += (*v - self.lows) * self.lows_coeff;
            *v += CLIP_LEVEL * self.clipper.process((*v - self.lows) * drive);
        }
        self.lows = flush_denormal(self.lows);
        let y = self.dc.process(self.oversampler.downsample(block));
        self.tone = flush_denormal(self.tone + (y - self.tone) * self.tone_coeff.tick());
        self.tone * self.level.tick()
    }
}
