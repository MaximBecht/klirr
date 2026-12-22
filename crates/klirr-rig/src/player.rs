//! The sample player node, and the recordings such nodes play.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

use klirr_dsp::ParamInfo;
use klirr_dsp::player::{Player, Recording, Tape};
use klirr_dsp::util::db_to_gain;
use klirr_graph::{Bus, BusMut, Processor};

use crate::catalogue::{NodeKind, PLAYER_ACTIONS, Shape};
use crate::nodes::{per_channel, sanitise, stereo};

/// The recordings that are loaded, by the key a player's `sample` setting has for them, shared
/// between the control half (which loads them) and the factory (which gives them to the players it
/// builds). Both live off the audio thread.
#[derive(Clone, Debug, Default)]
pub(crate) struct Recordings(Arc<Mutex<HashMap<String, Arc<Recording>>>>);

impl Recordings {
    pub(crate) fn insert(&self, key: &str, recording: Arc<Recording>) {
        let mut all = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        all.insert(key.to_owned(), recording);
    }

    pub(crate) fn get(&self, key: &str) -> Option<Arc<Recording>> {
        let all = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        all.get(key).cloned()
    }
}

/// The longest block, in frames, of which a rig that is bypassed as a whole plays the recording in
/// full: more than any host asks for at once.
pub(crate) const DRY_FRAMES: usize = 2048;

/// Plays a recording into the signal that goes through it. Bypassed, it stops.
pub struct PlayerNode {
    player: Player,
    /// What it played since the rig last asked, up to [`DRY_FRAMES`]: heard as it is while the
    /// whole rig is bypassed.
    dry: Vec<[f32; 2]>,
    info: Vec<ParamInfo>,
}

impl PlayerNode {
    pub(crate) fn new(shape: &Shape, sample_rate: f32, recording: Option<Arc<Recording>>) -> Self {
        let mut player = Player::new(sample_rate);
        player.swap(&mut recording.map(|r| Tape::new(r, sample_rate)));
        Self {
            player,
            dry: Vec::with_capacity(DRY_FRAMES),
            info: NodeKind::Player.params(shape),
        }
    }

    /// Exchanges the recording with `tape` (made for this sample rate), and stops; afterwards
    /// `tape` holds the previous one. Real-time safe. False, and nothing changes, for one made for
    /// another rate.
    pub fn swap_tape(&mut self, tape: &mut Option<Tape>) -> bool {
        self.player.swap(tape)
    }

    /// Adds what it played since the last call to `out`. Real-time safe.
    pub(crate) fn take_dry(&mut self, out: &mut [[f32; 2]]) {
        for (y, x) in out.iter_mut().zip(self.dry.drain(..)) {
            *y = [y[0] + x[0], y[1] + x[1]];
        }
    }

    /// What the UI shows: whether it plays (0 or 1), where, and how long the recording is (both in
    /// seconds). None while there is no recording in it.
    pub fn status(&self) -> Option<[f32; 3]> {
        let p = &self.player;
        let playing = f32::from(u8::from(p.is_playing()));
        p.is_loaded().then(|| [playing, p.position(), p.len()])
    }
}

impl Processor for PlayerNode {
    fn process(&mut self, inputs: &[Bus<'_>], outputs: &mut [BusMut<'_>], frames: usize) {
        let Self { player, dry, .. } = self;
        let mut next = |player: &mut Player| {
            let frame = player.next_frame();
            if dry.len() < DRY_FRAMES {
                dry.push(frame); // there is room: it never allocates
            }
            frame
        };
        if outputs.first().is_some_and(|o| o.channels() == 2) {
            stereo(inputs, outputs, frames, |[l, r]| {
                let [a, b] = next(player);
                [l + a, r + b]
            });
        } else {
            let player = std::slice::from_mut(player);
            per_channel(player, inputs, outputs, frames, |p, x| {
                let [a, b] = next(p);
                x + 0.5 * (a + b)
            });
        }
    }

    fn reset(&mut self) {
        self.player.halt();
    }

    fn set_param(&mut self, index: usize, value: f32) {
        let Some(v) = sanitise(&self.info, index, value) else {
            return;
        };
        match index {
            0 => self.player.set_level(db_to_gain(v)),
            _ => self.player.set_looped(v >= 0.5),
        }
    }

    fn action(&mut self, index: usize) {
        match PLAYER_ACTIONS.get(index) {
            Some(&"play") => self.player.play(),
            Some(&"stop") => self.player.stop(),
            _ => {}
        }
    }
}
