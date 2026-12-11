//! Looper pedal: records a phrase and plays it over and over, with more played on top.
//!
//! The footswitch ([`Looper::press`]) records, then plays, then overdubs, then plays again, and so
//! on. What was overdubbed last is kept apart from the rest, so it can be taken back
//! ([`Looper::undo`]). The sound that comes in always goes on as it is.

use std::collections::TryReserveError;

use crate::smooth::Smoothed;

/// The longest loop, in seconds.
pub const MAX_LOOP_SECONDS: f32 = 60.0;
/// The shortest one: a recording that ends before that was a slip.
pub const MIN_LOOP_SECONDS: f32 = 0.1;

/// Every start, stop and seam is faded over this long, so that it does not click.
const FADE_MS: f32 = 10.0;
const LEVEL_SMOOTH_MS: f32 = 20.0;
/// How much of a loop is tidied up at once, in samples (see [`Tidy`]).
const CHUNK: usize = 1024;

/// What a looper is doing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LooperState {
    /// Nothing is recorded.
    Empty,
    /// The loop is being recorded.
    Recording,
    /// The loop plays.
    Playing,
    /// The loop plays, and what comes in is added to it.
    Overdubbing,
    /// There is a loop, which does not play.
    Stopped,
}

/// What [`Looper::undo`] would do.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LooperUndo {
    /// Nothing: there is no overdub.
    Nothing,
    /// Take the last overdub back.
    Undo,
    /// Bring it back again.
    Redo,
}

/// What becomes of the last overdub in a chunk of the loop, now that there is a new one. Doing
/// that for the whole loop at once would take the audio thread too long, so every chunk waits
/// until it plays.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Tidy {
    /// It is done.
    Done,
    /// It becomes part of the loop.
    Merge,
    /// It had been taken back, and goes.
    Drop,
}

/// What happens once the loop has faded out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Then {
    Rest,
    Play,
    Clear,
    Record,
}

/// One channel of the loop.
#[derive(Clone, Debug)]
struct Track {
    /// The loop without the last overdub.
    base: Vec<f32>,
    /// The last overdub, as long as the loop.
    layer: Vec<f32>,
}

/// A gain that goes to 0 or 1 in a straight line.
#[derive(Clone, Copy, Debug)]
struct Fade {
    value: f32,
    target: f32,
    step: f32,
}

impl Fade {
    fn new(value: f32, step: f32) -> Self {
        Self {
            value,
            target: value,
            step,
        }
    }

    fn jump(&mut self, value: f32) {
        self.value = value;
        self.target = value;
    }

    #[inline]
    fn tick(&mut self) -> f32 {
        let by = (self.target - self.value).clamp(-self.step, self.step);
        self.value += by;
        self.value
    }
}

/// The looper.
#[derive(Clone, Debug)]
pub struct Looper {
    tracks: Vec<Track>,
    /// For every [`CHUNK`] of the loop.
    tidy: Vec<Tidy>,
    state: LooperState,
    then: Then,
    /// The sample that plays next.
    head: usize,
    /// Length of every fade, in samples.
    fade_len: usize,
    /// Samples left of the seam: the loop was just recorded, and its start is blended with what
    /// is played on after its end, so that the end leads into it.
    seam: usize,
    /// Gain of the loop.
    play: Fade,
    /// Gain of what is overdubbed.
    dub: Fade,
    /// Gain of the last overdub: 0 once it is taken back.
    layer: Fade,
    has_layer: bool,
    level: Smoothed,
    max_len: usize,
    min_len: usize,
}

impl Looper {
    /// An empty looper with `channels` channels. Sets aside all the memory it will ever use.
    ///
    /// # Errors
    ///
    /// If there is not enough memory.
    pub fn new(channels: usize, sample_rate: f32) -> Result<Self, TryReserveError> {
        let max_len = (MAX_LOOP_SECONDS * sample_rate) as usize;
        let reserved = |len: usize| {
            // Not filled with zeros, which would take a while: that memory may not even be
            // handed out by the system before it is used.
            let mut v = Vec::new();
            v.try_reserve_exact(len)?;
            Ok::<_, TryReserveError>(v)
        };
        let tracks = (0..channels)
            .map(|_| {
                Ok(Track {
                    base: reserved(max_len)?,
                    layer: reserved(max_len)?,
                })
            })
            .collect::<Result<_, TryReserveError>>()?;
        let mut tidy = Vec::new();
        tidy.try_reserve_exact(max_len.div_ceil(CHUNK))?;
        let fade_len = ((FADE_MS / 1000.0 * sample_rate) as usize).max(1);
        let step = 1.0 / fade_len as f32;
        Ok(Self {
            tracks,
            tidy,
            state: LooperState::Empty,
            then: Then::Rest,
            head: 0,
            fade_len,
            seam: 0,
            play: Fade::new(0.0, step),
            dub: Fade::new(0.0, step),
            layer: Fade::new(1.0, step),
            has_layer: false,
            level: Smoothed::new(1.0, LEVEL_SMOOTH_MS, sample_rate),
            max_len,
            min_len: ((MIN_LOOP_SECONDS * sample_rate) as usize).max(fade_len + 1),
        })
    }

    /// What it is doing.
    pub fn state(&self) -> LooperState {
        self.state
    }

    /// Length of the loop so far, in samples.
    pub fn len(&self) -> usize {
        match self.state {
            LooperState::Empty => 0, // also while it fades out
            _ => self.len_of_tape(),
        }
    }

    /// Whether nothing is recorded.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Where in the loop it plays, in samples from the start.
    pub fn position(&self) -> usize {
        match self.state {
            LooperState::Playing | LooperState::Overdubbing => self.head,
            _ => 0,
        }
    }

    /// What [`Looper::undo`] would do now.
    pub fn undo_state(&self) -> LooperUndo {
        if !self.has_layer || self.state == LooperState::Empty {
            LooperUndo::Nothing
        } else if self.layer.target > 0.0 {
            LooperUndo::Undo
        } else {
            LooperUndo::Redo
        }
    }

    /// Sets how loud the loop plays (linear).
    pub fn set_level(&mut self, gain: f32) {
        self.level.set_target(gain);
    }

    /// The footswitch: records, then plays, then overdubs and plays by turns. Plays a loop that
    /// is stopped, from its start.
    pub fn press(&mut self) {
        match self.state {
            LooperState::Empty => {
                if self.is_moving() {
                    self.then = Then::Record;
                }
                self.state = LooperState::Recording;
            }
            LooperState::Recording => self.close(LooperState::Playing),
            LooperState::Playing => {
                self.start_layer();
                self.dub.target = 1.0;
                self.state = LooperState::Overdubbing;
            }
            LooperState::Overdubbing => {
                self.dub.target = 0.0;
                self.state = LooperState::Playing;
            }
            LooperState::Stopped => {
                self.state = LooperState::Playing;
                if self.is_moving() {
                    self.then = Then::Play;
                } else {
                    self.head = 0;
                    self.play.target = 1.0;
                }
            }
        }
    }

    /// Stops. A loop that is being recorded ends here.
    pub fn stop(&mut self) {
        match self.state {
            LooperState::Empty | LooperState::Stopped => {}
            LooperState::Recording => self.close(LooperState::Stopped),
            LooperState::Playing | LooperState::Overdubbing => {
                self.fade_out(Then::Rest);
                self.state = LooperState::Stopped;
            }
        }
    }

    /// Takes the last overdub back (and ends it, if it goes on), or brings it back again.
    pub fn undo(&mut self) {
        if self.undo_state() == LooperUndo::Nothing {
            return;
        }
        if self.state == LooperState::Overdubbing {
            self.dub.target = 0.0;
            self.state = LooperState::Playing;
        }
        self.layer.target = 1.0 - self.layer.target;
        if !self.is_moving() {
            self.layer.jump(self.layer.target);
        }
    }

    /// Forgets the loop.
    pub fn clear(&mut self) {
        if self.is_moving() {
            self.fade_out(Then::Clear);
        } else {
            self.wipe();
        }
        self.state = LooperState::Empty;
    }

    /// Stops at once, without a fade, and keeps the loop.
    pub fn halt(&mut self) {
        if self.state == LooperState::Recording && self.then != Then::Record {
            self.close(LooperState::Stopped);
        }
        let cleared = matches!(self.then, Then::Clear | Then::Record);
        if self.state == LooperState::Empty || cleared {
            self.wipe();
            self.state = LooperState::Empty;
        } else {
            self.state = LooperState::Stopped;
        }
        self.rest();
        self.layer.jump(self.layer.target);
        let level = self.level.target();
        self.level.set_immediate(level);
    }

    /// Processes one sample of each channel.
    #[inline]
    pub fn process<const N: usize>(&mut self, x: [f32; N]) -> [f32; N] {
        let level = self.level.tick();
        if self.is_moving() {
            self.play(x, level)
        } else {
            if self.state == LooperState::Recording {
                self.record(x);
            }
            x
        }
    }

    /// Whether the loop is heard, or fades out.
    #[inline]
    fn is_moving(&self) -> bool {
        self.play.target > 0.0 || self.play.value > 0.0 || self.seam > 0
    }

    fn record<const N: usize>(&mut self, x: [f32; N]) {
        let len = self.len_of_tape();
        if len % CHUNK == 0 {
            self.tidy.push(Tidy::Done);
        }
        for (track, x) in self.tracks.iter_mut().zip(x) {
            track.base.push(finite(x));
            track.layer.push(0.0);
        }
        if len + 1 >= self.max_len {
            self.close(LooperState::Playing);
        }
    }

    fn play<const N: usize>(&mut self, x: [f32; N], level: f32) -> [f32; N] {
        let i = self.head;
        self.tidy_up(i / CHUNK);
        let gain = self.play.tick() * level;
        let dub = self.dub.tick();
        let layer_gain = self.layer.tick();
        // 0 at the start of the seam, 1 at its end and ever after.
        let opened = 1.0 - self.seam as f32 / self.fade_len as f32;
        let mut y = x;
        for ((track, y), x) in self.tracks.iter_mut().zip(&mut y).zip(x) {
            let (base, layer) = (&mut track.base[i], &mut track.layer[i]);
            *base *= opened;
            *y += (*base + *layer * layer_gain) * gain;
            if self.seam > 0 {
                *base += finite(x) * (1.0 - opened);
            }
            if dub > 0.0 {
                *layer += finite(x) * dub;
            }
        }
        self.seam = self.seam.saturating_sub(1);
        self.head = if i + 1 < self.len_of_tape() { i + 1 } else { 0 };
        if !self.is_moving() {
            self.faded_out();
        }
        y
    }

    /// The loop has faded out.
    fn faded_out(&mut self) {
        let then = self.then;
        self.rest();
        self.layer.jump(self.layer.target);
        match then {
            Then::Rest => {}
            Then::Play => {
                self.play.target = 1.0;
                if self.state == LooperState::Overdubbing {
                    self.dub.target = 1.0;
                }
            }
            Then::Clear | Then::Record => {
                let state = self.state;
                self.wipe();
                self.state = state;
            }
        }
    }

    fn len_of_tape(&self) -> usize {
        self.tracks.first().map_or(0, |t| t.base.len())
    }

    /// Ends the recording: the loop is as long as it is now.
    fn close(&mut self, next: LooperState) {
        if self.then == Then::Record {
            // It has not even begun.
            self.then = Then::Clear;
            self.state = LooperState::Empty;
            return;
        }
        if self.len_of_tape() < self.min_len {
            self.wipe(); // too short to be a loop
            return;
        }
        self.state = next;
        self.head = 0;
        self.seam = self.fade_len;
        self.play.jump(if next == LooperState::Playing {
            1.0
        } else {
            0.0
        });
    }

    fn fade_out(&mut self, then: Then) {
        self.play.target = 0.0;
        self.dub.target = 0.0;
        self.then = then;
    }

    /// Nothing plays any more.
    fn rest(&mut self) {
        self.play.jump(0.0);
        self.dub.jump(0.0);
        self.seam = 0;
        self.head = 0;
        self.then = Then::Rest;
    }

    fn wipe(&mut self) {
        for track in &mut self.tracks {
            track.base.clear();
            track.layer.clear();
        }
        self.tidy.clear();
        self.has_layer = false;
        self.layer.jump(1.0);
        self.rest();
        self.state = LooperState::Empty;
    }

    /// Makes room for a new overdub: the one before becomes part of the loop, or goes if it was
    /// taken back.
    fn start_layer(&mut self) {
        if self.has_layer {
            let what = if self.layer.target > 0.0 {
                Tidy::Merge
            } else {
                Tidy::Drop
            };
            for t in &mut self.tidy {
                // A chunk that still waits has nothing of the last overdub in it.
                if *t == Tidy::Done {
                    *t = what;
                }
            }
        }
        self.has_layer = true;
        self.layer.jump(1.0);
    }

    /// See [`Tidy`].
    #[inline]
    fn tidy_up(&mut self, chunk: usize) {
        let what = std::mem::replace(&mut self.tidy[chunk], Tidy::Done);
        if what == Tidy::Done {
            return;
        }
        for Track { base, layer } in &mut self.tracks {
            let start = chunk * CHUNK;
            let end = (start + CHUNK).min(base.len());
            for (b, l) in base[start..end].iter_mut().zip(&mut layer[start..end]) {
                if what == Tidy::Merge {
                    *b += *l;
                }
                *l = 0.0;
            }
        }
    }
}

/// A bad value must not get into the loop, where it would stay.
fn finite(x: f32) -> f32 {
    if x.is_finite() { x } else { 0.0 }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SR: f32 = 8000.0;
    /// Length of a fade.
    const FADE: usize = 80;

    fn looper() -> Looper {
        Looper::new(1, SR).unwrap()
    }

    /// What comes out for `x`, less `x` itself: the loop.
    fn run(l: &mut Looper, x: &[f32]) -> Vec<f32> {
        x.iter().map(|&x| l.process([x])[0] - x).collect()
    }

    fn silence(l: &mut Looper, n: usize) -> Vec<f32> {
        run(l, &vec![0.0; n])
    }

    /// `n` samples of something that never repeats, from sample `from` on.
    fn riff(from: usize, n: usize) -> Vec<f32> {
        (from..from + n)
            .map(|i| 0.3 * (i as f32 * 0.05).sin() + 0.2 * (i as f32 * 0.0171).cos())
            .collect()
    }

    /// A looper that plays `riff(0, n)`, at its start, after one round of silence.
    fn playing(n: usize) -> Looper {
        let mut l = looper();
        l.press();
        assert!(run(&mut l, &riff(0, n)).iter().all(|&y| y == 0.0));
        l.press();
        silence(&mut l, n);
        l
    }

    fn close_to(a: &[f32], b: &[f32]) {
        assert_eq!(a.len(), b.len());
        for (i, (a, b)) in a.iter().zip(b).enumerate() {
            assert!((a - b).abs() < 1e-5, "{i}: {a} is not {b}");
        }
    }

    #[test]
    fn plays_what_it_recorded_again_and_again() {
        let mut l = playing(3000);
        assert_eq!((l.state(), l.len()), (LooperState::Playing, 3000));
        let x = riff(0, 3000);
        for _ in 0..3 {
            let y = silence(&mut l, 3000);
            close_to(&y[FADE..], &x[FADE..]);
        }
    }

    #[test]
    fn what_comes_in_goes_on() {
        let mut l = playing(1000);
        let x = riff(5000, 1000);
        let dry: Vec<f32> = x.iter().map(|&x| l.process([x])[0] - x).collect();
        let mut again = playing(1000);
        close_to(&dry, &silence(&mut again, 1000));
    }

    #[test]
    fn the_end_leads_into_the_start() {
        let mut l = looper();
        l.press();
        // A loud low note that is cut in the middle of a wave, and goes on after that.
        let note: Vec<f32> = (0..6000).map(|i| (i as f32 * 0.02).cos()).collect();
        let mut y: Vec<f32> = note[..1500].iter().map(|&x| l.process([x])[0]).collect();
        l.press();
        y.extend(note[1500..3000].iter().map(|&x| l.process([x])[0]));
        y.extend(silence(&mut l, 4500));
        // The live note ends with a click of its own, at sample 3000.
        let steepest = |y: &[f32]| {
            y.windows(2)
                .map(|w| (w[1] - w[0]).abs())
                .fold(0.0, f32::max)
        };
        assert!(steepest(&y[..3000]) < 0.06, "{}", steepest(&y[..3000]));
        assert!(steepest(&y[3001..]) < 0.06, "{}", steepest(&y[3001..]));
    }

    #[test]
    fn overdubs_are_added_taken_back_and_brought_back() {
        let n = 3000;
        let mut l = playing(n);
        let base = silence(&mut l, n);
        assert_eq!(l.undo_state(), LooperUndo::Nothing);
        l.undo(); // does nothing
        l.press();
        assert_eq!(l.state(), LooperState::Overdubbing);
        run(&mut l, &vec![0.25; n]);
        l.press();
        assert_eq!(l.state(), LooperState::Playing);
        silence(&mut l, n);
        let both = silence(&mut l, n);
        let expected: Vec<f32> = base.iter().map(|b| b + 0.25).collect();
        close_to(&both[FADE..], &expected[FADE..]);

        l.undo();
        assert_eq!(l.undo_state(), LooperUndo::Redo);
        close_to(&silence(&mut l, n)[FADE..], &base[FADE..]);
        l.undo();
        assert_eq!(l.undo_state(), LooperUndo::Undo);
        close_to(&silence(&mut l, n)[FADE..], &both[FADE..]);
    }

    #[test]
    fn a_new_overdub_keeps_the_one_before_unless_it_was_taken_back() {
        for undone in [false, true] {
            let n = 5000;
            let mut l = playing(n);
            let base = silence(&mut l, n);
            l.press();
            run(&mut l, &vec![0.25; n]);
            l.press();
            silence(&mut l, n);
            if undone {
                l.undo();
                silence(&mut l, n);
            }
            let before = silence(&mut l, n);
            // Only over a part of the loop, so that the rest has to be tidied up later.
            l.press();
            run(&mut l, &vec![0.5; 700]);
            l.press();
            silence(&mut l, n - 700);
            let y = silence(&mut l, n);
            close_to(
                &y[FADE..700],
                &before[FADE..700]
                    .iter()
                    .map(|b| b + 0.5)
                    .collect::<Vec<_>>(),
            );
            close_to(&y[700 + FADE..], &before[700 + FADE..]);
            // It is taken back on its own.
            l.undo();
            close_to(&silence(&mut l, n)[FADE..], &before[FADE..]);
            let kept = if undone { 0.0 } else { 0.25 };
            assert!((before[2000] - base[2000] - kept).abs() < 1e-5);
        }
    }

    #[test]
    fn undo_ends_an_overdub() {
        let n = 2000;
        let mut l = playing(n);
        let base = silence(&mut l, n);
        l.press();
        run(&mut l, &vec![0.5; 500]);
        l.undo();
        assert_eq!(l.state(), LooperState::Playing);
        silence(&mut l, n - 500);
        close_to(&silence(&mut l, n)[FADE..], &base[FADE..]);
    }

    #[test]
    fn overdubs_that_wait_to_be_tidied_up_survive_a_stop() {
        let n = 5000;
        let mut l = playing(n);
        let base = silence(&mut l, n);
        l.press();
        run(&mut l, &vec![0.25; n]);
        l.press();
        silence(&mut l, n);
        // Two short overdubs at the start: the end of the loop is not played in between.
        for _ in 0..2 {
            l.press();
            silence(&mut l, 300);
            l.stop();
            silence(&mut l, 300);
            assert_eq!(l.state(), LooperState::Stopped);
            l.press();
            silence(&mut l, 300);
        }
        l.undo();
        l.stop();
        silence(&mut l, 300);
        l.press();
        let y = silence(&mut l, n);
        let expected: Vec<f32> = base.iter().map(|b| b + 0.25).collect();
        close_to(&y[FADE..], &expected[FADE..]);
    }

    #[test]
    fn stops_and_plays_from_the_start() {
        let mut l = playing(2000);
        let base = silence(&mut l, 2000);
        silence(&mut l, 700);
        l.stop();
        assert_eq!(l.state(), LooperState::Stopped);
        silence(&mut l, FADE + 1);
        assert!(silence(&mut l, 2000).iter().all(|&y| y == 0.0));
        l.press();
        assert_eq!(l.state(), LooperState::Playing);
        close_to(&silence(&mut l, 2000)[FADE..], &base[FADE..]);
        // Also when it has not faded out yet.
        l.stop();
        silence(&mut l, 5);
        l.press();
        let left = (0..2 * FADE).find(|_| {
            silence(&mut l, 1);
            l.play.value == 0.0 && l.play.target > 0.0
        });
        assert!(left.is_some());
        close_to(&silence(&mut l, 2000)[FADE..], &base[FADE..]);
    }

    #[test]
    fn a_recording_can_end_in_a_stop() {
        let mut l = looper();
        l.press();
        run(&mut l, &riff(0, 2000));
        l.stop();
        assert_eq!((l.state(), l.len()), (LooperState::Stopped, 2000));
        assert!(run(&mut l, &riff(2000, 500)).iter().all(|&y| y == 0.0));
        l.press();
        close_to(&silence(&mut l, 2000)[FADE..], &riff(0, 2000)[FADE..]);
    }

    #[test]
    fn forgets_the_loop_and_records_another() {
        let mut l = playing(2000);
        l.clear();
        assert_eq!((l.state(), l.len()), (LooperState::Empty, 0));
        // At once, while the old one fades out.
        l.press();
        assert_eq!(l.state(), LooperState::Recording);
        silence(&mut l, FADE + 1);
        run(&mut l, &riff(9000, 1000));
        l.press();
        assert_eq!(l.state(), LooperState::Playing);
        let n = l.len();
        assert!((1000..1000 + FADE).contains(&n), "{n}");
        silence(&mut l, n);
        let y = silence(&mut l, n);
        close_to(&y[n - 500..], &riff(9500, 500));
    }

    #[test]
    fn slips_do_not_bring_a_forgotten_loop_back() {
        for slip in [Looper::press, Looper::stop, Looper::clear, Looper::halt] {
            let mut l = playing(2000);
            l.clear();
            l.press();
            silence(&mut l, 5);
            slip(&mut l);
            assert_eq!(l.state(), LooperState::Empty);
            silence(&mut l, FADE + 1);
            assert!(silence(&mut l, 5000).iter().all(|&y| y == 0.0));
            assert_eq!((l.state(), l.len()), (LooperState::Empty, 0));
        }
    }

    #[test]
    fn a_very_short_recording_is_dropped() {
        let mut l = looper();
        l.press();
        run(&mut l, &riff(0, 100));
        l.press();
        assert_eq!((l.state(), l.len()), (LooperState::Empty, 0));
        assert!(silence(&mut l, 1000).iter().all(|&y| y == 0.0));
    }

    #[test]
    fn a_full_loop_plays() {
        let mut l = looper();
        l.press();
        let full = (MAX_LOOP_SECONDS * SR) as usize;
        let room = l.tracks[0].base.capacity();
        silence(&mut l, full + 10);
        assert_eq!((l.state(), l.len()), (LooperState::Playing, full));
        l.press();
        silence(&mut l, full);
        assert_eq!(l.tracks[0].base.capacity(), room);
    }

    #[test]
    fn halting_keeps_the_loop() {
        let mut l = playing(2000);
        let base = silence(&mut l, 2000);
        silence(&mut l, 100);
        l.halt();
        assert_eq!((l.state(), l.len()), (LooperState::Stopped, 2000));
        assert!(silence(&mut l, 100).iter().all(|&y| y == 0.0));
        l.press();
        close_to(&silence(&mut l, 2000)[FADE..], &base[FADE..]);

        let mut l = looper();
        l.press();
        run(&mut l, &riff(0, 2000));
        l.halt();
        assert_eq!((l.state(), l.len()), (LooperState::Stopped, 2000));
    }

    #[test]
    fn channels_are_kept_apart() {
        let mut l = Looper::new(2, SR).unwrap();
        l.press();
        for _ in 0..2000 {
            l.process([0.5, -0.25]);
        }
        l.press();
        for _ in 0..2000 {
            l.process([0.0, 0.0]);
        }
        for _ in 0..FADE {
            l.process([0.0, 0.0]);
        }
        assert_eq!(l.process([0.0, 0.0]), [0.5, -0.25]);
    }

    #[test]
    fn bad_values_stay_out() {
        let mut l = looper();
        l.press();
        for _ in 0..2000 {
            l.process([f32::NAN]);
        }
        l.press();
        l.press();
        for _ in 0..2000 {
            l.process([f32::INFINITY]);
        }
        l.press();
        silence(&mut l, 2000);
        assert!(silence(&mut l, 2000).iter().all(|y| y.is_finite()));
    }

    #[test]
    fn the_level_turns_the_loop_only() {
        let mut l = playing(2000);
        let base = silence(&mut l, 2000);
        l.set_level(0.5);
        silence(&mut l, 4000);
        let y = silence(&mut l, 2000);
        close_to(&y, &base.iter().map(|b| b * 0.5).collect::<Vec<_>>());
    }
}
