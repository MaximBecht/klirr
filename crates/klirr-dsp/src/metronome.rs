//! A metronome: short clicks in time, to mix into the output.
//!
//! It counts in beats and runs with the audio, sample by sample, so it neither drifts nor waits for
//! the UI. A change of the tempo or the bar takes effect at once and keeps the place in the bar.

use crate::smooth::Smoothed;

/// The slowest and the fastest tempo, in beats per minute.
pub const MIN_BPM: f32 = 30.0;
/// See [`MIN_BPM`].
pub const MAX_BPM: f32 = 300.0;
/// The most beats in a bar.
pub const MAX_BEATS: u8 = 12;
/// The most clicks to a beat.
pub const MAX_CLICKS: u8 = 4;

/// Peak of the loudest click at full level: −6 dBFS, as it comes on top of the amp.
const PEAK: f32 = 0.5;
/// Time in which a click falls to 37 %, in seconds.
const DECAY_S: f32 = 0.012;
/// Quieter than this, a click is over.
const SILENCE: f32 = 1e-5;

/// What a metronome plays.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rhythm {
    /// Beats per minute.
    pub bpm: f32,
    /// Beats in a bar. The first is accented, if there is more than one.
    pub beats: u8,
    /// Clicks to a beat: 2 for eighths, 3 for triplets, 4 for sixteenths. The ones between the beats
    /// are quieter.
    pub clicks: u8,
    /// How loud it is, 0..1.
    pub level: f32,
}

impl Default for Rhythm {
    fn default() -> Self {
        Self {
            bpm: 120.0,
            beats: 4,
            clicks: 1,
            level: 0.5,
        }
    }
}

impl Rhythm {
    /// This, with every value in its range; one that is not a number becomes the default.
    fn sanitised(self) -> Self {
        let usual = Self::default();
        let or = |v: f32, d: f32| if v.is_finite() { v } else { d };
        Self {
            bpm: or(self.bpm, usual.bpm).clamp(MIN_BPM, MAX_BPM),
            beats: self.beats.clamp(1, MAX_BEATS),
            clicks: self.clicks.clamp(1, MAX_CLICKS),
            level: or(self.level, usual.level).clamp(0.0, 1.0),
        }
    }
}

/// How a click sounds: its frequency in Hz, and how loud it is.
const ACCENT: (f32, f32) = (1760.0, 1.0);
const BEAT: (f32, f32) = (1175.0, 0.7);
const BETWEEN: (f32, f32) = (880.0, 0.35);

/// The metronome. Real-time safe: no allocation, no locks.
#[derive(Debug)]
pub struct Metronome {
    sample_rate: f32,
    on: bool,
    rhythm: Rhythm,
    /// Beats since the start of the bar.
    at: f64,
    /// The click that was played last, counted from the start of the bar; None if the next one is
    /// due.
    last: Option<u32>,
    level: Smoothed,
    /// The click that sounds: its place in the cycle (0..1), its step per sample and its loudness.
    phase: f32,
    step: f32,
    loudness: f32,
    decay: f32,
}

impl Metronome {
    /// A metronome for `sample_rate`, switched off.
    pub fn new(sample_rate: f32) -> Self {
        let rhythm = Rhythm::default();
        Self {
            sample_rate,
            on: false,
            rhythm,
            at: 0.0,
            last: None,
            level: Smoothed::new(rhythm.level, 10.0, sample_rate),
            phase: 0.0,
            step: 0.0,
            loudness: 0.0,
            decay: (-1.0 / (DECAY_S * sample_rate)).exp(),
        }
    }

    /// Starts it at the first beat of a bar, changes what it plays, or stops it (the last click rings
    /// out). Values are clamped to their ranges.
    pub fn set(&mut self, on: bool, rhythm: Rhythm) {
        self.rhythm = rhythm.sanitised();
        self.level.set_target(self.rhythm.level);
        if on && !self.on {
            self.at = 0.0;
            self.last = None;
            self.level.set_immediate(self.rhythm.level);
        }
        self.on = on;
        self.at %= f64::from(self.rhythm.beats);
        // The one it is at now, counted anew: it has been played.
        if self.last.is_some() {
            self.last = Some(self.click());
        }
    }

    /// Where in the bar it is, in beats: 1 on the first beat, 2.5 halfway between the second and the
    /// third. None while it is off.
    pub fn beat(&self) -> Option<f32> {
        self.on.then_some(self.at as f32 + 1.0)
    }

    fn click(&self) -> u32 {
        (self.at * f64::from(self.rhythm.clicks)) as u32
    }

    /// The next sample.
    #[inline]
    pub fn tick(&mut self) -> f32 {
        if self.on {
            let click = self.click();
            if self.last != Some(click) {
                self.last = Some(click);
                self.strike(click);
            }
            self.at += f64::from(self.rhythm.bpm) / (60.0 * f64::from(self.sample_rate));
            if self.at >= f64::from(self.rhythm.beats) {
                self.at -= f64::from(self.rhythm.beats);
                self.last = None;
            }
        }
        let level = self.level.tick();
        if self.loudness < SILENCE {
            return 0.0;
        }
        let y = (self.phase * std::f32::consts::TAU).sin() * self.loudness * level * PEAK;
        self.phase = (self.phase + self.step).fract();
        self.loudness *= self.decay;
        y
    }

    /// Starts a click. It begins at zero, so it does not crack.
    fn strike(&mut self, click: u32) {
        let (hz, loudness) = if click % u32::from(self.rhythm.clicks) != 0 {
            BETWEEN
        } else if click == 0 && self.rhythm.beats > 1 {
            ACCENT
        } else {
            BEAT
        };
        self.phase = 0.0;
        self.step = hz / self.sample_rate;
        self.loudness = loudness;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SR: f32 = 48_000.0;

    fn rhythm(bpm: f32, beats: u8, clicks: u8) -> Rhythm {
        Rhythm {
            bpm,
            beats,
            clicks,
            level: 1.0,
        }
    }

    /// The next `n` samples.
    fn run(m: &mut Metronome, n: usize) -> Vec<f32> {
        (0..n).map(|_| m.tick()).collect()
    }

    /// Where clicks begin, and how loud each one gets.
    fn clicks(signal: &[f32]) -> Vec<(usize, f32)> {
        const QUIET: usize = 480;
        let mut out: Vec<(usize, f32)> = Vec::new();
        let mut last = None;
        for (i, y) in signal.iter().map(|y| y.abs()).enumerate() {
            if y < 0.02 {
                continue;
            }
            if last.is_none_or(|l| i - l > QUIET) {
                out.push((i, 0.0));
            }
            last = Some(i);
            if let Some((_, peak)) = out.last_mut() {
                *peak = peak.max(y);
            }
        }
        out
    }

    #[test]
    fn is_silent_until_it_is_switched_on() {
        let mut m = Metronome::new(SR);
        assert!(run(&mut m, 48_000).iter().all(|&y| y == 0.0));
        assert_eq!(m.beat(), None);
    }

    #[test]
    fn clicks_in_time_with_an_accent_on_the_first_beat() {
        let mut m = Metronome::new(SR);
        m.set(true, rhythm(120.0, 4, 1));
        let found = clicks(&run(&mut m, 48_000 * 4));
        assert_eq!(found.len(), 8);
        for (i, &(at, peak)) in found.iter().enumerate() {
            let due = i * 24_000;
            assert!(at >= due && at - due < 8, "click {i} at {at}");
            let loud = if i % 4 == 0 { 0.4 } else { 0.27 };
            assert!((peak - loud).abs() < 0.1, "click {i} has a peak of {peak}");
        }
        assert!(found[0].1 > 1.2 * found[1].1);
    }

    #[test]
    fn does_not_drift_at_an_uneven_tempo() {
        let mut m = Metronome::new(44_100.0);
        m.set(true, rhythm(133.0, 3, 1));
        let mut beats = 0;
        let mut before = None;
        // Ten minutes and a bit, to end between two beats: 1330 went by, and one began.
        for i in 0..44_100 * 600 + 4_410 {
            m.tick();
            let beat = m.at as u8;
            if before != Some(beat) {
                before = Some(beat);
                let due = f64::from(beats) * 60.0 / 133.0 * 44_100.0;
                assert!((f64::from(i) - due).abs() < 2.0, "beat {beats} at {i}");
                beats += 1;
            }
        }
        assert_eq!(beats, 1331);
    }

    #[test]
    fn divides_beats_with_quieter_clicks() {
        for n in 2..=MAX_CLICKS {
            let mut m = Metronome::new(SR);
            m.set(true, rhythm(60.0, 2, n));
            let found = clicks(&run(&mut m, 96_000));
            assert_eq!(found.len(), 2 * usize::from(n));
            assert!(found[1].1 < 0.7 * found[usize::from(n)].1);
        }
    }

    #[test]
    fn a_bar_of_one_beat_has_no_accent() {
        let mut m = Metronome::new(SR);
        m.set(true, rhythm(120.0, 1, 1));
        let found = clicks(&run(&mut m, 96_000));
        assert_eq!(found.len(), 4);
        assert!(found.iter().all(|c| (c.1 - found[0].1).abs() < 0.01));
    }

    #[test]
    fn a_change_keeps_the_place_in_the_bar_and_adds_no_click() {
        let mut m = Metronome::new(SR);
        m.set(true, rhythm(60.0, 4, 1));
        run(&mut m, 48_000 * 2 + 30_000); // 2.625 beats in
        assert!(m.beat().is_some_and(|b| (b - 3.625).abs() < 1e-3));
        m.set(true, rhythm(120.0, 4, 2));
        assert!(m.beat().is_some_and(|b| (b - 3.625).abs() < 1e-3));
        // The rest of the beat, 0.375 of it, now goes by twice as fast.
        let found = clicks(&run(&mut m, 24_000));
        assert_eq!(found.len(), 2);
        assert!(found[0].0.abs_diff(9_000) < 8, "{}", found[0].0);
        // A shorter bar.
        m.set(true, rhythm(120.0, 2, 1));
        assert!(m.beat().is_some_and(|b| b < 3.0));
    }

    #[test]
    fn starts_at_the_first_beat_and_rings_out_when_it_stops() {
        let mut m = Metronome::new(SR);
        m.set(true, rhythm(120.0, 4, 1));
        run(&mut m, 60_000);
        run(&mut m, 12_100); // just after the fourth beat
        m.set(false, rhythm(120.0, 4, 1));
        assert_eq!(m.beat(), None);
        assert!(run(&mut m, 480).iter().any(|&y| y != 0.0), "rings out");
        run(&mut m, 48_000);
        assert!(run(&mut m, 48_000).iter().all(|&y| y == 0.0));
        m.set(true, rhythm(120.0, 4, 1));
        assert_eq!(m.beat(), Some(1.0));
        assert!(clicks(&run(&mut m, 1000))[0].0 < 8);
    }

    #[test]
    fn takes_no_nonsense() {
        let mut m = Metronome::new(SR);
        for bad in [f32::NAN, f32::INFINITY, -1.0, 0.0, 1e9] {
            m.set(
                true,
                Rhythm {
                    bpm: bad,
                    beats: 0,
                    clicks: 200,
                    level: bad,
                },
            );
            assert!(run(&mut m, 48_000).iter().all(|y| y.abs() <= PEAK));
        }
    }
}
