//! Analyzer nodes: they leave the sound as it is, and hand on what they hear.

use klirr_rig::{Rig, RigControl, TAP_BYTES};

const SR: f32 = 48_000.0;

/// What an analyzer heard: its id, and the samples of each channel.
type Packet = (String, Vec<Vec<f32>>);

fn parse(mut bytes: &[u8]) -> Vec<Packet> {
    let mut out = Vec::new();
    while !bytes.is_empty() {
        let word =
            |i: usize| u32::from_le_bytes(bytes[4 * i..4 * i + 4].try_into().unwrap()) as usize;
        let (id_len, channels, frames) = (word(0), word(1), word(2));
        let id = std::str::from_utf8(&bytes[12..12 + id_len]).unwrap();
        let at = 12 + id_len.next_multiple_of(4);
        let samples: Vec<f32> = bytes[at..at + channels * frames * 4]
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect();
        out.push((
            id.to_owned(),
            samples.chunks(frames).map(<[f32]>::to_vec).collect(),
        ));
        bytes = &bytes[at + channels * frames * 4..];
    }
    out
}

fn take(rig: &mut Rig) -> Vec<Packet> {
    let mut buffer = vec![0; TAP_BYTES];
    let len = rig.take_taps(&mut buffer);
    parse(&buffer[..len])
}

/// A chain of nodes (id, type, configuration) from the input to the output.
fn chain(nodes: &[(&str, &str, &str)]) -> (Rig, RigControl) {
    let (mut rig, mut control) = Rig::with_channels(SR, 1, 2);
    let all = [&[("i", "input", "{}")], nodes, &[("o", "output", "{}")]].concat();
    let json: Vec<String> = all
        .iter()
        .map(|(id, t, config)| format!(r#"{{ "id": "{id}", "type": "{t}", "config": {config} }}"#))
        .collect();
    let cables: Vec<String> = all
        .windows(2)
        .map(|w| {
            let (a, b) = (w[0].0, w[1].0);
            format!(
                r#"{{ "from": {{ "node": "{a}", "port": "out" }}, "to": {{ "node": "{b}", "port": "in" }} }}"#
            )
        })
        .collect();
    let json = format!(
        r#"{{ "nodes": [{}], "cables": [{}] }}"#,
        json.join(","),
        cables.join(",")
    );
    rig.install(control.compile_json(&json).unwrap());
    rig.reset();
    (rig, control)
}

fn tone(len: usize) -> Vec<f32> {
    (0..len).map(|i| 0.2 * (i as f32 * 0.05).sin()).collect()
}

fn render(rig: &mut Rig, input: &[f32]) -> [Vec<f32>; 2] {
    let mut out = [vec![0.0; input.len()], vec![0.0; input.len()]];
    let [l, r] = &mut out;
    rig.process_channels(&[input], &mut [l, r]);
    out
}

#[test]
fn analyzers_leave_the_sound_as_it_is() {
    let stereo = r#"{ "stereo": true }"#;
    let (mut plain, _) = chain(&[("d", "reverb", stereo)]);
    let (mut watched, _) = chain(&[
        ("level", "level", "{}"),
        ("d", "reverb", stereo),
        ("spectrum", "spectrum", stereo),
        ("stereo", "stereo", stereo),
        ("oscilloscope", "oscilloscope", stereo),
    ]);
    assert_eq!(plain.latency_samples(), watched.latency_samples());
    let x = tone(9600);
    assert_eq!(render(&mut plain, &x), render(&mut watched, &x));
}

#[test]
fn analyzers_hand_on_what_they_hear() {
    let (mut rig, _) = chain(&[
        ("first", "level", "{}"),
        ("ünd", "spectrum", r#"{ "stereo": true }"#),
    ]);
    let x = tone(3000);
    // In pieces, and over the end of the ring.
    for piece in x.chunks(1000).cycle().take(9) {
        render(&mut rig, piece);
        let heard = take(&mut rig);
        let ids: Vec<&str> = heard.iter().map(|(id, _)| id.as_str()).collect();
        assert_eq!(ids, ["first", "ünd"]);
        assert_eq!(heard[0].1, [piece]);
        assert_eq!(heard[1].1, [piece, piece]);
    }
    assert_eq!(take(&mut rig), []); // all taken
}

#[test]
fn the_newest_samples_are_kept() {
    let (mut rig, _) = chain(&[("a", "level", "{}")]);
    let x = tone(20_000);
    render(&mut rig, &x);
    let heard = take(&mut rig);
    let kept = &heard[0].1[0];
    assert!(kept.len() >= 6400, "{}", kept.len());
    assert_eq!(kept[..], x[x.len() - kept.len()..]);
}

#[test]
fn what_does_not_fit_is_dropped() {
    let (mut rig, _) = chain(&[("a", "level", "{}"), ("b", "level", "{}")]);
    let x = tone(100);
    render(&mut rig, &x);
    let mut buffer = vec![0; 600]; // one packet is 416 bytes long
    let len = rig.take_taps(&mut buffer);
    let heard = parse(&buffer[..len]);
    assert_eq!(heard, [("a".to_owned(), vec![x])]);
    assert_eq!(take(&mut rig), []);
    assert_eq!(rig.take_taps(&mut []), 0);
}

#[test]
fn a_bypassed_analyzer_hears_nothing_and_plays_on() {
    let (mut rig, mut control) = chain(&[("a", "level", "{}")]);
    let (mut plain, _) = chain(&[]);
    let a = control.set_bypass("a", true).unwrap();
    rig.set_node_bypass(a, true);
    let x = tone(4800);
    let (got, expected) = (render(&mut rig, &x), render(&mut plain, &x));
    for (g, e) in got[0].iter().zip(&expected[0]) {
        assert!((g - e).abs() < 1e-6, "{g} {e}");
    }
    take(&mut rig);
    render(&mut rig, &x);
    assert_eq!(take(&mut rig), []);
    rig.set_node_bypass(a, false);
    render(&mut rig, &x);
    assert_eq!(take(&mut rig)[0].1, [x]);
}

/// The input goes through `nodes` to the first jack of a compare node, and past them to its second.
fn comparison(config: &str, node: &str) -> (Rig, RigControl) {
    let (mut rig, mut control) = Rig::with_channels(SR, 1, 2);
    let json = format!(
        r#"{{
            "nodes": [
                {{ "id": "i", "type": "input" }},
                {{ "id": "s", "type": "split" }},
                {node},
                {{ "id": "c", "type": "compare", "config": {config} }},
                {{ "id": "o", "type": "output" }}
            ],
            "cables": [
                {{ "from": {{ "node": "i", "port": "out" }}, "to": {{ "node": "s", "port": "in" }} }},
                {{ "from": {{ "node": "s", "port": "out_a" }}, "to": {{ "node": "n", "port": "in" }} }},
                {{ "from": {{ "node": "n", "port": "out" }}, "to": {{ "node": "c", "port": "in" }} }},
                {{ "from": {{ "node": "s", "port": "out_b" }}, "to": {{ "node": "c", "port": "in2" }} }},
                {{ "from": {{ "node": "c", "port": "out" }}, "to": {{ "node": "o", "port": "in" }} }}
            ]
        }}"#
    );
    rig.install(control.compile_json(&json).unwrap());
    rig.reset();
    (rig, control)
}

#[test]
fn compare_plays_only_the_first_of_the_signals_it_hears() {
    let x = tone(4800);
    let amp = r#"{ "id": "n", "type": "amp" }"#;
    let (mut plain, _) = chain(&[("n", "amp", "{}")]);
    let expected = render(&mut plain, &x);
    for config in ["{}", r#"{ "stereo": true }"#] {
        let (mut rig, mut control) = comparison(config, amp);
        assert_eq!(rig.latency_samples(), plain.latency_samples());
        assert_eq!(render(&mut rig, &x), expected);
        // Frozen, too.
        let c = control.set_bypass("c", true).unwrap();
        rig.set_node_bypass(c, true);
        rig.reset();
        assert_eq!(render(&mut rig, &x), expected);
    }
}

#[test]
fn compare_hears_both_signals_at_the_same_time() {
    let x = tone(1000);
    let eq = r#"{ "id": "n", "type": "eq", "bypass": true }"#;
    for (config, channels) in [("{}", 2), (r#"{ "stereo": true }"#, 4)] {
        let (mut rig, _) = comparison(config, eq);
        render(&mut rig, &x);
        assert_eq!(
            take(&mut rig),
            [("c".to_owned(), vec![x.clone(); channels])]
        );
    }
    // Through an amp one is late, and the other waits for it.
    let (mut rig, _) = comparison("{}", r#"{ "id": "n", "type": "amp" }"#);
    let late = rig.latency_samples();
    assert!(late > 0);
    render(&mut rig, &x);
    let heard = take(&mut rig);
    let [a, b] = &heard[0].1[..] else {
        panic!("{} channels", heard[0].1.len())
    };
    assert_eq!(b[..late], vec![0.0; late]);
    assert_eq!(b[late..], x[..1000 - late]);
    assert_ne!(a, b);
}

#[test]
fn compare_with_nothing_to_compare_hears_silence() {
    let (mut rig, _) = chain(&[("c", "compare", "{}")]);
    let x = tone(100);
    render(&mut rig, &x);
    assert_eq!(take(&mut rig)[0].1, [x, vec![0.0; 100]]);
}
