//! Amps side by side play in time with each other.

use klirr_rig::{Rig, load_model};

/// A made-up pedal that plays its input twice as loud.
const BOOST: &str = include_str!("boost.nam");

/// Chains of nodes from a splitter to a mixer, which puts the first on the left and the second
/// on the right.
fn rig(sample_rate: f32, lanes: [&[(&str, &str)]; 2]) -> Rig {
    let mut nodes = vec![
        r#"{ "id": "i", "type": "input" }"#.to_owned(),
        r#"{ "id": "s", "type": "split" }"#.to_owned(),
        r#"{ "id": "m", "type": "mix", "config": { "stereo": true },
             "params": { "pan": -1, "pan2": 1 } }"#
            .to_owned(),
        r#"{ "id": "o", "type": "output" }"#.to_owned(),
    ];
    let cable = |from: (&str, &str), to: (&str, &str)| {
        format!(
            r#"{{ "from": {{ "node": "{}", "port": "{}" }}, "to": {{ "node": "{}", "port": "{}" }} }}"#,
            from.0, from.1, to.0, to.1
        )
    };
    let mut cables = vec![
        cable(("i", "out"), ("s", "in")),
        cable(("m", "out"), ("o", "in")),
    ];
    for (k, lane) in lanes.into_iter().enumerate() {
        let mut from = ("s".to_owned(), ["out_a", "out_b"][k]);
        for (node_type, params) in lane {
            let id = format!("n{}", nodes.len());
            nodes.push(format!(
                r#"{{ "id": "{id}", "type": "{node_type}", "params": {params} }}"#
            ));
            cables.push(cable((&from.0, from.1), (&id, "in")));
            from = (id, "out");
        }
        cables.push(cable((&from.0, from.1), ("m", ["in", "in2"][k])));
    }
    let (mut rig, mut control) = Rig::with_channels(sample_rate, 1, 2);
    let model = load_model(BOOST.as_bytes()).unwrap();
    control.models().insert("boost", model);
    let json = format!(
        r#"{{ "nodes": [{}], "cables": [{}] }}"#,
        nodes.join(","),
        cables.join(",")
    );
    rig.install(control.compile_json(&json).unwrap());
    rig.reset();
    rig
}

/// Where a click comes out loudest on either side, in samples.
fn arrivals(rig: &mut Rig) -> [usize; 2] {
    let mut input = vec![0.0; 1000];
    input[0] = 0.01;
    let mut sides = [vec![0.0; 1000], vec![0.0; 1000]];
    let [l, r] = &mut sides;
    rig.process_channels(&[&input], &mut [l, r]);
    sides.map(|x| {
        let loudest = (0..x.len()).max_by(|&a, &b| x[a].abs().total_cmp(&x[b].abs()));
        let loudest = loudest.unwrap();
        assert!(x[loudest].abs() > 1e-3, "silence");
        loudest
    })
}

#[test]
fn a_klirr_amp_plays_in_time_with_a_nam_model() {
    let amp = ("amp", r#"{ "channel": 0, "gain": 0 }"#);
    let nam = ("nam:boost", "{}");
    // Without an impulse response, but as late as with one.
    let cab = ("cab", r#"{ "cabinet": 0 }"#);
    for sample_rate in [44_100.0, 48_000.0, 96_000.0] {
        for lanes in [
            [&[amp][..], &[nam][..]],
            [&[nam], &[amp]],
            [&[amp, cab], &[nam]],
            [&[amp, cab], &[nam, cab]],
        ] {
            let mut rig = rig(sample_rate, lanes);
            let latency = rig.latency_samples();
            assert!(latency > 0);
            assert_eq!(
                arrivals(&mut rig),
                [latency; 2],
                "{lanes:?} at {sample_rate} Hz"
            );
        }
    }
}
