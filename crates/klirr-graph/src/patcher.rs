//! Compiling a description into a topology, off the audio thread.

use std::collections::HashMap;
use std::fmt;
use std::ops::Range;

use crate::align::Align;
use crate::description::Description;
use crate::ramp::Ramp;
use crate::spec::{Direction, Factory, NodeSpec};
use crate::{BLOCK, BYPASS_FADE_MS, Handle, MAX_NODES, MAX_PORTS, Processor};

/// Why a description was refused.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum GraphError {
    /// The text is not a description.
    Json(String),
    /// More than [`MAX_NODES`] nodes.
    TooManyNodes(usize),
    /// A node has an empty id.
    EmptyId,
    /// Two nodes share an id.
    DuplicateId(String),
    /// The catalogue does not accept a node's type or configuration.
    BadNode {
        /// Node id.
        node: String,
        /// What the catalogue said.
        reason: String,
    },
    /// A cable names a node that does not exist.
    UnknownNode(String),
    /// A cable names a port that does not exist, points the wrong way or belongs to the device.
    BadPort {
        /// Node id.
        node: String,
        /// Port id.
        port: String,
        /// What is wrong with it.
        reason: &'static str,
    },
    /// A second cable on one jack.
    PortTaken {
        /// Node id.
        node: String,
        /// Port id.
        port: String,
    },
    /// The cables form a loop through this node.
    Cycle(String),
    /// A parameter the node does not have.
    UnknownParam {
        /// Node id.
        node: String,
        /// Parameter name.
        param: String,
    },
    /// A parameter value that is not a finite number.
    BadValue {
        /// Node id.
        node: String,
        /// Parameter name.
        param: String,
    },
}

impl fmt::Display for GraphError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Json(e) => write!(f, "not a graph description: {e}"),
            Self::TooManyNodes(n) => write!(f, "{n} nodes; at most {MAX_NODES} are allowed"),
            Self::EmptyId => f.write_str("a node has an empty id"),
            Self::DuplicateId(id) => write!(f, "two nodes have the id \"{id}\""),
            Self::BadNode { node, reason } => write!(f, "node \"{node}\": {reason}"),
            Self::UnknownNode(id) => write!(f, "a cable names the unknown node \"{id}\""),
            Self::BadPort { node, port, reason } => {
                write!(f, "port \"{port}\" of node \"{node}\" {reason}")
            }
            Self::PortTaken { node, port } => {
                write!(
                    f,
                    "port \"{port}\" of node \"{node}\" has more than one cable"
                )
            }
            Self::Cycle(id) => write!(f, "the cables form a loop through node \"{id}\""),
            Self::UnknownParam { node, param } => {
                write!(f, "node \"{node}\" has no parameter \"{param}\"")
            }
            Self::BadValue { node, param } => {
                write!(
                    f,
                    "parameter \"{param}\" of node \"{node}\" is not a finite number"
                )
            }
        }
    }
}

impl std::error::Error for GraphError {}

/// Where an input port's audio comes from.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Source {
    /// Nothing is plugged in.
    Silence,
    /// Output port `index` of an earlier node, with its channel count.
    Port { index: usize, channels: usize },
    /// The device, from this channel on.
    Device(usize),
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct InPort {
    pub channels: usize,
    pub source: Source,
    /// The averaging buffer, for a stereo source on a mono port.
    pub downmix: Option<usize>,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct OutPort {
    pub channels: usize,
    pub device: Option<usize>,
    /// The delay it passes, if it meets paths that can be slower.
    pub align: Option<usize>,
}

pub(crate) struct Node {
    pub handle: Handle,
    pub id: String,
    pub node_type: String,
    /// Type and configuration: a processor is only reused for the same kind.
    pub kind: String,
    /// None until the executor moves the live processor in (for a node that stays), or if
    /// that failed (the node then passes its first input through).
    pub processor: Option<Box<dyn Processor>>,
    pub inputs: Range<usize>,
    pub outputs: Range<usize>,
    pub bypass: Ramp,
    /// Fully bypassed: the processor is reset and not run.
    pub parked: bool,
    /// Latency from the device input to this node's outputs (before they are aligned with
    /// other paths), in samples.
    pub latency: usize,
}

/// Nodes in signal order with their ports and preallocated buffers.
pub(crate) struct Topology {
    pub nodes: Vec<Node>,
    pub inputs: Vec<InPort>,
    pub outputs: Vec<OutPort>,
    /// One per output port, `BLOCK` samples per channel.
    pub buffers: Vec<Vec<f32>>,
    /// Averaging buffers, `BLOCK` samples each.
    pub downmix: Vec<Vec<f32>>,
    /// The delays of output ports.
    pub aligns: Vec<Align>,
}

impl Topology {
    pub(crate) fn empty() -> Self {
        Self {
            nodes: Vec::new(),
            inputs: Vec::new(),
            outputs: Vec::new(),
            buffers: Vec::new(),
            downmix: Vec::new(),
            aligns: Vec::new(),
        }
    }

    /// Makes room to align output ports that meet: (port, its latency with no node bypassed).
    /// Bypasses change latencies while audio runs, so each port may have to wait for all of
    /// the slowest other one.
    fn align(&mut self, ports: &[(usize, usize)], sample_rate: f32) {
        for &(port, _) in ports {
            let others = ports.iter().filter(|p| p.0 != port);
            let most = others.map(|p| p.1).max().unwrap_or(0);
            if most > 0 {
                let out = &mut self.outputs[port];
                out.align = Some(self.aligns.len());
                self.aligns
                    .push(Align::new(out.channels, most, sample_rate));
            }
        }
    }
}

/// A compiled graph on its way to the [`crate::Executor`], and back.
///
/// Built by [`Patcher::compile`] and handed to [`crate::Executor::submit`]. It comes back
/// from [`crate::Executor::take_retired`] holding the topology it replaced and the processors
/// of removed nodes; drop it there, off the audio thread.
pub struct Patch {
    pub(crate) topology: Topology,
    /// Parameter values for nodes that stay: (node index, parameter index, value).
    pub(crate) params: Vec<(usize, usize, f32)>,
    /// Patches submitted while this one waited, applied right after it.
    pub(crate) next: Option<Box<Patch>>,
}

impl Patch {
    /// Number of nodes that will be processed (nodes off every input → output path are left
    /// out).
    pub fn node_count(&self) -> usize {
        self.topology.nodes.len()
    }

    /// The ids of the processed nodes, in signal order.
    pub fn node_ids(&self) -> impl Iterator<Item = &str> {
        self.topology.nodes.iter().map(|n| n.id.as_str())
    }

    /// Detaches the patch chained after this one. Retired patches come back as one chain;
    /// dropping the first drops them all.
    pub fn take_next(&mut self) -> Option<Box<Patch>> {
        self.next.take()
    }
}

impl fmt::Debug for Patch {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Patch")
            .field("nodes", &self.topology.nodes.len())
            .finish_non_exhaustive()
    }
}

/// What the patcher remembers of a node in the live graph.
#[derive(Clone, Debug)]
struct Known {
    handle: Handle,
    kind: String,
    params: Vec<String>,
    actions: Vec<String>,
    /// Its processor's latency, which the executor has by then.
    latency: usize,
}

/// Compiles descriptions into [`Patch`]es, off the audio thread.
///
/// It remembers the nodes of the last graph it compiled, so a node that keeps its id, type
/// and configuration keeps its processor (and its sound: a delay tail, a warm amp). Every
/// patch it compiles must be submitted to the executor, in order.
pub struct Patcher {
    factory: Box<dyn Factory>,
    sample_rate: f32,
    known: HashMap<String, Known>,
    next_handle: u32,
}

impl fmt::Debug for Patcher {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Patcher")
            .field("sample_rate", &self.sample_rate)
            .field("nodes", &self.known.len())
            .finish_non_exhaustive()
    }
}

impl Patcher {
    /// A patcher building nodes from `factory` for `sample_rate`.
    pub fn new(factory: Box<dyn Factory>, sample_rate: f32) -> Self {
        Self {
            factory,
            sample_rate,
            known: HashMap::new(),
            next_handle: 1,
        }
    }

    /// The node catalogue.
    pub fn factory(&self) -> &dyn Factory {
        &*self.factory
    }

    /// The sample rate processors are built for.
    pub fn sample_rate(&self) -> f32 {
        self.sample_rate
    }

    /// The handle of the node with `id` in the last compiled graph.
    pub fn handle(&self, id: &str) -> Option<Handle> {
        self.known.get(id).map(|k| k.handle)
    }

    /// The handle and parameter index of parameter `name` of node `id`.
    pub fn param(&self, id: &str, name: &str) -> Option<(Handle, usize)> {
        let k = self.known.get(id)?;
        let index = k.params.iter().position(|p| p == name)?;
        Some((k.handle, index))
    }

    /// The handle and action index of action `name` of node `id`.
    pub fn action(&self, id: &str, name: &str) -> Option<(Handle, usize)> {
        let k = self.known.get(id)?;
        let index = k.actions.iter().position(|a| a == name)?;
        Some((k.handle, index))
    }

    /// Parses `json` and compiles it; see [`Patcher::compile`].
    ///
    /// # Errors
    ///
    /// If `json` is not a valid description.
    pub fn compile_json(&mut self, json: &str) -> Result<Box<Patch>, GraphError> {
        let description =
            Description::from_json(json).map_err(|e| GraphError::Json(e.to_string()))?;
        self.compile(&description)
    }

    /// Validates `description`, sorts it into signal order, builds the processors of new
    /// nodes and preallocates every buffer. Allocates; call it off the audio thread.
    ///
    /// Nodes that are not on a path from a device input to a device output are left out, apart
    /// from those that hold sound ([`NodeSpec::holds_sound`]).
    ///
    /// # Errors
    ///
    /// If the description is invalid: see [`GraphError`]. Nothing changes then.
    pub fn compile(&mut self, description: &Description) -> Result<Box<Patch>, GraphError> {
        let nodes = &description.nodes;
        if nodes.len() > MAX_NODES {
            return Err(GraphError::TooManyNodes(nodes.len()));
        }
        let mut index_of: HashMap<&str, usize> = HashMap::new();
        let mut specs: Vec<NodeSpec> = Vec::with_capacity(nodes.len());
        for (i, node) in nodes.iter().enumerate() {
            if node.id.is_empty() {
                return Err(GraphError::EmptyId);
            }
            if index_of.insert(&node.id, i).is_some() {
                return Err(GraphError::DuplicateId(node.id.clone()));
            }
            let bad = |reason: String| GraphError::BadNode {
                node: node.id.clone(),
                reason,
            };
            let spec = self
                .factory
                .spec(&node.node_type, &node.config)
                .map_err(bad)?;
            check_spec(&spec).map_err(|r| bad(r.to_owned()))?;
            for (name, value) in &node.params {
                if !spec.params.iter().any(|p| p == name) {
                    return Err(GraphError::UnknownParam {
                        node: node.id.clone(),
                        param: name.clone(),
                    });
                }
                if !value.is_finite() {
                    return Err(GraphError::BadValue {
                        node: node.id.clone(),
                        param: name.clone(),
                    });
                }
            }
            specs.push(spec);
        }

        // Resolve cables: (from node, output index) → (to node, input index).
        let mut feeds: HashMap<(usize, usize), (usize, usize)> = HashMap::new();
        let mut taken_outputs: HashMap<(usize, usize), ()> = HashMap::new();
        for cable in &description.cables {
            let (from, out_index) = resolve(&index_of, &specs, &cable.from, Direction::Out)?;
            let (to, in_index) = resolve(&index_of, &specs, &cable.to, Direction::In)?;
            if taken_outputs.insert((from, out_index), ()).is_some() {
                return Err(GraphError::PortTaken {
                    node: cable.from.node.clone(),
                    port: cable.from.port.clone(),
                });
            }
            if feeds.insert((to, in_index), (from, out_index)).is_some() {
                return Err(GraphError::PortTaken {
                    node: cable.to.node.clone(),
                    port: cable.to.port.clone(),
                });
            }
        }

        let order =
            sort(nodes.len(), &feeds).map_err(|i| GraphError::Cycle(nodes[i].id.clone()))?;
        let keep = in_use(&specs, &feeds);

        // Build the topology in signal order.
        let mut topology = Topology::empty();
        let mut params = Vec::new();
        let mut known = HashMap::new();
        // Output port index of (description node, output index).
        let mut out_port_of: HashMap<(usize, usize), usize> = HashMap::new();
        // Latency at each output port, with no node bypassed.
        let mut slowest: Vec<usize> = Vec::new();
        for &d in order.iter().filter(|&&d| keep[d]) {
            let node = &nodes[d];
            let spec = &specs[d];
            let kind = format!(
                "{}|{}",
                node.node_type,
                serde_json::to_string(&node.config).unwrap_or_default()
            );
            let previous = self.known.get(&node.id).filter(|k| k.kind == kind);
            let handle = match previous {
                Some(k) => k.handle,
                None => {
                    let h = Handle(self.next_handle);
                    self.next_handle = self.next_handle.wrapping_add(1).max(1);
                    h
                }
            };
            let node_index = topology.nodes.len();
            let param_values = node.params.iter().map(|(name, &value)| {
                let index = spec.params.iter().position(|p| p == name).unwrap_or(0);
                (index, value as f32)
            });
            let (processor, own_latency) = if let Some(k) = previous {
                params.extend(param_values.map(|(i, v)| (node_index, i, v)));
                (None, k.latency)
            } else {
                let mut p = self
                    .factory
                    .build(&node.node_type, &node.config, self.sample_rate)
                    .map_err(|reason| GraphError::BadNode {
                        node: node.id.clone(),
                        reason,
                    })?;
                for (i, v) in param_values {
                    p.set_param(i, v);
                }
                p.reset();
                let latency = p.latency();
                (Some(p), latency)
            };

            let first_in = topology.inputs.len();
            let mut meeting = Vec::new();
            for (k, port) in spec.inputs().enumerate() {
                let source = match (port.device, feeds.get(&(d, k))) {
                    (Some(channel), _) => Source::Device(channel),
                    (None, Some(&(from, out))) => match out_port_of.get(&(from, out)) {
                        Some(&index) => Source::Port {
                            index,
                            channels: topology.outputs[index].channels,
                        },
                        // The source was left out (not on a path): silence.
                        None => Source::Silence,
                    },
                    (None, None) => Source::Silence,
                };
                if let Source::Port { index, .. } = source {
                    meeting.push((index, slowest[index]));
                }
                let downmix = match source {
                    Source::Port { channels: 2, .. } if port.channels == 1 => {
                        topology.downmix.push(vec![0.0; BLOCK]);
                        Some(topology.downmix.len() - 1)
                    }
                    _ => None,
                };
                topology.inputs.push(InPort {
                    channels: port.channels,
                    source,
                    downmix,
                });
            }
            topology.align(&meeting, self.sample_rate);
            let at_input = meeting.iter().map(|p| p.1).max().unwrap_or(0);
            let first_out = topology.outputs.len();
            for (k, port) in spec.outputs().enumerate() {
                out_port_of.insert((d, k), topology.outputs.len());
                topology.outputs.push(OutPort {
                    channels: port.channels,
                    device: port.device,
                    align: None,
                });
                slowest.push(at_input + own_latency);
                topology.buffers.push(vec![0.0; BLOCK * port.channels]);
            }
            let bypass = if node.bypass { 1.0 } else { 0.0 };
            topology.nodes.push(Node {
                handle,
                id: node.id.clone(),
                node_type: node.node_type.clone(),
                kind: kind.clone(),
                parked: node.bypass && processor.is_some(),
                processor,
                inputs: first_in..topology.inputs.len(),
                outputs: first_out..topology.outputs.len(),
                bypass: Ramp::new(bypass, BYPASS_FADE_MS, self.sample_rate),
                latency: 0,
            });
            known.insert(
                node.id.clone(),
                Known {
                    handle,
                    kind,
                    params: spec.params.clone(),
                    actions: spec.actions.clone(),
                    latency: own_latency,
                },
            );
        }
        let device_outputs: Vec<(usize, usize)> = (0..topology.outputs.len())
            .filter(|&i| topology.outputs[i].device.is_some())
            .map(|i| (i, slowest[i]))
            .collect();
        topology.align(&device_outputs, self.sample_rate);
        self.known = known;
        Ok(Box::new(Patch {
            topology,
            params,
            next: None,
        }))
    }
}

/// Checks the limits and the shape of a node's ports.
fn check_spec(spec: &NodeSpec) -> Result<(), &'static str> {
    if spec.inputs().count() > MAX_PORTS || spec.outputs().count() > MAX_PORTS {
        return Err("has too many ports");
    }
    for (i, port) in spec.ports.iter().enumerate() {
        if !(1..=2).contains(&port.channels) {
            return Err("has a port that is neither mono nor stereo");
        }
        if spec.ports[..i].iter().any(|p| p.id == port.id) {
            return Err("has two ports with one id");
        }
    }
    Ok(())
}

/// Finds a cable end: the node's index and the port's index among the node's ports of
/// `direction`.
fn resolve(
    index_of: &HashMap<&str, usize>,
    specs: &[NodeSpec],
    end: &crate::description::Endpoint,
    direction: Direction,
) -> Result<(usize, usize), GraphError> {
    let &node = index_of
        .get(end.node.as_str())
        .ok_or_else(|| GraphError::UnknownNode(end.node.clone()))?;
    let bad = |reason| GraphError::BadPort {
        node: end.node.clone(),
        port: end.port.clone(),
        reason,
    };
    let port = specs[node]
        .ports
        .iter()
        .find(|p| p.id == end.port)
        .ok_or_else(|| bad("does not exist"))?;
    if port.direction != direction {
        return Err(bad(match direction {
            Direction::Out => "is an input, not an output",
            Direction::In => "is an output, not an input",
        }));
    }
    if port.device.is_some() {
        return Err(bad("belongs to the audio device and takes no cable"));
    }
    let index = specs[node]
        .ports
        .iter()
        .filter(|p| p.direction == direction)
        .position(|p| p.id == end.port)
        .unwrap_or(0);
    Ok((node, index))
}

/// Topological order (Kahn); among ready nodes the earliest in the description goes first,
/// so the order is deterministic. On a loop, returns a node in it.
fn sort(
    count: usize,
    feeds: &HashMap<(usize, usize), (usize, usize)>,
) -> Result<Vec<usize>, usize> {
    let mut indegree = vec![0_usize; count];
    let mut edges: Vec<Vec<usize>> = vec![Vec::new(); count];
    for (&(to, _), &(from, _)) in feeds {
        indegree[to] += 1;
        edges[from].push(to);
    }
    let mut done = vec![false; count];
    let mut order = Vec::with_capacity(count);
    while order.len() < count {
        let Some(next) = (0..count).find(|&i| !done[i] && indegree[i] == 0) else {
            return Err((0..count).find(|&i| !done[i]).unwrap_or(0));
        };
        done[next] = true;
        order.push(next);
        for &to in &edges[next] {
            indegree[to] -= 1;
        }
    }
    Ok(order)
}

/// Which nodes lie on a path from a device input, or a node that holds sound, to a device output;
/// and all that hold sound.
fn in_use(specs: &[NodeSpec], feeds: &HashMap<(usize, usize), (usize, usize)>) -> Vec<bool> {
    let count = specs.len();
    let reach = |start: &dyn Fn(&NodeSpec) -> bool, forward: bool| {
        let mut seen: Vec<bool> = specs.iter().map(start).collect();
        let mut stack: Vec<usize> = (0..count).filter(|&i| seen[i]).collect();
        while let Some(n) = stack.pop() {
            for (&(to, _), &(from, _)) in feeds {
                let (a, b) = if forward { (from, to) } else { (to, from) };
                if a == n && !seen[b] {
                    seen[b] = true;
                    stack.push(b);
                }
            }
        }
        seen
    };
    let is_source = |s: &NodeSpec| s.holds_sound || s.inputs().any(|p| p.device.is_some());
    let from_source = reach(&is_source, true);
    let to_output = reach(&|s| s.outputs().any(|p| p.device.is_some()), false);
    (0..count)
        .map(|i| specs[i].holds_sound || (from_source[i] && to_output[i]))
        .collect()
}
