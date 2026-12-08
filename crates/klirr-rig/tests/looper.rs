//! The looper node: in the graph, it plays what it recorded, and does not lose it.

use klirr_rig::{Rig, RigControl};

const SR: f32 = 48_000.0;
/// Longer than any fade or dip.
const WHILE: usize = 4800;

/// A rig with the nodes `i` (input), `l` (looper), `d` (reverb, dry) and `o` (output).
fn rig(config: &str, cables: &[(&str, &str)]) -> (Rig, RigControl) {
    let (mut rig, mut control) = Rig::with_channels(SR, 1, 2);
    rig.install(control.compile_json(&graph(config, false, cables)).unwrap());
    rig.reset();
    (rig, control)
}

fn graph(config: &str, bypass: bool, cables: &[(&str, &str)]) -> String {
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
            {{ "id": "l", "type": "looper", "bypass": {bypass}, "config": {config} }},
            {{ "id": "d", "type": "reverb", "params": {{ "mix": 0 }} }},
            {{ "id": "o", "type": "output" }}
        ], "cables": [{}] }}"#,
        cables.join(",")
    )
}

const CHAIN: [(&str, &str); 2] = [("i", "l"), ("l", "o")];

fn act(rig: &mut Rig, control: &RigControl, name: &str) -> bool {
    let (handle, index) = control.action("l", name).unwrap();
    rig.node_action(handle, index)
}

fn repatch(rig: &mut Rig, control: &mut RigControl, cables: &[(&str, &str)]) {
    rig.submit(control.compile_json(&graph("{}", false, cables)).unwrap());
    play(rig, 0.0, WHILE);
    drop(rig.take_retired());
}

/// Plays a steady level for a while, and returns what comes out at the end.
fn play(rig: &mut Rig, level: f32, n: usize) -> [f32; 2] {
    let (mut l, mut r) = (vec![0.0; n], vec![0.0; n]);
    rig.process_channels(&[&vec![level; n]], &mut [&mut l, &mut r]);
    [l[n - 1], r[n - 1]]
}

/// The looper's state, as in `LooperNode::status`, and the length of its loop.
fn status(rig: &mut Rig) -> (f32, f32) {
    let mut buffer = [0; 256];
    let len = rig.take_taps(&mut buffer);
    // The header, the id, five values.
    assert_eq!(len, 12 + 4 + 5 * 4);
    assert_eq!(buffer[..13], [1, 0, 0, 0, 1, 0, 0, 0, 5, 0, 0, 0, b'l']);
    let value = |i: usize| f32::from_le_bytes(buffer[16 + 4 * i..20 + 4 * i].try_into().unwrap());
    (value(0), value(2))
}

/// A rig that plays a loop of a steady 0.25.
fn looping(config: &str) -> (Rig, RigControl) {
    let (mut rig, control) = rig(config, &CHAIN);
    assert!(act(&mut rig, &control, "press"));
    play(&mut rig, 0.25, 2 * WHILE);
    assert!(act(&mut rig, &control, "press"));
    play(&mut rig, 0.0, WHILE);
    (rig, control)
}

const NEAR: f32 = 1e-4;

fn assert_near(out: [f32; 2], expected: f32) {
    for y in out {
        assert!((y - expected).abs() < NEAR, "{out:?} is not {expected}");
    }
}

#[test]
fn it_plays_along_with_what_comes_in() {
    for config in ["{}", r#"{ "stereo": true }"#] {
        let (mut rig, control) = looping(config);
        assert_near(play(&mut rig, 0.0, WHILE), 0.25);
        assert_near(play(&mut rig, 0.5, WHILE), 0.75);
        assert_eq!(status(&mut rig), (2.0, 0.2));
        assert!(act(&mut rig, &control, "stop"));
        assert_near(play(&mut rig, 0.5, WHILE), 0.5);
        assert_eq!(status(&mut rig), (4.0, 0.2));
        assert!(act(&mut rig, &control, "clear"));
        assert_eq!(status(&mut rig), (0.0, 0.0));
        assert!(control.action("l", "dance").is_none());
        assert!(control.action("o", "press").is_none());
    }
}

#[test]
fn unplugging_it_keeps_the_loop() {
    let (mut rig, mut control) = looping("{}");
    repatch(&mut rig, &mut control, &[]);
    assert_near(play(&mut rig, 0.5, WHILE), 0.0);
    assert_eq!(status(&mut rig), (2.0, 0.2));
    // It needs no input to be heard.
    repatch(&mut rig, &mut control, &[("l", "d"), ("d", "o")]);
    assert_near(play(&mut rig, 0.5, WHILE), 0.25);
    repatch(&mut rig, &mut control, &CHAIN);
    assert_near(play(&mut rig, 0.5, WHILE), 0.75);
}

#[test]
fn bypassing_it_stops_it_and_keeps_the_loop() {
    let (mut rig, mut control) = looping("{}");
    let handle = control.set_bypass("l", true).unwrap();
    rig.set_node_bypass(handle, true);
    assert_near(play(&mut rig, 0.5, WHILE), 0.5);
    assert_eq!(status(&mut rig), (4.0, 0.2));
    assert!(!act(&mut rig, &control, "press"));
    rig.set_node_bypass(handle, false);
    assert_near(play(&mut rig, 0.5, WHILE), 0.5);
    assert!(act(&mut rig, &control, "press"));
    assert_near(play(&mut rig, 0.5, WHILE), 0.75);
}

#[test]
fn a_reset_keeps_the_loop() {
    let (mut rig, control) = looping("{}");
    rig.reset();
    assert_near(play(&mut rig, 0.0, WHILE), 0.0);
    assert!(act(&mut rig, &control, "press"));
    assert_near(play(&mut rig, 0.0, WHILE), 0.25);
}

#[test]
fn the_level_is_that_of_the_loop() {
    let (mut rig, mut control) = looping("{}");
    let (handle, index) = control.set_param("l", "level_db", -60.0).unwrap();
    rig.set_node_param(handle, index, -60.0);
    play(&mut rig, 0.0, 10 * WHILE);
    let [y, _] = play(&mut rig, 0.5, WHILE);
    assert!((y - 0.50025).abs() < NEAR, "{y}");
}

#[test]
fn the_output_does_not_depend_on_the_block_size() {
    let render = |block: usize| {
        let (mut rig, control) = rig("{}", &CHAIN);
        let x: Vec<f32> = (0..48_000)
            .map(|i| 0.3 * (i as f32 * 0.013).sin())
            .collect();
        let mut out = Vec::new();
        for (k, part) in x.chunks(12_000).enumerate() {
            act(&mut rig, &control, ["press", "press", "press", "undo"][k]);
            for chunk in part.chunks(block) {
                let mut y = vec![0.0; chunk.len()];
                rig.process_channels(&[chunk], &mut [&mut y]);
                out.extend(y);
            }
        }
        out
    };
    let expected = render(128);
    for block in [1, 77, 5000] {
        assert_eq!(render(block), expected, "block size {block}");
    }
}

/// The guitar goes to the looper, for the chords, or past it, for a solo over them.
#[test]
fn a_loop_plays_on_while_the_guitar_goes_elsewhere() {
    let (mut rig, mut control) = Rig::with_channels(SR, 1, 2);
    let json = r#"{ "nodes": [
        { "id": "i", "type": "input" },
        { "id": "ab", "type": "split", "params": { "mode": 1 } },
        { "id": "l", "type": "looper" },
        { "id": "m", "type": "mix" },
        { "id": "o", "type": "output" }
    ], "cables": [
        { "from": { "node": "i", "port": "out" }, "to": { "node": "ab", "port": "in" } },
        { "from": { "node": "ab", "port": "out_a" }, "to": { "node": "m", "port": "in" } },
        { "from": { "node": "ab", "port": "out_b" }, "to": { "node": "l", "port": "in" } },
        { "from": { "node": "l", "port": "out" }, "to": { "node": "m", "port": "in2" } },
        { "from": { "node": "m", "port": "out" }, "to": { "node": "o", "port": "in" } }
    ] }"#;
    rig.install(control.compile_json(json).unwrap());
    rig.reset();
    act(&mut rig, &control, "press");
    play(&mut rig, 0.25, 2 * WHILE);
    act(&mut rig, &control, "press");
    let (handle, index) = control.set_param("ab", "mode", 0.0).unwrap();
    rig.set_node_param(handle, index, 0.0);
    play(&mut rig, 0.3, 3 * WHILE);
    // The solo is not recorded, and not played through the looper too.
    assert_near(play(&mut rig, 0.3, 2 * WHILE), 0.55);
    assert_near(play(&mut rig, 0.0, 2 * WHILE), 0.25);
}
