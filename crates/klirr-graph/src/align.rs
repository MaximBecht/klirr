//! Delays that bring parallel paths back into step.

use crate::ramp::Ramp;
use crate::{BLOCK, BYPASS_FADE_MS};

/// Delays an output port, so that it arrives together with the slowest path it meets.
///
/// A new delay is crossfaded in over [`BYPASS_FADE_MS`], as long as the bypass fade of the node
/// that made it necessary, so the paths stay in step throughout.
pub(crate) struct Align {
    /// The last samples of every channel.
    rings: Vec<Vec<f32>>,
    /// Where the next sample goes.
    pos: usize,
    /// Two delays to fade between.
    taps: [usize; 2],
    /// 0 plays the first tap, 1 the second.
    fade: Ramp,
    /// The delay asked for. It waits here while the taps fade between two others.
    wanted: usize,
}

impl Align {
    /// A delay of 0 that can become up to `most` samples. Allocates.
    pub(crate) fn new(channels: usize, most: usize, sample_rate: f32) -> Self {
        Self {
            rings: vec![vec![0.0; most + 1]; channels],
            pos: 0,
            taps: [0; 2],
            fade: Ramp::new(0.0, BYPASS_FADE_MS, sample_rate),
            wanted: 0,
        }
    }

    /// Fades to a delay of `samples`.
    pub(crate) fn set(&mut self, samples: usize) {
        let most = self.rings.first().map_or(0, |r| r.len() - 1);
        debug_assert!(samples <= most, "a delay of {samples}, of at most {most}");
        self.wanted = samples.min(most);
        self.steer();
    }

    /// Jumps to the delay asked for.
    pub(crate) fn settle(&mut self) {
        self.taps = [self.wanted; 2];
        self.fade.set_target(0.0);
        self.fade.settle();
    }

    /// Clears the audio and jumps to the delay asked for.
    pub(crate) fn reset(&mut self) {
        for ring in &mut self.rings {
            ring.fill(0.0);
        }
        self.settle();
    }

    /// Delays `n` samples of every channel in `buffer` (`BLOCK` samples per channel).
    pub(crate) fn process(&mut self, buffer: &mut [f32], n: usize) {
        let len = self.rings.first().map_or(1, Vec::len);
        for i in 0..n {
            let settled = self.fade.is_settled();
            let g = self.fade.tick();
            let at = self.taps.map(|d| {
                (if self.pos >= d {
                    self.pos
                } else {
                    self.pos + len
                }) - d
            });
            for (ring, x) in self.rings.iter_mut().zip(buffer.chunks_mut(BLOCK)) {
                ring[self.pos] = x[i];
                x[i] = if settled {
                    ring[at[usize::from(g == 1.0)]]
                } else {
                    ring[at[0]] * (1.0 - g) + ring[at[1]] * g
                };
            }
            self.pos = if self.pos + 1 == len { 0 } else { self.pos + 1 };
            if !settled && self.fade.is_settled() {
                self.steer();
            }
        }
    }

    /// Heads for the delay asked for, if it is one of the taps or one of them is free.
    fn steer(&mut self) {
        let playing = usize::from(self.fade.target() == 1.0);
        let to = if self.taps[playing] == self.wanted {
            playing
        } else if self.taps[1 - playing] == self.wanted || self.fade.is_settled() {
            1 - playing
        } else {
            return;
        };
        self.taps[to] = self.wanted;
        self.fade.set_target(to as f32);
    }
}
