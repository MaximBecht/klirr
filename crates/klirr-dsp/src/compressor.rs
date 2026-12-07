//! Compressor pedal: evens out the playing and lets notes sustain.
//!
//! One knob, `sustain`, sets how far down the compression reaches. What it takes away from a
//! note of medium level it gives back as make-up gain, so more sustain does not mean quieter:
//! loud notes come down, quiet ones and the tails of notes come up.

use crate::smooth::Smoothed;
use crate::util::{db_to_gain, flush_denormal, gain_to_db, one_pole_coeff};

/// The threshold at sustain 0 and at 1, in dBFS.
const THRESHOLD_DB: (f32, f32) = (-12.0, -42.0);
/// What is this loud comes out as loud as it went in, in dBFS (if it is compressed at all).
const REFERENCE_DB: f32 = -18.0;
/// What the compression takes away of each dB above the threshold: a ratio of 4:1.
const SLOPE: f32 = 0.75;
/// Around the threshold the compression sets in gradually, over this range.
const KNEE_DB: f32 = 10.0;
const RELEASE_MS: f32 = 150.0;
const SMOOTH_MS: f32 = 20.0;

/// The compressor pedal, for one or more channels that are turned down together.
#[derive(Clone, Debug)]
pub struct Compressor {
    sample_rate: f32,
    threshold_db: Smoothed,
    mix: Smoothed,
    level: Smoothed,
    attack: f32,
    release: f32,
    /// How far the signal is to be turned down, in dB: rises at once, falls with the release.
    held_db: f32,
    /// How far it is turned down: follows with the attack.
    reduction_db: f32,
}

/// How far to turn down what is `over_db` above the threshold, in dB.
fn curve(over_db: f32) -> f32 {
    let knee = (over_db + KNEE_DB / 2.0).clamp(0.0, KNEE_DB);
    SLOPE * (knee * knee / (2.0 * KNEE_DB) + (over_db - KNEE_DB / 2.0).max(0.0))
}

impl Compressor {
    /// Creates the compressor with the sustain halfway up.
    pub fn new(sample_rate: f32) -> Self {
        let smoothed = |v| Smoothed::new(v, SMOOTH_MS, sample_rate);
        let mut pedal = Self {
            sample_rate,
            threshold_db: smoothed(0.0),
            mix: smoothed(1.0),
            level: smoothed(1.0),
            attack: 1.0,
            release: one_pole_coeff(RELEASE_MS, sample_rate),
            held_db: 0.0,
            reduction_db: 0.0,
        };
        pedal.set(0.5, 5.0, 1.0, 0.0);
        pedal.reset();
        pedal
    }

    /// Sets sustain (0 – 1), attack (ms; a slower one lets more of the pick through), mix
    /// (0 = not compressed, 1 = compressed only) and the level in dB.
    pub fn set(&mut self, sustain: f32, attack_ms: f32, mix: f32, level_db: f32) {
        let (low, high) = THRESHOLD_DB;
        let threshold_db = low + (high - low) * sustain.clamp(0.0, 1.0);
        self.threshold_db.set_target(threshold_db);
        self.attack = one_pole_coeff(attack_ms.max(0.1), self.sample_rate);
        self.mix.set_target(mix.clamp(0.0, 1.0));
        self.level.set_target(db_to_gain(level_db));
    }

    /// Clears the state and jumps to the targets.
    pub fn reset(&mut self) {
        self.held_db = 0.0;
        self.reduction_db = 0.0;
        for s in [&mut self.threshold_db, &mut self.mix, &mut self.level] {
            let t = s.target();
            s.set_immediate(t);
        }
    }

    /// Processes one sample of each channel. The loudest one sets the gain of all, so a stereo
    /// image stays put.
    #[inline]
    pub fn process<const N: usize>(&mut self, x: [f32; N]) -> [f32; N] {
        let threshold_db = self.threshold_db.tick();
        let level_db = gain_to_db(x.iter().fold(0.0, |m, v| m.max(v.abs())));
        let wanted = curve(level_db - threshold_db);
        // Releasing before the attack smooths things keeps the gain from following each swing
        // of a low note, which would distort it.
        let released = self.held_db + (wanted - self.held_db) * self.release;
        self.held_db = flush_denormal(wanted.max(released));
        self.reduction_db += (self.held_db - self.reduction_db) * self.attack;
        self.reduction_db = flush_denormal(self.reduction_db);

        let makeup_db = curve(REFERENCE_DB - threshold_db);
        let compressed = db_to_gain(makeup_db - self.reduction_db);
        let mix = self.mix.tick();
        let gain = (1.0 - mix + mix * compressed) * self.level.tick();
        x.map(|v| v * gain)
    }
}
