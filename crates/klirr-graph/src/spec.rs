//! What a node type looks like from outside: its ports and parameters, and the factory that
//! builds it.

use std::collections::BTreeMap;

use crate::Processor;
use crate::description::ConfigValue;

/// A node's configuration, by key (sorted, so it has one canonical form).
pub type Config = BTreeMap<String, ConfigValue>;

/// Whether a port takes audio in or gives it out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
    /// An input (a jack the signal enters).
    In,
    /// An output.
    Out,
}

/// One port (jack) of a node.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PortSpec {
    /// Stable id, unique on its node: `in`, `out`, `in2`, `out_a`, ...
    pub id: String,
    /// In or out.
    pub direction: Direction,
    /// 1 (mono) or 2 (stereo).
    pub channels: usize,
    /// For a port bound to the audio device: its first device channel. Such a port takes no
    /// cable. An input fed by the device belongs to an input node; an output summed into the
    /// device belongs to an output node.
    pub device: Option<usize>,
}

impl PortSpec {
    /// A mono or stereo input that takes a cable.
    pub fn input(id: &str, channels: usize) -> Self {
        Self {
            id: id.to_owned(),
            direction: Direction::In,
            channels,
            device: None,
        }
    }

    /// A mono or stereo output that takes a cable.
    pub fn output(id: &str, channels: usize) -> Self {
        Self {
            id: id.to_owned(),
            direction: Direction::Out,
            channels,
            device: None,
        }
    }

    /// An input fed from the device, starting at `first_channel`.
    pub fn device_input(id: &str, channels: usize, first_channel: usize) -> Self {
        Self {
            device: Some(first_channel),
            ..Self::input(id, channels)
        }
    }

    /// An output summed into the device, starting at `first_channel`.
    pub fn device_output(id: &str, channels: usize, first_channel: usize) -> Self {
        Self {
            device: Some(first_channel),
            ..Self::output(id, channels)
        }
    }
}

/// The outside of one node: its ports and the names of its parameters and actions.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct NodeSpec {
    /// Every port. The processor sees its inputs and its outputs each in this order.
    pub ports: Vec<PortSpec>,
    /// Parameter names; a parameter's index is its position here.
    pub params: Vec<String>,
    /// What the node can be told to do, by name; an action's index is its position here. Unlike a
    /// parameter, an action has no value that a description could hold.
    pub actions: Vec<String>,
    /// The node holds sound that must not get lost (a recorded loop). It stays in the graph even
    /// when it is not on a path from a device input to a device output, and what it plays into
    /// a device output is heard without an input.
    pub holds_sound: bool,
}

impl NodeSpec {
    /// The input ports, in order.
    pub fn inputs(&self) -> impl Iterator<Item = &PortSpec> {
        self.ports.iter().filter(|p| p.direction == Direction::In)
    }

    /// The output ports, in order.
    pub fn outputs(&self) -> impl Iterator<Item = &PortSpec> {
        self.ports.iter().filter(|p| p.direction == Direction::Out)
    }
}

/// The node catalogue: which node types exist, what they look like and how to build them.
pub trait Factory: Send {
    /// The ports and parameters of `node_type` with `config`.
    ///
    /// # Errors
    ///
    /// A message if the type is unknown or the configuration invalid.
    fn spec(&self, node_type: &str, config: &Config) -> Result<NodeSpec, String>;

    /// Builds a processor for `node_type` with `config` (already accepted by
    /// [`Factory::spec`]). Called off the audio thread; may allocate.
    ///
    /// # Errors
    ///
    /// A message if it cannot be built.
    fn build(
        &self,
        node_type: &str,
        config: &Config,
        sample_rate: f32,
    ) -> Result<Box<dyn Processor>, String>;
}
