//! The looper node.

use std::collections::TryReserveError;

use klirr_dsp::ParamInfo;
use klirr_dsp::looper::{Looper, LooperState, LooperUndo, MAX_LOOP_SECONDS};
use klirr_dsp::util::db_to_gain;
use klirr_graph::{Bus, BusMut, Processor};

use crate::catalogue::{LOOPER_ACTIONS, NodeKind, Shape};
use crate::nodes::{per_channel, sanitise, stereo};

/// The looper pedal. Bypassed, it stops, and keeps its loop.
pub struct LooperNode {
    looper: Looper,
    sample_rate: f32,
    info: Vec<ParamInfo>,
}

impl LooperNode {
    pub(crate) fn new(shape: &Shape, sample_rate: f32) -> Result<Self, TryReserveError> {
        Ok(Self {
            looper: Looper::new(shape.channels(), sample_rate)?,
            sample_rate,
            info: NodeKind::Looper.params(shape),
        })
    }

    /// What the UI shows: the state (0 = empty, 1 = recording, 2 = playing, 3 = overdubbing,
    /// 4 = stopped), where it plays, how long the loop is (so far) and may get (all in seconds),
    /// and what undo would do (0 = nothing, 1 = undo, 2 = redo).
    pub fn status(&self) -> [f32; 5] {
        let l = &self.looper;
        let state = match l.state() {
            LooperState::Empty => 0.0,
            LooperState::Recording => 1.0,
            LooperState::Playing => 2.0,
            LooperState::Overdubbing => 3.0,
            LooperState::Stopped => 4.0,
        };
        let undo = match l.undo_state() {
            LooperUndo::Nothing => 0.0,
            LooperUndo::Undo => 1.0,
            LooperUndo::Redo => 2.0,
        };
        let seconds = |samples: usize| samples as f32 / self.sample_rate;
        [
            state,
            seconds(l.position()),
            seconds(l.len()),
            MAX_LOOP_SECONDS,
            undo,
        ]
    }
}

impl Processor for LooperNode {
    fn process(&mut self, inputs: &[Bus<'_>], outputs: &mut [BusMut<'_>], frames: usize) {
        let looper = &mut self.looper;
        if outputs.first().is_some_and(|o| o.channels() == 2) {
            stereo(inputs, outputs, frames, |x| looper.process(x));
        } else {
            let looper = std::slice::from_mut(looper);
            per_channel(looper, inputs, outputs, frames, |l, x| l.process([x])[0]);
        }
    }

    fn reset(&mut self) {
        self.looper.halt();
    }

    fn set_param(&mut self, index: usize, value: f32) {
        if let Some(v) = sanitise(&self.info, index, value) {
            self.looper.set_level(db_to_gain(v));
        }
    }

    fn action(&mut self, index: usize) {
        match LOOPER_ACTIONS.get(index) {
            Some(&"press") => self.looper.press(),
            Some(&"stop") => self.looper.stop(),
            Some(&"undo") => self.looper.undo(),
            Some(&"clear") => self.looper.clear(),
            _ => {}
        }
    }
}
