//! Executor and patcher behaviour, with small test processors.

use std::collections::VecDeque;

use klirr_graph::{
    Bus, BusMut, Cable, Config, ConfigValue, Description, Endpoint, Executor, Factory, GraphError,
    MAX_NODES, NodeDescription, NodeSpec, Patcher, PortSpec, Processor,
};

const SR: f32 = 48_000.0;

fn stereo(config: &Config) -> usize {
    match config.get("stereo") {
        Some(ConfigValue::Bool(true)) => 2,
        _ => 1,
    }
}

/// Copies its first input to every output, times a gain (and adds a running sum for
/// `integrator` and `tape`, so they have state). `lat` does it ten samples late.
struct Test {
    gain: f32,
    sum: f32,
    integrate: bool,
    latency: usize,
    /// What is under way, per channel; holds `latency` samples.
    late: [VecDeque<f32>; 2],
}

impl Test {
    fn new(node_type: &str) -> Self {
        let latency = if node_type == "lat" { 10 } else { 0 };
        Self {
            gain: 1.0,
            sum: 0.0,
            integrate: matches!(node_type, "integrator" | "tape"),
            latency,
            late: [0, 1].map(|_| vec![0.0; latency].into()),
        }
    }
}

impl Processor for Test {
    fn process(&mut self, inputs: &[Bus<'_>], outputs: &mut [BusMut<'_>], frames: usize) {
        for out in outputs.iter_mut() {
            for ch in 0..out.channels() {
                let o = out.channel_mut(ch);
                for (i, y) in o.iter_mut().enumerate().take(frames) {
                    let mut x: f32 = inputs.iter().map(|b| b.channel(ch)[i]).sum();
                    if self.latency > 0 {
                        self.late[ch].push_back(x);
                        x = self.late[ch].pop_front().unwrap();
                    }
                    *y = if self.integrate {
                        if ch == 0 {
                            self.sum += x;
                        }
                        self.sum
                    } else {
                        x * self.gain
                    };
                }
            }
        }
    }
    fn reset(&mut self) {
        self.sum = 0.0;
        for x in self.late.iter_mut().flatten() {
            *x = 0.0;
        }
    }
    fn latency(&self) -> usize {
        self.latency
    }
    fn set_param(&mut self, index: usize, value: f32) {
        if index == 0 {
            self.gain = value;
        }
    }
    fn action(&mut self, index: usize) {
        if index == 1 {
            self.sum = -self.sum;
        }
    }
}

struct TestFactory;

impl Factory for TestFactory {
    fn spec(&self, node_type: &str, config: &Config) -> Result<NodeSpec, String> {
        let ch = stereo(config);
        let channel = match config.get("channel") {
            Some(ConfigValue::Number(n)) => *n as usize,
            _ => 0,
        };
        let ports = match node_type {
            "src" => vec![
                PortSpec::device_input("device", ch, channel),
                PortSpec::output("out", ch),
            ],
            "sink" => vec![
                PortSpec::input("in", ch),
                PortSpec::device_output("device", ch, channel),
            ],
            "gain" | "integrator" | "tape" | "lat" => {
                vec![PortSpec::input("in", ch), PortSpec::output("out", ch)]
            }
            "split" => vec![
                PortSpec::input("in", ch),
                PortSpec::output("out_a", ch),
                PortSpec::output("out_b", ch),
            ],
            "mix" => vec![
                PortSpec::input("in", ch),
                PortSpec::input("in2", ch),
                PortSpec::output("out", ch),
            ],
            "wide" => (0..9)
                .map(|i| PortSpec::output(&format!("o{i}"), 1))
                .collect(),
            other => return Err(format!("unknown type {other}")),
        };
        Ok(NodeSpec {
            ports,
            params: vec!["gain".to_owned()],
            actions: vec!["nothing".to_owned(), "negate".to_owned()],
            holds_sound: node_type == "tape",
        })
    }

    fn build(
        &self,
        node_type: &str,
        _config: &Config,
        _sample_rate: f32,
    ) -> Result<Box<dyn Processor>, String> {
        Ok(Box::new(Test::new(node_type)))
    }
}

/// Passes audio through unchanged (stands in for the safety limiter).
struct Wire;

impl Processor for Wire {
    fn process(&mut self, inputs: &[Bus<'_>], outputs: &mut [BusMut<'_>], _frames: usize) {
        outputs[0].copy_from(&inputs[0]);
    }
    fn reset(&mut self) {}
}

fn node(id: &str, node_type: &str) -> NodeDescription {
    NodeDescription {
        id: id.to_owned(),
        node_type: node_type.to_owned(),
        bypass: false,
        config: Config::new(),
        params: Default::default(),
    }
}

fn stereo_node(id: &str, node_type: &str) -> NodeDescription {
    let mut n = node(id, node_type);
    n.config.insert("stereo".into(), ConfigValue::Bool(true));
    n
}

fn cable(from: &str, from_port: &str, to: &str, to_port: &str) -> Cable {
    Cable {
        from: Endpoint {
            node: from.into(),
            port: from_port.into(),
        },
        to: Endpoint {
            node: to.into(),
            port: to_port.into(),
        },
    }
}

/// A chain of nodes joined `out` → `in`.
fn chain(nodes: Vec<NodeDescription>) -> Description {
    let cables = nodes
        .windows(2)
        .map(|w| cable(&w[0].id, "out", &w[1].id, "in"))
        .collect();
    Description { nodes, cables }
}

fn executor(outputs: usize) -> (Patcher, Executor) {
    let guards: Vec<Box<dyn Processor>> = (0..outputs.div_ceil(2))
        .map(|_| Box::new(Wire) as _)
        .collect();
    (
        Patcher::new(Box::new(TestFactory), SR),
        Executor::new(SR, 2, outputs, guards),
    )
}

fn run(exec: &mut Executor, input: &[f32], block: usize) -> Vec<f32> {
    let mut out = vec![0.0; input.len()];
    for (i, o) in input.chunks(block).zip(out.chunks_mut(block)) {
        exec.process(&[i], &mut [o]);
    }
    out
}

fn ramp_input(len: usize) -> Vec<f32> {
    (0..len).map(|i| ((i as f32) * 0.01).sin() * 0.5).collect()
}

#[test]
fn passes_audio_from_input_to_output() {
    let (mut patcher, mut exec) = executor(1);
    let d = chain(vec![node("i", "src"), node("g", "gain"), node("o", "sink")]);
    exec.install(patcher.compile(&d).unwrap());
    let input = ramp_input(1000);
    assert_eq!(run(&mut exec, &input, 64), input);

    let (handle, index) = patcher.param("g", "gain").unwrap();
    assert!(exec.set_param(handle, index, 0.5));
    let out = run(&mut exec, &input, 64);
    assert!(out.iter().zip(&input).all(|(o, i)| *o == i * 0.5));
}

#[test]
fn params_from_the_description_are_applied() {
    let (mut patcher, mut exec) = executor(1);
    let mut g = node("g", "gain");
    g.params.insert("gain".into(), 0.25);
    exec.install(
        patcher
            .compile(&chain(vec![node("i", "src"), g, node("o", "sink")]))
            .unwrap(),
    );
    let out = run(&mut exec, &[1.0; 10], 10);
    assert_eq!(out, vec![0.25; 10]);
}

#[test]
fn mono_and_stereo_convert_at_inputs() {
    // Stereo source, mono gain (averages), stereo sink (duplicates) on two device channels.
    let (mut patcher, mut exec) = executor(2);
    let d = chain(vec![
        stereo_node("i", "src"),
        node("g", "gain"),
        stereo_node("o", "sink"),
    ]);
    exec.install(patcher.compile(&d).unwrap());
    let left = [1.0_f32; 8];
    let right = [0.0_f32; 8];
    let mut l = [9.0_f32; 8];
    let mut r = [9.0_f32; 8];
    exec.process(&[&left, &right], &mut [&mut l, &mut r]);
    assert_eq!(l, [0.5; 8]);
    assert_eq!(r, [0.5; 8]);

    // A stereo sink on a mono device folds down.
    let (mut patcher, mut exec) = executor(1);
    let d = chain(vec![stereo_node("i", "src"), stereo_node("o", "sink")]);
    exec.install(patcher.compile(&d).unwrap());
    let mut out = [9.0_f32; 8];
    exec.process(&[&left, &right], &mut [&mut out]);
    assert_eq!(out, [0.5; 8]);
}

#[test]
fn outputs_sum_into_the_device() {
    let (mut patcher, mut exec) = executor(1);
    let d = Description {
        nodes: vec![
            node("i", "src"),
            node("s", "split"),
            node("a", "sink"),
            node("b", "sink"),
        ],
        cables: vec![
            cable("i", "out", "s", "in"),
            cable("s", "out_a", "a", "in"),
            cable("s", "out_b", "b", "in"),
        ],
    };
    exec.install(patcher.compile(&d).unwrap());
    assert_eq!(run(&mut exec, &[0.25; 4], 4), vec![0.5; 4]);
}

#[test]
fn split_and_mix_make_parallel_paths() {
    let (mut patcher, mut exec) = executor(1);
    let mut b = node("b", "gain");
    b.params.insert("gain".into(), 2.0);
    let d = Description {
        nodes: vec![
            node("i", "src"),
            node("s", "split"),
            node("a", "gain"),
            b,
            node("m", "mix"),
            node("o", "sink"),
        ],
        cables: vec![
            cable("i", "out", "s", "in"),
            cable("s", "out_a", "a", "in"),
            cable("s", "out_b", "b", "in"),
            cable("a", "out", "m", "in"),
            cable("b", "out", "m", "in2"),
            cable("m", "out", "o", "in"),
        ],
    };
    exec.install(patcher.compile(&d).unwrap());
    assert_eq!(run(&mut exec, &[0.1; 4], 4), vec![0.1 + 0.2; 4]);
}

#[test]
fn rejects_loops() {
    let (mut patcher, _) = executor(1);
    let d = Description {
        nodes: vec![
            node("i", "src"),
            node("m", "mix"),
            node("g", "gain"),
            node("s", "split"),
            node("o", "sink"),
        ],
        cables: vec![
            cable("i", "out", "m", "in"),
            cable("m", "out", "g", "in"),
            cable("g", "out", "s", "in"),
            cable("s", "out_a", "o", "in"),
            cable("s", "out_b", "m", "in2"),
        ],
    };
    assert!(matches!(patcher.compile(&d), Err(GraphError::Cycle(_))));

    let d = Description {
        nodes: vec![node("g", "gain")],
        cables: vec![cable("g", "out", "g", "in")],
    };
    assert_eq!(
        patcher.compile(&d).unwrap_err(),
        GraphError::Cycle("g".into())
    );
}

#[test]
fn rejects_bad_ports_and_nodes() {
    let (mut patcher, _) = executor(1);
    let base = || chain(vec![node("i", "src"), node("g", "gain"), node("o", "sink")]);
    let with = |c: Cable| {
        let mut d = base();
        d.cables.push(c);
        d
    };
    let bad_port = |r: Result<_, GraphError>| matches!(r, Err(GraphError::BadPort { .. }));
    assert!(bad_port(
        patcher.compile(&with(cable("g", "nope", "o", "in")))
    ));
    assert!(bad_port(
        patcher.compile(&with(cable("g", "in", "o", "in")))
    ));
    assert!(bad_port(
        patcher.compile(&with(cable("g", "out", "o", "out")))
    ));
    assert!(bad_port(
        patcher.compile(&with(cable("g", "out", "i", "device")))
    ));
    assert!(matches!(
        patcher.compile(&with(cable("x", "out", "o", "in"))),
        Err(GraphError::UnknownNode(_))
    ));
    // One cable per jack, in and out.
    let mut d = base();
    d.nodes.push(node("h", "gain"));
    d.cables.push(cable("i", "out", "h", "in"));
    assert!(matches!(
        patcher.compile(&d),
        Err(GraphError::PortTaken { .. })
    ));
    let mut d = base();
    d.nodes.push(node("h", "gain"));
    d.cables.push(cable("h", "out", "o", "in"));
    assert!(matches!(
        patcher.compile(&d),
        Err(GraphError::PortTaken { .. })
    ));

    let mut d = base();
    d.nodes.push(node("x", "fuzz"));
    assert!(matches!(
        patcher.compile(&d),
        Err(GraphError::BadNode { .. })
    ));
    let mut d = base();
    d.nodes.push(node("w", "wide"));
    assert!(matches!(
        patcher.compile(&d),
        Err(GraphError::BadNode { .. })
    ));
    let mut d = base();
    d.nodes.push(node("g", "gain"));
    assert_eq!(
        patcher.compile(&d).unwrap_err(),
        GraphError::DuplicateId("g".into())
    );
    let mut d = base();
    d.nodes.push(node("", "gain"));
    assert_eq!(patcher.compile(&d).unwrap_err(), GraphError::EmptyId);
    let mut d = base();
    d.nodes[1].params.insert("volume".into(), 1.0);
    assert!(matches!(
        patcher.compile(&d),
        Err(GraphError::UnknownParam { .. })
    ));
    let mut d = base();
    d.nodes[1].params.insert("gain".into(), f64::NAN);
    assert!(matches!(
        patcher.compile(&d),
        Err(GraphError::BadValue { .. })
    ));
    let d = Description {
        nodes: (0..=MAX_NODES)
            .map(|i| node(&format!("n{i}"), "gain"))
            .collect(),
        cables: Vec::new(),
    };
    assert_eq!(
        patcher.compile(&d).unwrap_err(),
        GraphError::TooManyNodes(MAX_NODES + 1)
    );
    assert!(matches!(
        patcher.compile_json("{\"nodes\": 3}"),
        Err(GraphError::Json(_))
    ));
    // A refused description leaves the patcher as it was.
    assert!(patcher.handle("g").is_none());
    patcher.compile(&base()).unwrap();
    assert!(patcher.handle("g").is_some());
}

#[test]
fn nodes_off_the_path_are_left_out() {
    let (mut patcher, mut exec) = executor(1);
    let mut d = chain(vec![node("i", "src"), node("g", "gain"), node("o", "sink")]);
    d.nodes.push(node("dangling", "gain"));
    d.nodes.push(node("dead_end", "gain"));
    d.cables.push(cable("dangling", "out", "dead_end", "in"));
    let patch = patcher.compile(&d).unwrap();
    assert_eq!(patch.node_ids().collect::<Vec<_>>(), ["i", "g", "o"]);
    exec.install(patch);
    assert!(patcher.handle("dangling").is_none());
    assert_eq!(run(&mut exec, &[0.5; 4], 4), vec![0.5; 4]);
}

#[test]
fn nodes_that_hold_sound_stay_and_play_without_an_input() {
    let (mut patcher, mut exec) = executor(1);
    let d = chain(vec![node("i", "src"), node("t", "tape"), node("o", "sink")]);
    exec.install(patcher.compile(&d).unwrap());
    run(&mut exec, &[0.25], 1);

    // Both cables out.
    let mut unplugged = d.clone();
    unplugged.cables.clear();
    let patch = patcher.compile(&unplugged).unwrap();
    assert_eq!(patch.node_ids().collect::<Vec<_>>(), ["t"]);
    exec.install(patch);
    assert_eq!(run(&mut exec, &[0.5], 1), [0.0]);

    // The way out back in, with a node in between.
    unplugged.nodes.push(node("g", "gain"));
    unplugged.cables = vec![cable("t", "out", "g", "in"), cable("g", "out", "o", "in")];
    let patch = patcher.compile(&unplugged).unwrap();
    assert_eq!(patch.node_ids().collect::<Vec<_>>(), ["t", "g", "o"]);
    exec.install(patch);
    assert_eq!(
        run(&mut exec, &[0.5], 1),
        [0.25],
        "no input, but its own sound"
    );
}

#[test]
fn actions_reach_their_node() {
    let (mut patcher, mut exec) = executor(1);
    let d = chain(vec![node("i", "src"), node("t", "tape"), node("o", "sink")]);
    let (handle, index) = {
        exec.install(patcher.compile(&d).unwrap());
        patcher.action("t", "negate").unwrap()
    };
    run(&mut exec, &[0.25], 1);
    assert!(patcher.action("t", "nope").is_none());
    assert!(patcher.action("nope", "negate").is_none());
    assert!(exec.action(handle, index));
    assert_eq!(run(&mut exec, &[0.0], 1), [-0.25]);
    // Not while it is bypassed.
    exec.set_bypass(handle, true);
    assert!(!exec.action(handle, index));
    exec.set_bypass(handle, false);
    assert_eq!(run(&mut exec, &vec![0.0; 1000], 100)[999], -0.25);

    // A node that a patch is about to add, and then one that it is about to keep.
    let more = chain(vec![
        node("i", "src"),
        node("t", "tape"),
        node("new", "tape"),
        node("o", "sink"),
    ]);
    exec.submit(patcher.compile(&more).unwrap());
    let (new, _) = patcher.action("new", "negate").unwrap();
    assert!(exec.action(new, index));
    assert!(exec.action(handle, index));
    assert!(exec.has_pending());
    run(&mut exec, &vec![0.0; 1000], 100);
    assert!(run(&mut exec, &[0.0], 1)[0] > 0.0);
    // And one that is gone.
    let d = chain(vec![node("i", "src"), node("o", "sink")]);
    exec.install(patcher.compile(&d).unwrap());
    assert!(!exec.action(handle, index));
}

#[test]
fn order_follows_the_cables_not_the_list() {
    let (mut patcher, mut exec) = executor(1);
    let mut d = chain(vec![
        node("i", "src"),
        node("a", "integrator"),
        node("o", "sink"),
    ]);
    d.nodes.reverse();
    let patch = patcher.compile(&d).unwrap();
    assert_eq!(patch.node_ids().collect::<Vec<_>>(), ["i", "a", "o"]);
    exec.install(patch);
    assert_eq!(run(&mut exec, &[1.0; 3], 3), vec![1.0, 2.0, 3.0]);
}

#[test]
fn state_survives_a_repatch_and_the_dip_is_smooth() {
    let (mut patcher, mut exec) = executor(1);
    let d = chain(vec![
        node("i", "src"),
        node("a", "integrator"),
        node("o", "sink"),
    ]);
    exec.install(patcher.compile(&d).unwrap());
    let impulse = {
        let mut x = vec![0.0; 100];
        x[0] = 0.25;
        x
    };
    run(&mut exec, &impulse, 100);
    // Add a node after the integrator: it keeps its sum.
    let d = chain(vec![
        node("i", "src"),
        node("a", "integrator"),
        node("g", "gain"),
        node("o", "sink"),
    ]);
    exec.submit(patcher.compile(&d).unwrap());
    assert!(exec.has_pending());
    let out = run(&mut exec, &vec![0.0; 1200], 128);
    assert!(!exec.has_pending());
    assert_eq!(*out.last().unwrap(), 0.25, "the integrator kept its state");
    // 5 ms down, 5 ms up, no jumps.
    let bottom = out.iter().position(|&v| v == 0.0).unwrap();
    assert_eq!(bottom, 239);
    let max_step = out
        .windows(2)
        .map(|w| (w[1] - w[0]).abs())
        .fold(0.0, f32::max);
    assert!(max_step <= 0.25 / 230.0, "step {max_step}");
    // The replaced topology comes back to be freed.
    assert!(exec.take_retired().is_some());
    assert!(exec.take_retired().is_none());

    // Changing a node's configuration rebuilds it (fresh state).
    let mut d = d.clone();
    d.nodes[1]
        .config
        .insert("stereo".into(), ConfigValue::Bool(true));
    exec.submit(patcher.compile(&d).unwrap());
    let out = run(&mut exec, &vec![0.0; 1200], 128);
    assert_eq!(*out.last().unwrap(), 0.0);
}

#[test]
fn patches_submitted_during_the_dip_apply_in_order() {
    let (mut patcher, mut exec) = executor(1);
    let base = chain(vec![
        node("i", "src"),
        node("a", "integrator"),
        node("o", "sink"),
    ]);
    exec.install(patcher.compile(&base).unwrap());
    drop(exec.take_retired());
    run(&mut exec, &[0.5], 1);
    let with_gain = chain(vec![
        node("i", "src"),
        node("a", "integrator"),
        node("g", "gain"),
        node("o", "sink"),
    ]);
    exec.submit(patcher.compile(&with_gain).unwrap());
    run(&mut exec, &[0.0; 10], 10);
    let mut halved = with_gain.clone();
    halved.nodes[2].params.insert("gain".into(), 0.5);
    exec.submit(patcher.compile(&halved).unwrap());
    // Turned while waiting: the later knob move wins over the patch's value.
    let (h, i) = patcher.param("g", "gain").unwrap();
    assert!(exec.set_param(h, i, 0.25));
    let out = run(&mut exec, &vec![0.0; 1000], 100);
    assert_eq!(*out.last().unwrap(), 0.5 * 0.25);
    let mut retired = exec.take_retired().unwrap();
    let mut count = 1;
    while let Some(next) = retired.take_next() {
        retired = next;
        count += 1;
    }
    assert_eq!(count, 2);
}

#[test]
fn bypass_crossfades_and_parks_the_node() {
    let (mut patcher, mut exec) = executor(1);
    let mut g = node("g", "gain");
    g.params.insert("gain".into(), 0.0);
    exec.install(
        patcher
            .compile(&chain(vec![node("i", "src"), g, node("o", "sink")]))
            .unwrap(),
    );
    let h = patcher.handle("g").unwrap();
    assert!(exec.set_bypass(h, true));
    let out = run(&mut exec, &vec![1.0; 1000], 100);
    // 10 ms linear crossfade from the muted output to the dry input.
    assert!((out[239] - 0.5).abs() < 0.01, "{}", out[239]);
    assert_eq!(out[479], 1.0);
    assert!(out.windows(2).all(|w| (w[1] - w[0]).abs() <= 1.0 / 470.0));
    assert!(exec.set_bypass(h, false));
    let out = run(&mut exec, &vec![1.0; 1000], 100);
    assert_eq!(out[0], 1.0 - 1.0 / 480.0);
    assert_eq!(out[999], 0.0);
    assert!(!exec.set_bypass(klirr_graph::Handle(999), true));
}

#[test]
fn bypassed_in_the_description() {
    let (mut patcher, mut exec) = executor(1);
    let mut g = node("g", "gain");
    g.params.insert("gain".into(), 0.0);
    g.bypass = true;
    exec.install(
        patcher
            .compile(&chain(vec![node("i", "src"), g, node("o", "sink")]))
            .unwrap(),
    );
    assert_eq!(run(&mut exec, &[0.3; 8], 8), vec![0.3; 8]);
}

#[test]
fn latency_is_the_longest_path() {
    let (mut patcher, mut exec) = executor(1);
    let d = Description {
        nodes: vec![
            node("i", "src"),
            node("s", "split"),
            node("a", "lat"),
            node("b", "lat"),
            node("c", "lat"),
            node("m", "mix"),
            node("o", "sink"),
        ],
        cables: vec![
            cable("i", "out", "s", "in"),
            cable("s", "out_a", "a", "in"),
            cable("a", "out", "b", "in"),
            cable("s", "out_b", "c", "in"),
            cable("b", "out", "m", "in"),
            cable("c", "out", "m", "in2"),
            cable("m", "out", "o", "in"),
        ],
    };
    exec.install(patcher.compile(&d).unwrap());
    assert_eq!(exec.latency(), 20);
}

#[test]
fn output_does_not_depend_on_block_size() {
    let render = |block: usize| {
        let (mut patcher, mut exec) = executor(1);
        let d = chain(vec![
            node("i", "src"),
            node("a", "integrator"),
            node("o", "sink"),
        ]);
        exec.install(patcher.compile(&d).unwrap());
        let input = ramp_input(4096);
        let mut out = run(&mut exec, &input[..1000], block);
        let d2 = chain(vec![
            node("i", "src"),
            node("a", "integrator"),
            node("g", "gain"),
            node("o", "sink"),
        ]);
        exec.submit(patcher.compile(&d2).unwrap());
        out.extend(run(&mut exec, &input[1000..2000], block));
        exec.set_bypass(patcher.handle("a").unwrap(), true);
        out.extend(run(&mut exec, &input[2000..], block));
        out
    };
    let reference = render(4096);
    for block in [1, 37, 128, 1024] {
        assert!(render(block) == reference, "block size {block}");
    }
}

#[test]
fn bad_input_samples_are_silenced() {
    let (mut patcher, mut exec) = executor(1);
    exec.install(
        patcher
            .compile(&chain(vec![node("i", "src"), node("o", "sink")]))
            .unwrap(),
    );
    let out = run(&mut exec, &[f32::NAN, f32::INFINITY, 0.5], 3);
    assert_eq!(out, vec![0.0, 0.0, 0.5]);
}

/// The input plays through `lanes` side by side, each a chain of nodes (with at least one),
/// which are mixed two at a time: the first with the second, the result with the third…
fn lanes(lanes: &[&[(&str, &str)]]) -> Description {
    let mut nodes = vec![node("i", "src")];
    let mut cables = Vec::new();
    let mut tap = ("i".to_owned(), "out");
    let mut mixed: Option<String> = None;
    for (k, lane) in lanes.iter().enumerate() {
        let mut from = tap.clone();
        if k + 1 < lanes.len() {
            let split = format!("s{k}");
            nodes.push(node(&split, "split"));
            cables.push(cable(&tap.0, tap.1, &split, "in"));
            from = (split.clone(), "out_a");
            tap = (split, "out_b");
        }
        for &(id, node_type) in *lane {
            nodes.push(node(id, node_type));
            cables.push(cable(&from.0, from.1, id, "in"));
            from = (id.to_owned(), "out");
        }
        mixed = Some(match mixed {
            None => from.0,
            Some(before) => {
                let mix = format!("m{k}");
                nodes.push(node(&mix, "mix"));
                cables.push(cable(&before, "out", &mix, "in"));
                cables.push(cable(&from.0, from.1, &mix, "in2"));
                mix
            }
        });
    }
    nodes.push(node("o", "sink"));
    cables.push(cable(&mixed.unwrap(), "out", "o", "in"));
    Description { nodes, cables }
}

/// Integers, so that sums are exact.
fn numbers(len: usize) -> Vec<f32> {
    (0..len)
        .map(|i| ((i * 37 + 11) % 101) as f32 - 50.0)
        .collect()
}

/// `input` delayed by `by` samples and made `gain` times louder.
fn late(input: &[f32], by: usize, gain: f32) -> Vec<f32> {
    (0..input.len())
        .map(|i| if i < by { 0.0 } else { input[i - by] * gain })
        .collect()
}

/// How sharp the sharpest corner is.
fn click(x: &[f32]) -> f32 {
    x.windows(3)
        .map(|w| (w[2] - 2.0 * w[1] + w[0]).abs())
        .fold(0.0, f32::max)
}

#[test]
fn parallel_paths_arrive_together() {
    let input = numbers(1000);
    for (description, latency, paths) in [
        (lanes(&[&[("a", "lat")], &[("b", "gain")]]), 10, 2.0),
        (lanes(&[&[("a", "gain")], &[("b", "lat")]]), 10, 2.0),
        // Through one mixer, then another.
        (
            lanes(&[
                &[("a", "gain")],
                &[("b", "lat")],
                &[("c", "lat"), ("d", "lat"), ("e", "lat")],
            ]),
            30,
            3.0,
        ),
        (
            lanes(&[
                &[("a", "lat"), ("b", "lat")],
                &[("c", "lat")],
                &[("d", "gain")],
            ]),
            20,
            3.0,
        ),
    ] {
        let (mut patcher, mut exec) = executor(1);
        exec.install(patcher.compile(&description).unwrap());
        assert_eq!(exec.latency(), latency);
        assert_eq!(run(&mut exec, &input, 64), late(&input, latency, paths));
    }
}

#[test]
fn outputs_arrive_together() {
    let (mut patcher, mut exec) = executor(1);
    let d = Description {
        nodes: vec![
            node("i", "src"),
            node("s", "split"),
            node("l", "lat"),
            node("a", "sink"),
            node("b", "sink"),
        ],
        cables: vec![
            cable("i", "out", "s", "in"),
            cable("s", "out_a", "l", "in"),
            cable("l", "out", "a", "in"),
            cable("s", "out_b", "b", "in"),
        ],
    };
    exec.install(patcher.compile(&d).unwrap());
    let input = numbers(500);
    assert_eq!(run(&mut exec, &input, 64), late(&input, 10, 2.0));
}

#[test]
fn stereo_paths_arrive_together() {
    // A mono and a stereo path into a stereo mixer.
    let (mut patcher, mut exec) = executor(2);
    let mut d = lanes(&[&[("a", "lat")], &[("b", "gain")]]);
    for n in &mut d.nodes {
        if n.id != "a" {
            n.config.insert("stereo".into(), ConfigValue::Bool(true));
        }
    }
    exec.install(patcher.compile(&d).unwrap());
    let left = numbers(300);
    let right: Vec<f32> = left.iter().map(|x| x * -3.0).collect();
    let (mut l, mut r) = (vec![0.0; 300], vec![0.0; 300]);
    exec.process(&[&left, &right], &mut [&mut l, &mut r]);
    // The mono path averages: (1 − 3) / 2.
    assert_eq!(l, late(&left, 10, 1.0 - 1.0));
    assert_eq!(r, late(&left, 10, -3.0 - 1.0));
}

/// A node that stays across an edit counts with the latency it has.
#[test]
fn paths_stay_aligned_when_re_patched() {
    let (mut patcher, mut exec) = executor(1);
    let d = chain(vec![node("i", "src"), node("a", "lat"), node("o", "sink")]);
    exec.install(patcher.compile(&d).unwrap());
    let input = numbers(2000);
    run(&mut exec, &input, 64);
    let d = lanes(&[&[("a", "lat")], &[("b", "gain")]]);
    exec.submit(patcher.compile(&d).unwrap());
    let out = run(&mut exec, &input, 64);
    assert_eq!(out[1000..], late(&input, 10, 2.0)[1000..]);

    exec.reset();
    assert_eq!(run(&mut exec, &input, 64), late(&input, 10, 2.0));
}

#[test]
fn paths_stay_aligned_through_a_bypass() {
    let input = ramp_input(4800);
    let (mut patcher, mut exec) = executor(1);
    let d = lanes(&[&[("a", "lat")], &[("b", "gain")]]);
    exec.install(patcher.compile(&d).unwrap());
    let handle = patcher.handle("a").unwrap();
    let (first, rest) = input.split_at(2400);
    let mut out = run(&mut exec, first, 64);
    exec.set_bypass(handle, true);
    out.extend(run(&mut exec, rest, 64));
    let wet = late(&input, 10, 2.0);
    let dry = late(&input, 0, 2.0);
    for (i, &y) in out.iter().enumerate() {
        // 10 ms, in both paths at once.
        let g = ((i as f32 - 2399.0) / 480.0).clamp(0.0, 1.0);
        let expected = wet[i] * (1.0 - g) + dry[i] * g;
        assert!((y - expected).abs() < 1e-4, "{i}: {y}, not {expected}");
    }
    assert_eq!(exec.latency(), 0);
    assert_eq!(out[3000..], dry[3000..]);

    exec.set_bypass(handle, false);
    let out = run(&mut exec, &input, 64);
    assert_eq!(exec.latency(), 10);
    assert_eq!(out[600..], wet[600..]);
}

/// Footswitches pressed faster than they fade, of two nodes in one lane.
#[test]
fn realigning_does_not_click() {
    let input = ramp_input(9600);
    let render = |block: usize| {
        let (mut patcher, mut exec) = executor(1);
        let d = lanes(&[&[("a", "lat"), ("b", "lat")], &[("c", "gain")]]);
        exec.install(patcher.compile(&d).unwrap());
        let handles = ["a", "b"].map(|id| patcher.handle(id).unwrap());
        let mut out = Vec::new();
        for (k, piece) in input.chunks(170).enumerate() {
            if k < 40 {
                exec.set_bypass(handles[0], k % 2 == 1);
                exec.set_bypass(handles[1], k % 5 > 2);
            } else {
                exec.set_bypass(handles[0], false);
                exec.set_bypass(handles[1], true);
            }
            out.extend(run(&mut exec, piece, block));
        }
        assert_eq!(exec.latency(), 10);
        out
    };
    let out = render(64);
    // The signal sets in with a corner of its own.
    let worst = click(&out[100..]);
    assert!(worst < 0.002, "click of {worst}");
    assert_eq!(out[8200..], late(&input, 10, 2.0)[8200..]);
    for block in [1, 37, 170] {
        assert_eq!(render(block), out, "block {block}");
    }
}
