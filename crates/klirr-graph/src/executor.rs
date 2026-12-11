//! Running a topology on the audio thread.

use std::fmt;

use crate::bus::{Bus, BusMut};
use crate::patcher::{Node, Patch, Source, Topology};
use crate::ramp::Ramp;
use crate::{BLOCK, Handle, MAX_PORTS, Processor, REPATCH_FADE_MS};

/// Runs a compiled graph. Lives on the audio thread.
///
/// Everything but [`Executor::new`] is real-time safe: nothing allocates, locks or frees.
pub struct Executor {
    topology: Topology,
    /// Patches waiting for the dip to reach silence, chained through `Patch::next`.
    pending: Option<Box<Patch>>,
    /// Replaced topologies, for the host to free off the audio thread.
    retired: Option<Box<Patch>>,
    /// Output gain that dips to silence around a re-patch.
    dip: Ramp,
    guards: Vec<Box<dyn Processor>>,
    device_in: Vec<Vec<f32>>,
    device_out: Vec<Vec<f32>>,
    guard_out: Vec<f32>,
    zeros: Vec<f32>,
    gains: Vec<f32>,
    dip_gains: Vec<f32>,
    latency: usize,
    generation: u64,
}

impl fmt::Debug for Executor {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Executor")
            .field("nodes", &self.topology.nodes.len())
            .field("device_inputs", &self.device_in.len())
            .field("device_outputs", &self.device_out.len())
            .field("latency", &self.latency)
            .finish_non_exhaustive()
    }
}

impl Executor {
    /// An executor with an empty graph (silence) for `device_inputs` input and
    /// `device_outputs` output channels. `guards` are the safety processors the output passes
    /// last, one for each pair of output channels (one stereo input, one stereo output; mono
    /// for a last channel without a partner). Allocates.
    pub fn new(
        sample_rate: f32,
        device_inputs: usize,
        device_outputs: usize,
        guards: Vec<Box<dyn Processor>>,
    ) -> Self {
        Self {
            topology: Topology::empty(),
            pending: None,
            retired: None,
            dip: Ramp::new(1.0, REPATCH_FADE_MS, sample_rate),
            guards,
            device_in: vec![vec![0.0; BLOCK]; device_inputs],
            device_out: vec![vec![0.0; BLOCK]; device_outputs],
            guard_out: vec![0.0; 2 * BLOCK],
            zeros: vec![0.0; BLOCK],
            gains: vec![0.0; BLOCK],
            dip_gains: vec![1.0; BLOCK],
            latency: 0,
            generation: 0,
        }
    }

    /// Number of device input channels.
    pub fn device_inputs(&self) -> usize {
        self.device_in.len()
    }

    /// Number of device output channels.
    pub fn device_outputs(&self) -> usize {
        self.device_out.len()
    }

    /// Latency of the live graph in samples: the longest path from a device input to a
    /// device output. Bypassed nodes count as none.
    pub fn latency(&self) -> usize {
        self.latency
    }

    /// Counts the topology swaps, so a host can notice that the graph changed.
    pub fn generation(&self) -> u64 {
        self.generation
    }

    /// Whether a submitted patch is still waiting for the dip.
    pub fn has_pending(&self) -> bool {
        self.pending.is_some()
    }

    /// Hands in a patch. The output dips to silence over [`REPATCH_FADE_MS`], the topology
    /// is swapped, and it comes back up. Patches submitted meanwhile are applied in order at
    /// the same moment. Real-time safe.
    pub fn submit(&mut self, patch: Box<Patch>) {
        append(&mut self.pending, patch);
        self.dip.set_target(0.0);
    }

    /// Swaps `patch` in at once, without the dip (for setting up, before audio runs).
    pub fn install(&mut self, patch: Box<Patch>) {
        append(&mut self.pending, patch);
        self.apply_pending();
        self.dip.set_target(1.0);
        self.dip.settle();
    }

    /// The replaced topologies, holding the processors of removed nodes. Drop them off the
    /// audio thread.
    pub fn take_retired(&mut self) -> Option<Box<Patch>> {
        self.retired.take()
    }

    /// Sets a parameter of the node with `handle`, in the live graph and in a waiting patch.
    /// Returns false if no node has that handle.
    pub fn set_param(&mut self, handle: Handle, index: usize, value: f32) -> bool {
        let mut found = false;
        for node in self
            .topology
            .nodes
            .iter_mut()
            .filter(|n| n.handle == handle)
        {
            if let Some(p) = node.processor.as_mut() {
                p.set_param(index, value);
            }
            found = true;
        }
        let mut next = self.pending.as_deref_mut();
        while let Some(patch) = next {
            for (i, node) in patch.topology.nodes.iter_mut().enumerate() {
                if node.handle != handle {
                    continue;
                }
                found = true;
                match node.processor.as_mut() {
                    Some(p) => p.set_param(index, value),
                    // The live processor moves over: keep the patch from setting it back.
                    None => {
                        for entry in patch.params.iter_mut() {
                            if entry.0 == i && entry.1 == index {
                                entry.2 = value;
                            }
                        }
                    }
                }
            }
            next = patch.next.as_deref_mut();
        }
        found
    }

    /// Has the node with `handle` do an action. Returns false if no node has that handle, or it
    /// is bypassed: what it does would not be heard.
    pub fn action(&mut self, handle: Handle, index: usize) -> bool {
        let act = |nodes: &mut [Node]| {
            let node = nodes
                .iter_mut()
                .find(|n| n.handle == handle && n.processor.is_some())?;
            let on = node.bypass.target() == 0.0;
            if on {
                node.processor.as_mut()?.action(index);
            }
            Some(on)
        };
        if let Some(done) = act(&mut self.topology.nodes) {
            return done;
        }
        let mut next = self.pending.as_deref_mut();
        while let Some(patch) = next {
            if let Some(done) = act(&mut patch.topology.nodes) {
                return done;
            }
            next = patch.next.as_deref_mut();
        }
        false
    }

    /// Bypasses (footswitch off) or engages the node with `handle`; the change crossfades
    /// over [`crate::BYPASS_FADE_MS`]. Returns false if no node has that handle.
    pub fn set_bypass(&mut self, handle: Handle, bypass: bool) -> bool {
        let target = if bypass { 1.0 } else { 0.0 };
        let mut found = false;
        for node in self
            .topology
            .nodes
            .iter_mut()
            .filter(|n| n.handle == handle)
        {
            node.bypass.set_target(target);
            if !bypass {
                node.parked = false;
            }
            found = true;
        }
        let mut next = self.pending.as_deref_mut();
        while let Some(patch) = next {
            for node in patch
                .topology
                .nodes
                .iter_mut()
                .filter(|n| n.handle == handle)
            {
                node.bypass.set_target(target);
                node.bypass.settle();
                node.parked = bypass && node.processor.is_some();
                found = true;
            }
            next = patch.next.as_deref_mut();
        }
        self.update_latency();
        found
    }

    /// The handle and type of the live node with `id`.
    pub fn find(&self, id: &str) -> Option<(Handle, &str)> {
        self.topology
            .nodes
            .iter()
            .find(|n| n.id == id)
            .map(|n| (n.handle, n.node_type.as_str()))
    }

    /// The processor of the node with `handle`: in the live graph, or in a waiting patch for
    /// a node that patch adds.
    pub fn node_mut(&mut self, handle: Handle) -> Option<&mut dyn Processor> {
        let find = |nodes: &[Node]| {
            nodes
                .iter()
                .position(|n| n.handle == handle && n.processor.is_some())
        };
        if let Some(i) = find(&self.topology.nodes) {
            let p = self.topology.nodes[i].processor.as_deref_mut()?;
            return Some(p);
        }
        let mut next = self.pending.as_deref_mut();
        while let Some(patch) = next {
            if let Some(i) = find(&patch.topology.nodes) {
                let p = patch.topology.nodes[i].processor.as_deref_mut()?;
                return Some(p);
            }
            next = patch.next.as_deref_mut();
        }
        None
    }

    /// The live nodes in signal order: id, type and processor.
    pub fn nodes_mut(&mut self) -> impl Iterator<Item = (&str, &str, &mut dyn Processor)> {
        self.topology.nodes.iter_mut().filter_map(|n| {
            let p: &mut dyn Processor = n.processor.as_deref_mut()?;
            Some((n.id.as_str(), n.node_type.as_str(), p))
        })
    }

    /// The safety processors, one per pair of device output channels.
    pub fn guards_mut(&mut self) -> impl Iterator<Item = &mut dyn Processor> {
        self.guards
            .iter_mut()
            .map(|g| &mut **g as &mut dyn Processor)
    }

    /// Clears all audio state, applies a waiting patch at once and finishes every fade.
    pub fn reset(&mut self) {
        self.apply_pending();
        self.dip.set_target(1.0);
        self.dip.settle();
        for node in &mut self.topology.nodes {
            node.bypass.settle();
            node.parked = node.bypass.value() == 1.0 && node.processor.is_some();
            if let Some(p) = node.processor.as_mut() {
                p.reset();
            }
        }
        for a in &mut self.topology.aligns {
            a.reset();
        }
        for g in &mut self.guards {
            g.reset();
        }
    }

    /// Processes one block. `inputs` holds one slice per device input channel (missing ones
    /// are silent) and `outputs` one per device output channel; the block is as long as the
    /// shortest slice. Real-time safe.
    pub fn process(&mut self, inputs: &[&[f32]], outputs: &mut [&mut [f32]]) {
        let frames = outputs
            .iter()
            .map(|o| o.len())
            .chain(inputs.iter().map(|i| i.len()))
            .min()
            .unwrap_or(0);
        let mut done = 0;
        while done < frames {
            if self.pending.is_some() {
                if self.dip.is_settled() && self.dip.value() == 0.0 {
                    self.apply_pending();
                    self.dip.set_target(1.0);
                } else {
                    self.dip.set_target(0.0);
                }
            }
            let mut n = (frames - done).min(BLOCK);
            if self.pending.is_some() && !self.dip.is_settled() {
                // End the chunk exactly at the bottom of the dip, whatever the block size.
                n = n.min(self.dip.left());
            }
            for (c, buf) in self.device_in.iter_mut().enumerate() {
                match inputs.get(c) {
                    Some(input) => {
                        for (b, &x) in buf[..n].iter_mut().zip(&input[done..done + n]) {
                            *b = if x.is_finite() { x } else { 0.0 };
                        }
                    }
                    None => buf[..n].fill(0.0),
                }
            }
            self.run(n);
            self.finish(n, done, outputs);
            done += n;
        }
    }

    /// Runs every node over `n` frames and sums the device outputs.
    fn run(&mut self, n: usize) {
        let Self {
            topology,
            device_in,
            device_out,
            zeros,
            gains,
            ..
        } = self;
        let Topology {
            nodes,
            inputs,
            outputs,
            buffers,
            downmix,
            aligns,
        } = topology;
        let device = |c: usize| -> &[f32] { device_in.get(c).map_or(&zeros[..n], |b| &b[..n]) };
        for node in nodes.iter_mut() {
            for port in &inputs[node.inputs.clone()] {
                if let (Some(m), Source::Port { index, .. }) = (port.downmix, port.source) {
                    let (l, r) = buffers[index].split_at(BLOCK);
                    for ((d, &a), &b) in downmix[m][..n].iter_mut().zip(l).zip(r) {
                        *d = (a + b) * 0.5;
                    }
                }
            }
            let (before, rest) = buffers.split_at_mut(node.outputs.start);
            let mut ins: [Bus<'_>; MAX_PORTS] = Default::default();
            for (slot, port) in ins.iter_mut().zip(&inputs[node.inputs.clone()]) {
                let stereo = port.channels == 2;
                *slot = match port.source {
                    Source::Silence => pair(&zeros[..n], &zeros[..n], stereo),
                    Source::Device(c) => {
                        let left = device(c);
                        let right = if c + 1 < device_in.len() {
                            device(c + 1)
                        } else {
                            left
                        };
                        pair(left, right, stereo)
                    }
                    Source::Port { index, channels } => match (port.downmix, channels) {
                        (Some(m), _) => Bus::mono(&downmix[m][..n]),
                        (None, 2) => {
                            let (l, r) = before[index].split_at(BLOCK);
                            pair(&l[..n], &r[..n], stereo)
                        }
                        (None, _) => {
                            let b = &before[index][..n];
                            pair(b, b, stereo)
                        }
                    },
                };
            }
            let n_in = node.inputs.len();
            let n_out = node.outputs.len();
            let mut outs: [BusMut<'_>; MAX_PORTS] = Default::default();
            for ((slot, buf), port) in outs
                .iter_mut()
                .zip(rest[..n_out].iter_mut())
                .zip(&outputs[node.outputs.clone()])
            {
                *slot = if port.channels == 2 {
                    let (l, r) = buf.split_at_mut(BLOCK);
                    BusMut::stereo(&mut l[..n], &mut r[..n])
                } else {
                    BusMut::mono(&mut buf[..n])
                };
            }
            run_node(node, &ins[..n_in], &mut outs[..n_out], n, gains);
            for k in node.outputs.clone() {
                // Every output has one cable at most, so nobody else hears the delay.
                if let Some(a) = outputs[k].align {
                    aligns[a].process(&mut buffers[k], n);
                }
            }
        }

        for d in device_out.iter_mut() {
            d[..n].fill(0.0);
        }
        let count = device_out.len();
        for (port, buf) in outputs.iter().zip(buffers.iter()) {
            let Some(c) = port.device else { continue };
            if c >= count {
                continue;
            }
            if port.channels == 1 {
                add(&mut device_out[c][..n], &buf[..n], 1.0);
            } else if c + 1 < count {
                add(&mut device_out[c][..n], &buf[..n], 1.0);
                add(&mut device_out[c + 1][..n], &buf[BLOCK..BLOCK + n], 1.0);
            } else {
                // Stereo into the last channel: fold it down.
                add(&mut device_out[c][..n], &buf[..n], 0.5);
                add(&mut device_out[c][..n], &buf[BLOCK..BLOCK + n], 0.5);
            }
        }
    }

    /// Runs the guards and the dip and writes the host's outputs.
    fn finish(&mut self, n: usize, offset: usize, outputs: &mut [&mut [f32]]) {
        let dip_moving = !self.dip.is_settled() || self.dip.value() != 1.0;
        if dip_moving {
            for g in &mut self.dip_gains[..n] {
                *g = self.dip.tick();
            }
        }
        for (guard, summed) in self.guards.iter_mut().zip(self.device_out.chunks_mut(2)) {
            let (l, r) = self.guard_out.split_at_mut(BLOCK);
            match summed {
                [left, right] => {
                    guard.process(
                        &[Bus::stereo(&left[..n], &right[..n])],
                        &mut [BusMut::stereo(&mut l[..n], &mut r[..n])],
                        n,
                    );
                    right[..n].copy_from_slice(&r[..n]);
                    left[..n].copy_from_slice(&l[..n]);
                }
                [mono] => {
                    guard.process(
                        &[Bus::mono(&mono[..n])],
                        &mut [BusMut::mono(&mut l[..n])],
                        n,
                    );
                    mono[..n].copy_from_slice(&l[..n]);
                }
                _ => {}
            }
        }
        for (c, out) in outputs.iter_mut().enumerate() {
            let out = &mut out[offset..offset + n];
            let Some(source) = self.device_out.get(c).map(|s| &s[..n]) else {
                out.fill(0.0);
                continue;
            };
            if dip_moving {
                for ((o, &x), &g) in out.iter_mut().zip(source).zip(&self.dip_gains[..n]) {
                    *o = x * g;
                }
            } else {
                out.copy_from_slice(source);
            }
        }
    }

    /// Swaps in every waiting patch, in order.
    fn apply_pending(&mut self) {
        let mut swapped = false;
        while let Some(mut patch) = self.pending.take() {
            self.pending = patch.next.take();
            for node in &mut patch.topology.nodes {
                if node.processor.is_some() {
                    continue;
                }
                let Some(old) = self
                    .topology
                    .nodes
                    .iter_mut()
                    .find(|o| o.handle == node.handle && o.kind == node.kind)
                else {
                    continue;
                };
                node.processor = old.processor.take();
                let target = node.bypass.target();
                node.bypass = old.bypass;
                node.bypass.set_target(target);
                node.parked = old.parked && target == 1.0;
            }
            for &(n, index, value) in &patch.params {
                if let Some(p) = patch.topology.nodes[n].processor.as_mut() {
                    p.set_param(index, value);
                }
            }
            std::mem::swap(&mut self.topology, &mut patch.topology);
            append(&mut self.retired, patch);
            swapped = true;
        }
        if swapped {
            self.update_latency();
            for a in &mut self.topology.aligns {
                a.settle();
            }
            self.generation += 1;
        }
    }

    /// Works out when the signal gets where, and delays the faster of the paths that meet.
    fn update_latency(&mut self) {
        let Topology {
            nodes,
            inputs,
            outputs,
            aligns,
            ..
        } = &mut self.topology;
        let mut total = 0;
        for i in 0..nodes.len() {
            // The ports that feed the node, with their latencies.
            let before = &nodes[..i];
            let sources = inputs[nodes[i].inputs.clone()].iter().filter_map(|port| {
                let Source::Port { index, .. } = port.source else {
                    return None;
                };
                let owner = before.partition_point(|n| n.outputs.end <= index);
                Some((index, before.get(owner)?.latency))
            });
            let at_input = sources.clone().map(|s| s.1).max().unwrap_or(0);
            for (port, latency) in sources {
                if let Some(a) = outputs[port].align {
                    aligns[a].set(at_input - latency);
                }
            }
            let node = &mut nodes[i];
            // A bypassed node passes its input straight through.
            let own = match node.processor.as_ref() {
                Some(p) if node.bypass.target() == 0.0 => p.latency(),
                _ => 0,
            };
            node.latency = at_input + own;
            if outputs[node.outputs.clone()]
                .iter()
                .any(|p| p.device.is_some())
            {
                total = total.max(node.latency);
            }
        }
        for node in nodes.iter() {
            for port in &outputs[node.outputs.clone()] {
                if let (Some(_), Some(a)) = (port.device, port.align) {
                    aligns[a].set(total - node.latency);
                }
            }
        }
        self.latency = total;
    }
}

/// Processes one node, with its bypass crossfade.
fn run_node(
    node: &mut Node,
    ins: &[Bus<'_>],
    outs: &mut [BusMut<'_>],
    n: usize,
    gains: &mut [f32],
) {
    let processor = match node.processor.as_mut() {
        Some(p) if !node.parked => p,
        _ => {
            // Fully bypassed, or missing: the first input goes straight through.
            for (k, out) in outs.iter_mut().enumerate() {
                match ins.first() {
                    Some(input) if k == 0 => out.copy_from(input),
                    _ => out.fill(0.0),
                }
            }
            return;
        }
    };
    processor.process(ins, outs, n);
    if node.bypass.is_settled() && node.bypass.value() == 0.0 {
        return;
    }
    for g in &mut gains[..n] {
        *g = node.bypass.tick();
    }
    let gains = &gains[..n];
    for (k, out) in outs.iter_mut().enumerate() {
        let out_channels = out.channels();
        for ch in 0..out_channels {
            let o = out.channel_mut(ch);
            match ins.first() {
                Some(input) if k == 0 => {
                    let fold = input.channels() == 2 && out_channels == 1;
                    let (l, r) = (input.channel(0), input.channel(1));
                    let dry = input.channel(ch);
                    for i in 0..n {
                        let d = if fold { (l[i] + r[i]) * 0.5 } else { dry[i] };
                        o[i] = o[i] * (1.0 - gains[i]) + d * gains[i];
                    }
                }
                _ => {
                    for (s, &g) in o.iter_mut().zip(gains) {
                        *s *= 1.0 - g;
                    }
                }
            }
        }
    }
    if node.bypass.is_settled() && node.bypass.value() == 1.0 {
        node.parked = true;
        processor.reset();
    }
}

fn pair<'a>(left: &'a [f32], right: &'a [f32], stereo: bool) -> Bus<'a> {
    if stereo {
        Bus::stereo(left, right)
    } else {
        Bus::mono(left)
    }
}

fn add(to: &mut [f32], from: &[f32], gain: f32) {
    for (t, &f) in to.iter_mut().zip(from) {
        *t += f * gain;
    }
}

/// Puts `patch` at the end of the chain in `slot`.
fn append(slot: &mut Option<Box<Patch>>, patch: Box<Patch>) {
    match slot {
        Some(p) => append(&mut p.next, patch),
        None => *slot = Some(patch),
    }
}
