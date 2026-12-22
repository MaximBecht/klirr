//! The sample player node: in the graph, it plays the recording its setting names.

use std::sync::Arc;

use klirr_rig::{Recording, Rig, RigControl};

const SR: f32 = 48_000.0;
/// Longer than any fade or dip.
const WHILE: usize = 4800;

/// A second of a steady level on the left and another on the right.
fn steady(left: f32, right: f32) -> Arc<Recording> {
    let n = SR as usize;
    let samples = [vec![left; n], vec![right; n]].concat();
    Arc::new(Recording::new(samples, 2, SR).unwrap())
}

fn graph(config: &str, cables: &[(&str, &str)]) -> String {
    let cables: Vec<String> = cables
        .iter()
        .map(|(a, b)| {
            format!(
                r#"{{ "from": {{ "node": "{a}", "port": "out" }}, "to": {{ "node": "{b}", "port": "in" }} }}"#
            )
        })
        .collect();
    format!(
        r#"{{ "nodes": [
            {{ "id": "i", "type": "input" }},
            {{ "id": "p", "type": "player", "config": {config} }},
            {{ "id": "o", "type": "output" }}
        ], "cables": [{}] }}"#,
        cables.join(",")
    )
}

const CHAIN: [(&str, &str); 2] = [("i", "p"), ("p", "o")];

fn rig(config: &str, cables: &[(&str, &str)]) -> (Rig, RigControl) {
    let (mut rig, mut control) = Rig::with_channels(SR, 1, 2);
    rig.install(control.compile_json(&graph(config, cables)).unwrap());
    rig.reset();
    (rig, control)
}

fn act(rig: &mut Rig, control: &RigControl, name: &str) -> bool {
    let (handle, index) = control.action("p", name).unwrap();
    rig.node_action(handle, index)
}

/// Plays a steady level for a while, and returns what comes out at the end.
fn run(rig: &mut Rig, level: f32, n: usize) -> [f32; 2] {
    let (mut l, mut r) = (vec![0.0; n], vec![0.0; n]);
    rig.process_channels(&[&vec![level; n]], &mut [&mut l, &mut r]);
    [l[n - 1], r[n - 1]]
}

fn assert_near(out: [f32; 2], expected: [f32; 2]) {
    for (y, e) in out.iter().zip(expected) {
        assert!((y - e).abs() < 1e-4, "{out:?} is not {expected:?}");
    }
}

#[test]
fn it_plays_along_with_what_comes_in() {
    for (config, sample) in [("{}", [0.2, 0.2]), (r#"{ "stereo": true }"#, [0.1, 0.3])] {
        let (mut rig, mut control) = rig(config, &CHAIN);
        assert_eq!(rig.take_taps(&mut [0; 256]), 0, "nothing in it to show");
        rig.load_recording(&mut control, "", steady(0.1, 0.3));
        assert_near(run(&mut rig, 0.5, WHILE), [0.5; 2]);
        assert!(act(&mut rig, &control, "play"));
        assert_near(run(&mut rig, 0.5, WHILE), sample.map(|x| x + 0.5));

        let mut taps = [0; 256];
        assert_eq!(rig.take_taps(&mut taps), 12 + 4 + 3 * 4);
        let status: Vec<f32> = taps[16..28]
            .chunks(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect();
        assert_eq!(status, [1.0, 0.1, 1.0]);

        assert!(act(&mut rig, &control, "stop"));
        assert_near(run(&mut rig, 0.5, WHILE), [0.5; 2]);
    }
}

#[test]
fn it_needs_no_input_to_be_heard() {
    let (mut rig, mut control) = rig("{}", &[("p", "o")]);
    rig.load_recording(&mut control, "", steady(0.2, 0.2));
    act(&mut rig, &control, "play");
    assert_near(run(&mut rig, 0.5, WHILE), [0.2; 2]);
}

#[test]
fn it_plays_what_its_setting_names_whenever_that_was_loaded() {
    let (mut rig, mut control) = rig(r#"{ "sample": "b" }"#, &CHAIN);
    let play = |rig: &mut Rig, control: &RigControl| {
        act(rig, control, "play");
        run(rig, 0.0, WHILE)
    };
    rig.load_recording(&mut control, "a", steady(0.1, 0.1));
    assert_near(play(&mut rig, &control), [0.0; 2]);
    // Loaded after the node was built.
    rig.load_recording(&mut control, "b", steady(0.2, 0.2));
    assert_near(play(&mut rig, &control), [0.2; 2]);
    // Loaded before.
    let patch = control.compile_json(&graph(r#"{ "sample": "a" }"#, &CHAIN));
    rig.submit(patch.unwrap());
    assert_near(run(&mut rig, 0.0, WHILE), [0.0; 2]);
    assert_near(play(&mut rig, &control), [0.1; 2]);
    // Another one in its place stops it.
    rig.load_recording(&mut control, "a", steady(0.3, 0.3));
    assert_near(run(&mut rig, 0.0, WHILE), [0.0; 2]);
    assert_near(play(&mut rig, &control), [0.3; 2]);
}

#[test]
fn level_loop_and_bypass() {
    let (mut rig, mut control) = rig("{}", &CHAIN);
    rig.load_recording(&mut control, "", steady(0.5, 0.5));
    let second = SR as usize;
    act(&mut rig, &control, "play");
    assert_near(run(&mut rig, 0.0, second + WHILE), [0.5; 2]);

    let mut set = |rig: &mut Rig, name: &str, value: f32| {
        let (handle, index) = control.set_param("p", name, value).unwrap();
        rig.set_node_param(handle, index, value);
    };
    set(&mut rig, "level_db", -60.0);
    assert_near(run(&mut rig, 0.0, 4 * WHILE), [0.0005; 2]);
    set(&mut rig, "level_db", 0.0);
    set(&mut rig, "loop", 0.0);
    assert_near(run(&mut rig, 0.0, second), [0.0; 2]);

    act(&mut rig, &control, "play");
    let handle = control.set_bypass("p", true).unwrap();
    rig.set_node_bypass(handle, true);
    assert_near(run(&mut rig, 0.2, WHILE), [0.2; 2]);
    assert!(!act(&mut rig, &control, "play"));
    rig.set_node_bypass(handle, false);
    assert_near(run(&mut rig, 0.2, WHILE), [0.2; 2]);
}

#[test]
fn a_bypassed_rig_plays_the_recording_as_it_is() {
    let (mut rig, mut control) = Rig::with_channels(SR, 1, 2);
    rig.load_recording(&mut control, "", steady(0.1, 0.3));
    rig.set_param(klirr_dsp::Param::Bypass, 1.0);
    let (handle, index) = control.action("player", "play").unwrap();
    rig.node_action(handle, index);
    for _ in 0..4 {
        run(&mut rig, 0.5, 2048); // the fade settles
    }
    assert_near(run(&mut rig, 0.5, 2048), [0.6, 0.8]);
}
