//! # klirr-graph
//!
//! The real-time graph executor of **Klirr**: audio processors ("nodes") joined by cables,
//! run in signal order on the audio thread and re-patched while audio plays.
//!
//! The crate is generic: it knows nothing about amps or pedals. A [`Factory`] tells it which
//! node types exist, which ports (jacks) and parameters each has, and builds their
//! [`Processor`]s.
//!
//! ## Two halves
//!
//! - The [`Patcher`] lives off the audio thread. It parses and validates a flat
//!   [`Description`] (the JSON the editor sends), sorts it into signal order, builds the
//!   processors of new nodes and preallocates every buffer. The result is a [`Patch`].
//! - The [`Executor`] lives on the audio thread. [`Executor::submit`] hands it a patch; it
//!   dips the output (about 5 ms out, swap, 5 ms in), moves the processors of nodes that stay
//!   from the old topology into the new one, so a delay tail survives a cable edit, and hands
//!   the old topology with the processors of removed nodes back through
//!   [`Executor::take_retired`], so the audio thread never allocates or frees.
//!
//! ## Signal flow
//!
//! - Each port carries a mono or stereo bus. A cable between a mono and a stereo port is
//!   always allowed: mono is duplicated into both channels, stereo is averaged into one.
//! - Ports bound to a device channel ([`PortSpec::device`]) are not patched with cables: an
//!   input-device port is fed from the host's input, and output-device ports are summed into
//!   the host's output channels, each pair of which passes one safety guard (a limiter).
//! - A bypassed node crossfades its first input straight to its first output over
//!   [`BYPASS_FADE_MS`] (the pedal's footswitch); its other outputs fade to silence.
//! - Where paths meet, in a node with several inputs or at the device's outputs, the faster
//!   ones are delayed to arrive together with the slowest one, so they do not cancel each
//!   other ([`Processor::latency`]).
//!
//! ## Real-time rules
//!
//! [`Executor::process`] never allocates, locks or blocks, and its output does not depend on
//! how the host splits audio into blocks: every ramp runs per sample and chunk boundaries
//! line up with the re-patch dip.

mod align;
mod bus;
mod description;
mod executor;
mod patcher;
mod ramp;
mod spec;

pub use bus::{Bus, BusMut};
pub use description::{Cable, ConfigValue, Description, Endpoint, NodeDescription};
pub use executor::Executor;
pub use patcher::{GraphError, Patch, Patcher};
pub use spec::{Config, Direction, Factory, NodeSpec, PortSpec};

use std::any::Any;

/// Most nodes a graph may hold: the editor's 64, and two more around each for every lane it is
/// in (up to four), which switch the lane on and off.
pub const MAX_NODES: usize = 64 * (1 + 2 * 4);
/// Most input (and most output) ports a node may have.
pub const MAX_PORTS: usize = 8;
/// The executor runs the graph in pieces of at most this many frames.
pub const BLOCK: usize = 128;
/// Length of each half of the re-patch dip (fade out, then fade in), in milliseconds.
pub const REPATCH_FADE_MS: f32 = 5.0;
/// Length of the bypass crossfade, in milliseconds.
pub const BYPASS_FADE_MS: f32 = 10.0;

/// Identifies a node for as long as its id keeps the same type and configuration.
///
/// Handles are assigned by the [`Patcher`]; parameter and bypass changes address nodes by
/// handle, so the audio thread never compares strings for them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Handle(pub u32);

/// An audio processor: one node of the graph.
///
/// `inputs` and `outputs` follow the order of the node's input and output ports in its
/// [`NodeSpec`]; each bus has the channel count its port declares and `frames` samples.
/// Implementations must be real-time safe: no allocation, locks or blocking in
/// [`Processor::process`], [`Processor::reset`] or [`Processor::set_param`].
pub trait Processor: AsAny + Send {
    /// Processes `frames` samples from `inputs` into `outputs`. Every output must be written.
    fn process(&mut self, inputs: &[Bus<'_>], outputs: &mut [BusMut<'_>], frames: usize);

    /// Clears the audio state (tails, filters) and jumps every parameter to its target.
    fn reset(&mut self);

    /// Processing latency in samples, from the inputs to the outputs. Parallel paths are
    /// aligned by it. It must stay the same for as long as the processor lives.
    fn latency(&self) -> usize {
        0
    }

    /// Sets parameter `index` (its position in [`NodeSpec::params`]). Changes should glide.
    fn set_param(&mut self, index: usize, value: f32) {
        let _ = (index, value);
    }

    /// Does action `index` (its position in [`NodeSpec::actions`]).
    fn action(&mut self, index: usize) {
        let _ = index;
    }
}

/// Lets a host reach the concrete type behind a `dyn Processor` (for meters and the like).
/// Implemented for every `'static` type.
pub trait AsAny {
    /// `self` as [`Any`].
    fn as_any(&self) -> &dyn Any;
    /// `self` as mutable [`Any`].
    fn as_any_mut(&mut self) -> &mut dyn Any;
}

impl<T: Any> AsAny for T {
    fn as_any(&self) -> &dyn Any {
        self
    }
    fn as_any_mut(&mut self) -> &mut dyn Any {
        self
    }
}

/// The concrete processor behind `processor`, if it is a `T`.
pub fn downcast_mut<T: Any>(processor: &mut dyn Processor) -> Option<&mut T> {
    AsAny::as_any_mut(processor).downcast_mut::<T>()
}

/// The concrete processor behind `processor`, if it is a `T`.
pub fn downcast_ref<T: Any>(processor: &dyn Processor) -> Option<&T> {
    AsAny::as_any(processor).downcast_ref::<T>()
}
