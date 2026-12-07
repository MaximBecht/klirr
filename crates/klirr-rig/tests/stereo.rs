//! The rig on a device with two output channels.

use klirr_dsp::Param;
use klirr_rig::Rig;

const SR: f32 = 48_000.0;

fn secs(s: f32) -> usize {
    (s * SR) as usize
}

/// A chain of nodes (id, type, configuration, parameters) from the input to the output, on one
/// input and two output channels.
fn chain(nodes: &[(&str, &str, &str, &str)]) -> Rig {
    let mut ids = vec!["i"];
    let mut json = vec![r#"{ "id": "i", "type": "input" }"#.to_owned()];
    for (id, node_type, config, params) in nodes {
        json.push(format!(
            r#"{{ "id": "{id}", "type": "{node_type}", "config": {config}, "params": {params} }}"#
        ));
        ids.push(id);
    }
    json.push(r#"{ "id": "o", "type": "output" }"#.to_owned());
    ids.push("o");
    let cables: Vec<String> = ids
        .windows(2)
        .map(|w| cable(&format!("{}.out", w[0]), &format!("{}.in", w[1])))
        .collect();
    rig(&json, &cables)
}

fn cable(from: &str, to: &str) -> String {
    let end = |e: &str| {
        let (node, port) = e.split_once('.').unwrap();
        format!(r#"{{ "node": "{node}", "port": "{port}" }}"#)
    };
    format!(r#"{{ "from": {}, "to": {} }}"#, end(from), end(to))
}

fn rig(nodes: &[String], cables: &[String]) -> Rig {
    let (mut rig, mut control) = Rig::with_channels(SR, 1, 2);
    let json = format!(
        r#"{{ "nodes": [{}], "cables": [{}] }}"#,
        nodes.join(","),
        cables.join(",")
    );
    rig.install(control.compile_json(&json).unwrap());
    rig.reset();
    render(&mut rig, &vec![0.0; secs(0.01)]); // delays and reverbs are past fading in
    rig
}

fn render(rig: &mut Rig, input: &[f32]) -> [Vec<f32>; 2] {
    let mut l = vec![0.0; input.len()];
    let mut r = vec![0.0; input.len()];
    rig.process_channels(&[input], &mut [&mut l, &mut r]);
    [l, r]
}

fn click(len: usize) -> Vec<f32> {
    let mut x = vec![0.0; len];
    x[0] = 0.5;
    x
}

fn noise(len: usize) -> Vec<f32> {
    let mut s = 1_u32;
    (0..len)
        .map(|_| {
            s = s.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            ((s >> 8) as f32 / (1u32 << 24) as f32 * 2.0 - 1.0) * 0.1
        })
        .collect()
}

fn energy(x: &[f32]) -> f32 {
    x.iter().map(|v| v * v).sum()
}

fn peak(x: &[f32]) -> f32 {
    x.iter().fold(0.0, |m, v| m.max(v.abs()))
}

/// Rigs from before there was stereo sound as they did, on both sides.
#[test]
fn a_mono_rig_plays_the_same_on_both_sides() {
    let mut mono = Rig::new(SR);
    let (mut stereo, _) = Rig::with_channels(SR, 1, 2);
    for (p, v) in [
        (Param::Channel, 2.0),
        (Param::Gain, 0.9),
        (Param::MasterDb, 12.0), // into the limiter
        (Param::DelayMix, 0.4),
        (Param::ReverbMix, 0.4),
    ] {
        mono.set_param(p, v);
        stereo.set_param(p, v);
    }
    let input = noise(secs(1.0));
    let mut expected = vec![0.0; input.len()];
    mono.process(&input, &mut expected);
    let [l, r] = render(&mut stereo, &input);
    assert!(peak(&l) > 0.1);
    assert!(l == r, "the sides differ");
    assert!(l == expected, "differs from the mono rig");
}

#[test]
fn a_stereo_reverb_is_wide_and_even() {
    let params = r#"{ "size": 0.7, "mix": 1 }"#;
    let mut wide = chain(&[("v", "reverb", r#"{ "stereo": true }"#, params)]);
    let mut narrow = chain(&[("v", "reverb", "{}", params)]);
    let input = click(secs(2.0));
    let [l, r] = render(&mut wide, &input);
    let [mono, _] = render(&mut narrow, &input);
    // The click itself is in the middle.
    assert_eq!(l[0], r[0]);
    let (l, r, mono) = (&l[1..], &r[1..], &mono[1..]);
    assert!(l == mono, "the left side is the mono reverb");
    let balance = energy(l) / energy(r);
    assert!((0.7..1.4).contains(&balance), "balance {balance}");
    let dot: f32 = l.iter().zip(r).map(|(a, b)| a * b).sum();
    let correlation = dot / (energy(l) * energy(r)).sqrt();
    assert!(correlation.abs() < 0.3, "correlation {correlation}");
}

/// What is on one side only is heard in the room on both.
#[test]
fn a_room_answers_on_both_sides() {
    let mut rig = chain(&[
        ("m", "mix", r#"{ "stereo": true }"#, r#"{ "pan": -1 }"#),
        ("v", "reverb", r#"{ "stereo": true }"#, r#"{ "mix": 1 }"#),
    ]);
    let [l, r] = render(&mut rig, &click(secs(1.0)));
    assert_eq!(r[0], 0.0, "dry on the left only");
    assert!(l[0] > 0.4);
    let balance = energy(&l[1..]) / energy(&r[1..]);
    assert!((0.7..1.4).contains(&balance), "balance {balance}");
}

#[test]
fn ping_pong_echoes_alternate() {
    let delay = |ping_pong: u32| {
        let params =
            format!(r#"{{ "time_ms": 100, "feedback": 0.6, "mix": 1, "ping_pong": {ping_pong} }}"#);
        chain(&[("d", "delay", r#"{ "stereo": true }"#, &params)])
    };
    let input = click(secs(0.6));
    let echo = |x: &[f32], k: usize| energy(&x[secs(0.1) * k - 100..secs(0.1) * k + 100]);

    let [l, r] = render(&mut delay(1), &input);
    assert_eq!(l[0], r[0], "the click itself is in the middle");
    for k in 1..=5 {
        let (here, there) = if k % 2 == 1 { (&l, &r) } else { (&r, &l) };
        assert!(echo(here, k) > 1e-5, "echo {k}");
        assert!(echo(there, k) < 1e-12, "echo {k} on the other side");
    }

    let [l, r] = render(&mut delay(0), &input);
    assert!(l == r, "side by side");
    assert!(echo(&l, 1) > 1e-5);
}

#[test]
fn ping_pong_dies_out_and_switches_without_a_click() {
    let (mut rig, mut control) = Rig::with_channels(SR, 1, 2);
    rig.install(
        control
            .compile_json(&format!(
                r#"{{ "nodes": [
                    {{ "id": "i", "type": "input" }},
                    {{ "id": "d", "type": "delay", "config": {{ "stereo": true }},
                       "params": {{ "time_ms": 20, "feedback": 0.95, "mix": 1 }} }},
                    {{ "id": "o", "type": "output" }} ],
                  "cables": [{}, {}] }}"#,
                cable("i.out", "d.in"),
                cable("d.out", "o.in")
            ))
            .unwrap(),
    );
    rig.reset();
    let input: Vec<f32> = (0..secs(1.0))
        .map(|n| 0.02 * (std::f32::consts::TAU * 220.0 * n as f32 / SR).sin())
        .collect();
    let (mut left, mut right) = (Vec::new(), Vec::new());
    for (k, piece) in input.chunks(secs(0.1)).enumerate() {
        let on = (k % 2) as f32;
        let (h, i) = control.set_param("d", "ping_pong", on).unwrap();
        assert!(rig.set_node_param(h, i, on));
        let [l, r] = render(&mut rig, piece);
        left.extend(l);
        right.extend(r);
    }
    for x in [&left, &right] {
        let worst = x
            .windows(3)
            .map(|w| (w[2] - 2.0 * w[1] + w[0]).abs())
            .fold(0.0, f32::max);
        assert!(worst < 0.03, "click of {worst}");
    }
    let silence = vec![0.0; secs(8.0)];
    let [l, r] = render(&mut rig, &silence);
    let end = secs(7.0);
    assert!(peak(&l[end..]).max(peak(&r[end..])) < 1e-3);
}

/// A mono guitar comes out of a stereo chorus wide, and out of a mono one in the middle.
#[test]
fn a_stereo_chorus_is_wide() {
    let input = noise(secs(1.0));
    let params = r#"{ "depth": 1 }"#;
    let [l, r] = render(
        &mut chain(&[("c", "chorus", r#"{ "stereo": true }"#, params)]),
        &input,
    );
    let side: Vec<f32> = l.iter().zip(&r).map(|(l, r)| l - r).collect();
    assert!(energy(&side) > 0.1 * energy(&l));
    let balance = energy(&l) / energy(&r);
    assert!((0.7..1.4).contains(&balance), "balance {balance}");
    let [mono, same] = render(&mut chain(&[("c", "chorus", "{}", params)]), &input);
    assert!(mono == same);
    assert!(l == mono, "the left side is the mono chorus");
}

#[test]
fn a_stereo_tremolo_can_take_turns_between_the_sides() {
    let tremolo = |auto_pan: u32| {
        let params =
            format!(r#"{{ "rate_hz": 2, "depth": 1, "wave": 1, "auto_pan": {auto_pan} }}"#);
        chain(&[("t", "tremolo", r#"{ "stereo": true }"#, &params)])
    };
    let input = noise(secs(1.0));
    let [l, r] = render(&mut tremolo(0), &input);
    assert!(l == r, "together");
    // At 2 Hz the sides swap after 125 ms, and then every 250 ms.
    let [l, r] = render(&mut tremolo(1), &input);
    for (at, loud, quiet) in [(0.25, &r, &l), (0.5, &l, &r), (0.75, &r, &l)] {
        let part = secs(at - 0.1)..secs(at + 0.1);
        assert!(energy(&loud[part.clone()]) > 1.0, "{at} s");
        assert!(energy(&quiet[part]) < 1e-6, "{at} s");
    }
}

#[test]
fn a_stereo_compressor_turns_both_sides_down_together() {
    let mut rig = chain(&[
        ("m", "mix", r#"{ "stereo": true }"#, r#"{ "pan": 0.75 }"#),
        (
            "c",
            "compressor",
            r#"{ "stereo": true }"#,
            r#"{ "sustain": 1 }"#,
        ),
    ]);
    let [l, r] = render(&mut rig, &noise(secs(0.5)));
    assert!(l.iter().zip(&r).all(|(l, r)| (l - r * 0.25).abs() < 1e-5));
}

#[test]
fn pan_moves_an_input_and_never_makes_it_louder() {
    let panned = |pan: f32| {
        let params = format!(r#"{{ "pan": {pan} }}"#);
        let mut rig = chain(&[("m", "mix", r#"{ "stereo": true }"#, &params)]);
        render(&mut rig, &click(8)).map(|x| x[0])
    };
    assert_eq!(panned(0.0), [0.5, 0.5]);
    assert_eq!(panned(-1.0), [0.5, 0.0]);
    assert_eq!(panned(1.0), [0.0, 0.5]);
    assert_eq!(panned(0.5), [0.25, 0.5]);
}

/// Two amps, one on either side.
#[test]
fn two_paths_play_on_either_side() {
    let node = |id: &str, node_type: &str, rest: &str| {
        format!(r#"{{ "id": "{id}", "type": "{node_type}" {rest} }}"#)
    };
    let mut rig = rig(
        &[
            node("i", "input", ""),
            node("s", "split", ""),
            node("a", "eq", ""),
            node("b", "gate", r#", "params": { "threshold_db": -96 }"#),
            node(
                "m",
                "mix",
                r#", "config": { "stereo": true }, "params": { "pan": -1, "pan2": 1, "in2_db": -60 }"#,
            ),
            node("o", "output", ""),
        ],
        &[
            cable("i.out", "s.in"),
            cable("s.out_a", "a.in"),
            cable("s.out_b", "b.in"),
            cable("a.out", "m.in"),
            cable("b.out", "m.in2"),
            cable("m.out", "o.in"),
        ],
    );
    let [l, r] = render(&mut rig, &noise(secs(0.2)));
    assert!(energy(&l) > 1e4 * energy(&r) && energy(&r) > 0.0);
}

/// The guitar, turned to one side by `pan`, taken apart into left and right; `left` and
/// `right` (a node's type and parameters) play one side each, and come together again.
fn apart(pan: f32, left: (&str, &str), right: (&str, &str)) -> Rig {
    let node = |id: &str, (node_type, params): (&str, &str)| {
        format!(r#"{{ "id": "{id}", "type": "{node_type}", "params": {params} }}"#)
    };
    rig(
        &[
            node("i", ("input", "{}")),
            format!(
                r#"{{ "id": "m", "type": "mix", "config": {{ "stereo": true }},
                      "params": {{ "pan": {pan} }} }}"#
            ),
            node("s", ("lr_split", "{}")),
            node("l", left),
            node("r", right),
            node("j", ("lr_join", "{}")),
            node("o", ("output", "{}")),
        ],
        &[
            cable("i.out", "m.in"),
            cable("m.out", "s.in"),
            cable("s.out_a", "l.in"),
            cable("s.out_b", "r.in"),
            cable("l.out", "j.in"),
            cable("r.out", "j.in2"),
            cable("j.out", "o.in"),
        ],
    )
}

#[test]
fn left_and_right_come_apart_and_together_unchanged() {
    let input = noise(secs(0.1));
    let flat = ("eq", "{}");
    for pan in [-1.0, -0.5, 0.0, 0.25, 1.0] {
        let params = format!(r#"{{ "pan": {pan} }}"#);
        let mut plain = chain(&[("m", "mix", r#"{ "stereo": true }"#, &params)]);
        let mut rig = apart(pan, flat, flat);
        assert!(
            render(&mut rig, &input) == render(&mut plain, &input),
            "pan {pan}"
        );
    }
}

#[test]
fn each_side_plays_through_its_own_nodes() {
    let amp = ("amp", "{}");
    let cab = ("cab", "{}");
    let input = noise(secs(0.2));
    let [l, r] = render(&mut apart(-1.0, amp, cab), &input);
    assert!(peak(&l) > 0.01 && peak(&r) < 1e-6, "only the amp plays");
    let [l, r] = render(&mut apart(1.0, amp, cab), &input);
    assert!(peak(&l) < 1e-3 && peak(&r) > 0.01, "only the cabinet plays");
}

/// The sides stay in time, however long one takes.
#[test]
fn left_and_right_arrive_together() {
    let cab = ("cab", r#"{ "cabinet": 0 }"#); // without an impulse response, but as late
    let eq = ("eq", "{}");
    for (left, right) in [(cab, eq), (eq, cab)] {
        let mut rig = apart(0.0, left, right);
        let latency = rig.latency_samples();
        assert!(latency > 0);
        for side in render(&mut rig, &click(1000)) {
            assert!(peak(&side[..latency]) < 1e-3, "early");
            assert!(side[latency] > 0.4, "late");
        }
    }
}

/// A mono cable is on both sides; a side that nothing is plugged into is silent.
#[test]
fn mono_comes_apart_and_one_side_alone_is_joined() {
    let nodes = ["input", "lr_split", "lr_join", "output"]
        .map(|t| format!(r#"{{ "id": "{t}", "type": "{t}" }}"#));
    for (out, to, expected) in [
        ("out_a", "in", [0.5, 0.0]),
        ("out_a", "in2", [0.0, 0.5]),
        ("out_b", "in", [0.5, 0.0]),
        ("out_b", "in2", [0.0, 0.5]),
    ] {
        let mut rig = rig(
            &nodes,
            &[
                cable("input.out", "lr_split.in"),
                cable(&format!("lr_split.{out}"), &format!("lr_join.{to}")),
                cable("lr_join.out", "output.in"),
            ],
        );
        assert_eq!(render(&mut rig, &click(8)).map(|x| x[0]), expected);
    }
}

/// The safety limiter turns both sides down together.
#[test]
fn the_limiter_keeps_the_image() {
    let mut rig = chain(&[(
        "m",
        "mix",
        r#"{ "stereo": true }"#,
        r#"{ "in_db": 12, "pan": -0.75 }"#,
    )]);
    let input: Vec<f32> = (0..secs(0.2))
        .map(|n| 0.9 * (std::f32::consts::TAU * 220.0 * n as f32 / SR).sin())
        .collect();
    let [l, r] = render(&mut rig, &input);
    assert!(peak(&l) < 0.9, "limited: {}", peak(&l));
    assert!(rig.take_meters().limiter_reduction_db > 6.0);
    for (l, r) in l.iter().zip(&r) {
        assert!((r - l * 0.25).abs() < 1e-5, "{l} and {r}");
    }
}
