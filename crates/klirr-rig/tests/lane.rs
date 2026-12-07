//! A lane that can be bypassed, as the editor has the engine play it: a splitter in front of it,
//! which sends the signal through the lane or past it, and a mixer behind it.

use klirr_rig::{Rig, RigControl};

const SR: f32 = 48_000.0;
const ECHO_MS: usize = 300;

fn ms(ms: usize) -> usize {
    ms * 48
}

/// The input, the nodes of the lane (type and parameters; their ids are `n0`, `n1`, ...), and
/// the output.
fn rig(lane: &[(&str, &str)], switched: bool) -> (Rig, RigControl) {
    let mut nodes = vec![
        r#"{ "id": "i", "type": "input" }"#.to_owned(),
        r#"{ "id": "o", "type": "output" }"#.to_owned(),
    ];
    let mut cables = Vec::new();
    let mut cable = |from: &str, out: &str, to: &str, input: &str| {
        cables.push(format!(
            r#"{{ "from": {{ "node": "{from}", "port": "{out}" }}, "to": {{ "node": "{to}", "port": "{input}" }} }}"#
        ));
    };
    let mut last = ("i".to_owned(), "out");
    if switched {
        nodes.push(r#"{ "id": "s", "type": "split", "params": { "mode": 0 } }"#.to_owned());
        nodes.push(r#"{ "id": "m", "type": "mix" }"#.to_owned());
        cable("i", "out", "s", "in");
        cable("s", "out_b", "m", "in2");
        cable("m", "out", "o", "in");
        last = ("s".to_owned(), "out_a");
    }
    for (k, (node_type, params)) in lane.iter().enumerate() {
        let id = format!("n{k}");
        nodes.push(format!(
            r#"{{ "id": "{id}", "type": "{node_type}", "params": {params} }}"#
        ));
        cable(&last.0, last.1, &id, "in");
        last = (id, "out");
    }
    cable(&last.0, last.1, if switched { "m" } else { "o" }, "in");
    let (mut rig, mut control) = Rig::with_channels(SR, 1, 2);
    let json = format!(
        r#"{{ "nodes": [{}], "cables": [{}] }}"#,
        nodes.join(","),
        cables.join(",")
    );
    rig.install(control.compile_json(&json).unwrap());
    rig.reset();
    render(&mut rig, &vec![0.0; ms(10)]); // delays are past fading in
    (rig, control)
}

fn render(rig: &mut Rig, input: &[f32]) -> Vec<f32> {
    let mut l = vec![0.0; input.len()];
    let mut r = vec![0.0; input.len()];
    rig.process_channels(&[input], &mut [&mut l, &mut r]);
    l
}

/// Presses the footswitch of a lane whose only node is `n0`.
fn press(rig: &mut Rig, control: &mut RigControl, on: bool, cut_off: bool) {
    let mode = if on { 0.0 } else { 1.0 };
    let (handle, index) = control.set_param("s", "mode", mode).unwrap();
    rig.set_node_param(handle, index, mode);
    if cut_off {
        let handle = control.set_bypass("n0", !on).unwrap();
        rig.set_node_bypass(handle, !on);
    }
}

fn click(len: usize) -> Vec<f32> {
    let mut x = vec![0.0; len];
    x[0] = 0.5;
    x
}

fn peak(x: &[f32]) -> f32 {
    x.iter().fold(0.0, |m, v| m.max(v.abs()))
}

fn sine(len: usize) -> Vec<f32> {
    (0..len)
        .map(|i| (i as f32 * 220.0 * std::f32::consts::TAU / SR).sin() * 0.2)
        .collect()
}

fn max_second_diff(x: &[f32]) -> f32 {
    x.windows(3)
        .fold(0.0, |m, w| m.max((w[2] - 2.0 * w[1] + w[0]).abs()))
}

const DELAY: (&str, &str) = (
    "delay",
    r#"{ "time_ms": 300, "feedback": 0.5, "mix": 0.5 }"#,
);
const AMP: (&str, &str) = ("amp", r#"{ "channel": 2, "gain": 0.8 }"#);

#[test]
fn a_lane_that_is_on_sounds_as_if_it_had_no_footswitch() {
    let input = sine(ms(500));
    for lane in [&[DELAY][..], &[AMP], &[AMP, DELAY]] {
        let plain = render(&mut rig(lane, false).0, &input);
        assert_eq!(render(&mut rig(lane, true).0, &input), plain);
    }
}

#[test]
fn echoes_ring_out() {
    let (mut rig, mut control) = rig(&[DELAY], true);
    render(&mut rig, &click(ms(100)));
    press(&mut rig, &mut control, false, false);
    let first = render(&mut rig, &vec![0.0; ms(ECHO_MS)]);
    let second = render(&mut rig, &vec![0.0; ms(ECHO_MS)]);
    assert!(peak(&first) > 0.05, "{}", peak(&first));
    assert!(peak(&second) > 0.02, "{}", peak(&second));
    // What is played meanwhile goes past the lane: as it is, and without echoes of its own.
    render(&mut rig, &vec![0.0; ms(10_000)]);
    let out = render(&mut rig, &click(ms(1000)));
    assert!((out[0] - 0.5).abs() < 1e-3, "{}", out[0]);
    assert!(peak(&out[ms(100)..]) < 1e-3, "{}", peak(&out[ms(100)..]));
}

#[test]
fn echoes_are_cut_off() {
    let (mut rig, mut control) = rig(&[DELAY], true);
    render(&mut rig, &click(ms(100)));
    press(&mut rig, &mut control, false, true);
    render(&mut rig, &vec![0.0; ms(20)]);
    let after = render(&mut rig, &vec![0.0; ms(1000)]);
    assert!(peak(&after) < 1e-4, "{}", peak(&after));
    // Nor are they back when the lane is.
    press(&mut rig, &mut control, true, true);
    let back = render(&mut rig, &vec![0.0; ms(1000)]);
    assert!(peak(&back) < 1e-4, "{}", peak(&back));
    // It is a delay again.
    render(&mut rig, &click(ms(100)));
    assert!(peak(&render(&mut rig, &vec![0.0; ms(ECHO_MS)])) > 0.05);
}

#[test]
fn switching_is_click_free() {
    for cut_off in [false, true] {
        let (mut rig, mut control) = rig(&[AMP], true);
        let mut out = Vec::new();
        for (k, chunk) in sine(ms(1000)).chunks(ms(250)).enumerate() {
            press(&mut rig, &mut control, k % 2 == 0, cut_off);
            out.extend(render(&mut rig, chunk));
        }
        // The steady parts set the bar: a click would stick out far above it.
        let steady = max_second_diff(&out[ms(100)..ms(240)]);
        let worst = max_second_diff(&out[ms(50)..]);
        assert!(worst < steady * 2.0, "switching: {worst}, steady: {steady}");
    }
}
