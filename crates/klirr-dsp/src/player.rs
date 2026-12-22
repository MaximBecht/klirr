//! Plays a recording: a sound file, once or round and round.
//!
//! A [`Recording`] holds the samples and is shared; a [`Tape`] is one player's view of it, ready
//! for the player's sample rate. The [`Player`] is the machine it goes into. Making the first two
//! allocates; everything the player does is real-time safe.

use std::sync::Arc;

use crate::resample::Reader;
use crate::smooth::Smoothed;

/// How fast it comes in, in ms: short enough to leave a pick's attack alone.
const FADE_IN_MS: f32 = 1.0;
/// How fast it goes when stopped, or at the end of a recording that breaks off.
const FADE_OUT_MS: f32 = 10.0;
const LEVEL_SMOOTH_MS: f32 = 20.0;
/// The sample rates a recording may have, in Hz.
const RATES: std::ops::RangeInclusive<u32> = 8000..=384_000;

/// Why samples are no usable recording.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RecordingError {
    /// There are no samples.
    Empty,
    /// It has neither one nor two channels, or they are not equally long.
    Channels,
    /// It contains NaN or infinite values.
    NotFinite,
    /// The sample rate is out of range.
    InvalidSampleRate,
}

impl std::fmt::Display for RecordingError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Empty => "the recording is empty",
            Self::Channels => "the recording is neither mono nor stereo",
            Self::NotFinite => "the recording contains invalid samples",
            Self::InvalidSampleRate => "the recording's sample rate is not supported",
        })
    }
}

impl std::error::Error for RecordingError {}

/// The samples of a recording, mono or stereo.
pub struct Recording {
    left: Vec<f32>,
    /// None in mono.
    right: Option<Vec<f32>>,
    rate: u32,
}

impl std::fmt::Debug for Recording {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Recording")
            .field("frames", &self.left.len())
            .field("stereo", &self.right.is_some())
            .field("rate", &self.rate)
            .finish()
    }
}

impl Recording {
    /// A recording of `samples`, which holds `channels` channels one after the other.
    ///
    /// # Errors
    ///
    /// If that cannot be played.
    pub fn new(
        mut samples: Vec<f32>,
        channels: usize,
        sample_rate: f32,
    ) -> Result<Self, RecordingError> {
        if !matches!(channels, 1 | 2) || samples.len() % channels != 0 {
            return Err(RecordingError::Channels);
        }
        if samples.is_empty() {
            return Err(RecordingError::Empty);
        }
        let rate = sample_rate.round() as u32;
        if !RATES.contains(&rate) {
            return Err(RecordingError::InvalidSampleRate);
        }
        if !samples.iter().all(|x| x.is_finite()) {
            return Err(RecordingError::NotFinite);
        }
        let right = (channels == 2).then(|| samples.split_off(samples.len() / 2));
        Ok(Self {
            left: samples,
            right,
            rate,
        })
    }

    fn channel(&self, right: bool) -> &[f32] {
        self.right
            .as_deref()
            .filter(|_| right)
            .unwrap_or(&self.left)
    }
}

/// A recording made ready for a [`Player`]. Allocates.
#[derive(Clone, Debug)]
pub struct Tape {
    recording: Arc<Recording>,
    /// None if it has the player's sample rate.
    reader: Option<Reader>,
    player_rate: u32,
}

impl Tape {
    /// `recording` for a player that runs at `sample_rate`.
    pub fn new(recording: Arc<Recording>, sample_rate: f32) -> Self {
        let player_rate = sample_rate.round() as u32;
        let rate = recording.rate;
        Self {
            reader: (rate != player_rate).then(|| Reader::between(rate, player_rate)),
            recording,
            player_rate,
        }
    }
}

/// Plays a [`Tape`].
#[derive(Debug)]
pub struct Player {
    sample_rate: f32,
    tape: Option<Tape>,
    /// The next frame of the recording (whole frames: the reader has the fraction).
    position: usize,
    playing: bool,
    /// It fades out, to stop or (`again`) to start over.
    stopping: bool,
    again: bool,
    looped: bool,
    fade: f32,
    fade_in: f32,
    fade_out: f32,
    level: Smoothed,
}

impl Player {
    /// A player with nothing in it, which loops.
    pub fn new(sample_rate: f32) -> Self {
        let step = |ms: f32| 1.0 / (ms * 0.001 * sample_rate).max(1.0);
        Self {
            sample_rate,
            tape: None,
            position: 0,
            playing: false,
            stopping: false,
            again: false,
            looped: true,
            fade: 0.0,
            fade_in: step(FADE_IN_MS),
            fade_out: step(FADE_OUT_MS),
            level: Smoothed::new(1.0, LEVEL_SMOOTH_MS, sample_rate),
        }
    }

    /// Exchanges what is in the player with `tape`, and stops at once. False, and nothing changes,
    /// for a tape made for another sample rate.
    pub fn swap(&mut self, tape: &mut Option<Tape>) -> bool {
        let rate = self.sample_rate.round() as u32;
        if tape.as_ref().is_some_and(|t| t.player_rate != rate) {
            return false;
        }
        std::mem::swap(&mut self.tape, tape);
        self.halt();
        true
    }

    /// Plays from the start, also if it plays already.
    pub fn play(&mut self) {
        if self.tape.is_none() {
            return;
        }
        if self.playing {
            self.stopping = true;
            self.again = true;
        } else {
            self.rewind();
            self.playing = true;
        }
    }

    /// Fades out and stops.
    pub fn stop(&mut self) {
        self.stopping = self.playing;
        self.again = false;
    }

    /// Stops at once.
    pub fn halt(&mut self) {
        self.playing = false;
        self.rewind();
        let level = self.level.target();
        self.level.set_immediate(level);
    }

    fn rewind(&mut self) {
        self.position = 0;
        if let Some(reader) = self.tape.as_mut().and_then(|t| t.reader.as_mut()) {
            reader.rewind();
        }
        self.fade = 0.0;
        self.stopping = false;
        self.again = false;
    }

    /// Whether it starts over at the end.
    pub fn set_looped(&mut self, looped: bool) {
        self.looped = looped;
    }

    /// Sets the level (linear); it glides there.
    pub fn set_level(&mut self, gain: f32) {
        self.level.set_target(gain);
    }

    /// Whether there is something in it to play.
    pub fn is_loaded(&self) -> bool {
        self.tape.is_some()
    }

    /// Whether it plays, and is not about to stop.
    pub fn is_playing(&self) -> bool {
        self.playing && (!self.stopping || self.again)
    }

    /// Where it plays, in seconds.
    pub fn position(&self) -> f32 {
        self.seconds(self.position)
    }

    /// How long the recording is, in seconds; 0 without one.
    pub fn len(&self) -> f32 {
        self.seconds(self.tape.as_ref().map_or(0, |t| t.recording.left.len()))
    }

    /// Whether there is nothing in it.
    pub fn is_empty(&self) -> bool {
        self.tape.is_none()
    }

    fn seconds(&self, frames: usize) -> f32 {
        self.tape
            .as_ref()
            .map_or(0.0, |t| frames as f32 / t.recording.rate as f32)
    }

    /// The next sample: left and right, which are the same for a recording in mono.
    #[inline]
    pub fn next_frame(&mut self) -> [f32; 2] {
        let level = self.level.tick();
        if !self.playing {
            return [0.0; 2];
        }
        if self.stopping {
            self.fade -= self.fade_out;
            if self.fade <= 0.0 {
                let again = self.again;
                self.rewind();
                self.playing = again;
                return [0.0; 2];
            }
        } else {
            self.fade = (self.fade + self.fade_in).min(1.0);
        }
        let Some(tape) = &mut self.tape else {
            return [0.0; 2];
        };
        let recording = &*tape.recording;
        let len = recording.left.len();
        let mut gain = level * self.fade;
        if !self.looped {
            let left = (len - self.position) as f32 / recording.rate as f32;
            gain *= (left / (FADE_OUT_MS * 0.001)).min(1.0);
        }

        let (left, right) = (recording.channel(false), recording.channel(true));
        let stereo = recording.right.is_some();
        let out = match &mut tape.reader {
            None => {
                let i = self.position;
                self.position += 1;
                [left[i], right[i]]
            }
            Some(reader) => {
                let looped = self.looped;
                // Around the ends: silence, or the other end.
                let at = |x: &[f32], i: isize| match usize::try_from(i) {
                    Ok(i) if i < len => x[i],
                    _ if looped => x[i.rem_euclid(len as isize) as usize],
                    _ => 0.0,
                };
                let l = reader.interpolate(|i| at(left, i));
                let r = if stereo {
                    reader.interpolate(|i| at(right, i))
                } else {
                    l
                };
                self.position = reader.advance();
                [l, r]
            }
        };
        if self.position >= len {
            if self.looped {
                self.position %= len;
                if let Some(reader) = &mut tape.reader {
                    reader.jump_to(self.position);
                }
            } else {
                self.playing = false;
                self.rewind();
            }
        }
        out.map(|x| x * gain)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SR: f32 = 48_000.0;

    fn loaded(samples: Vec<f32>, channels: usize, rate: f32) -> Player {
        let mut player = Player::new(SR);
        let recording = Arc::new(Recording::new(samples, channels, rate).unwrap());
        assert!(player.swap(&mut Some(Tape::new(recording, SR))));
        player
    }

    fn run(player: &mut Player, n: usize) -> Vec<[f32; 2]> {
        (0..n).map(|_| player.next_frame()).collect()
    }

    fn sine(hz: f64, rate: f64, n: usize) -> Vec<f32> {
        (0..n)
            .map(|i| (std::f64::consts::TAU * hz * i as f64 / rate).sin() as f32)
            .collect()
    }

    #[test]
    fn plays_sample_for_sample_at_its_own_rate_and_loops() {
        let x: Vec<f32> = (0..1000).map(|i| i as f32 / 1000.0).collect();
        let mut p = loaded(x.clone(), 1, SR);
        assert_eq!(run(&mut p, 10), vec![[0.0; 2]; 10], "it waits");
        p.play();
        let out = run(&mut p, 2500);
        for (i, y) in out.iter().enumerate().skip(50) {
            assert_eq!(*y, [x[i % 1000]; 2], "sample {i}");
        }
        assert!(p.is_playing());
        assert!((p.position() - 500.0 / SR).abs() < 1e-9);
        assert!((p.len() - 1000.0 / SR).abs() < 1e-9);
    }

    #[test]
    fn plays_once_and_fades_where_the_recording_breaks_off() {
        let mut p = loaded(vec![1.0; 2000], 1, SR);
        p.set_looped(false);
        p.play();
        let out = run(&mut p, 3000);
        assert_eq!(out[1000], [1.0; 2]);
        assert!(out[1990][0] < 0.05);
        assert_eq!(out[2000..], vec![[0.0; 2]; 1000]);
        assert!(!p.is_playing());
        assert_eq!(p.position(), 0.0);
        p.play();
        assert_eq!(run(&mut p, 1001)[1000], [1.0; 2], "and again");
    }

    #[test]
    fn keeps_the_pitch_and_the_sides_at_another_rate() {
        for rate in [44_100.0, 96_000.0, 8000.0, 22_050.0] {
            let n = rate as usize; // a second, so whole periods: the loop has no seam
            let mut x = sine(440.0, rate.into(), n);
            x.extend(sine(1000.0, rate.into(), n));
            let mut p = loaded(x, 2, rate);
            p.play();
            let out = run(&mut p, 120_000);
            let left = sine(440.0, SR.into(), out.len());
            let right = sine(1000.0, SR.into(), out.len());
            for i in 100..out.len() {
                let [l, r] = out[i];
                assert!((l - left[i]).abs() < 2e-3, "{rate} left {i}: {l}");
                assert!((r - right[i]).abs() < 2e-3, "{rate} right {i}: {r}");
            }
        }
    }

    #[test]
    fn stops_and_starts_over_without_a_click() {
        let mut p = loaded(vec![1.0; 48_000], 1, SR);
        p.play();
        let mut out = run(&mut p, 5000);
        p.play();
        assert!(p.is_playing());
        out.extend(run(&mut p, 5000));
        assert!(p.position() < 0.1, "from the start");
        p.stop();
        assert!(!p.is_playing());
        out.extend(run(&mut p, 1000));
        assert_eq!(out[10_999], [0.0; 2]);
        assert_eq!(p.position(), 0.0);
        for w in out.windows(2) {
            assert!((w[1][0] - w[0][0]).abs() < 0.03);
        }
    }

    #[test]
    fn swapping_stops_and_hands_the_old_one_back() {
        let mut p = loaded(vec![1.0; 100], 1, SR);
        p.play();
        run(&mut p, 10);
        let mut other = None;
        assert!(p.swap(&mut other));
        assert!(other.is_some() && !p.is_loaded() && !p.is_playing());
        p.play();
        assert_eq!(p.next_frame(), [0.0; 2]);
        assert_eq!((p.len(), p.position()), (0.0, 0.0));
        let recording = Arc::new(Recording::new(vec![1.0], 1, SR).unwrap());
        assert!(!p.swap(&mut Some(Tape::new(recording, 44_100.0))));
        assert!(!p.is_loaded());
    }

    #[test]
    fn loops_that_are_shorter_than_the_filter_play() {
        for n in 1..40 {
            let mut p = loaded(vec![0.5; n], 1, 96_000.0);
            p.play();
            let out = run(&mut p, 2000);
            assert!((out[1999][0] - 0.5).abs() < 1e-3, "{n}");
        }
    }

    #[test]
    fn refuses_what_is_no_recording() {
        let error = |x: Vec<f32>, channels, rate| Recording::new(x, channels, rate).unwrap_err();
        assert_eq!(error(vec![], 1, SR), RecordingError::Empty);
        assert_eq!(error(vec![0.0; 3], 2, SR), RecordingError::Channels);
        assert_eq!(error(vec![0.0; 3], 3, SR), RecordingError::Channels);
        assert_eq!(error(vec![f32::NAN], 1, SR), RecordingError::NotFinite);
        for rate in [0.0, f32::NAN, 1e9] {
            assert_eq!(error(vec![0.0], 1, rate), RecordingError::InvalidSampleRate);
        }
    }
}
