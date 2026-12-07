//! Neural Amp Modeler models as nodes.

use klirr_rig::{Description, Rig, load_model, node_type_json};

/// A made-up pedal that plays its input twice as loud.
const BOOST: &str = include_str!("boost.nam");

/// input → the model `boost` → output.
fn description() -> Description {
    Description::from_json(
        r#"{
            "nodes": [
                { "id": "in", "type": "input" },
                { "id": "nam", "type": "nam:boost" },
                { "id": "out", "type": "output" }
            ],
            "cables": [
                { "from": { "node": "in", "port": "out" }, "to": { "node": "nam", "port": "in" } },
                { "from": { "node": "nam", "port": "out" }, "to": { "node": "out", "port": "in" } }
            ]
        }"#,
    )
    .unwrap()
}

fn rig(sample_rate: f32, file: &str, params: &[(&str, f64)]) -> Rig {
    let (mut rig, mut control) = Rig::with_control(sample_rate);
    let model = load_model(file.as_bytes()).unwrap();
    control.models().insert("boost", model);
    let mut description = description();
    let node = description.node_mut("nam").unwrap();
    for &(name, value) in params {
        node.params.insert(name.to_owned(), value);
    }
    rig.install(control.compile(&description).unwrap());
    rig
}

/// The level of a 1 kHz sine of amplitude 0.05 after `rig`, relative to what went in.
fn gain(rig: &mut Rig) -> f32 {
    let sr = rig.sample_rate();
    let input: Vec<f32> = (0..sr as usize / 2)
        .map(|n| 0.05 * (std::f32::consts::TAU * 1000.0 * n as f32 / sr).sin())
        .collect();
    let mut out = vec![0.0; input.len()];
    rig.process(&input, &mut out);
    let rms = |x: &[f32]| (x.iter().map(|v| v * v).sum::<f32>() / x.len() as f32).sqrt();
    let half = input.len() / 2;
    rms(&out[half..]) / rms(&input[half..])
}

fn assert_gain(got: f32, expected: f32) {
    assert!((got / expected - 1.0).abs() < 0.01, "{got}, not {expected}");
}

#[test]
fn plays_the_model_at_any_rate() {
    for sr in [44_100.0, 48_000.0, 88_200.0, 96_000.0] {
        let mut rig = rig(sr, BOOST, &[]);
        assert_gain(gain(&mut rig), 2.0);
        let resampled = sr != 48_000.0;
        assert_eq!(rig.latency_samples() > 0, resampled, "{sr} Hz");
    }
}

#[test]
fn has_input_and_output_levels() {
    let ten = 10.0_f32.powf(0.5);
    assert_gain(
        gain(&mut rig(48_000.0, BOOST, &[("input_db", 10.0)])),
        2.0 * ten,
    );
    assert_gain(
        gain(&mut rig(48_000.0, BOOST, &[("output_db", -10.0)])),
        2.0 / ten,
    );
}

#[test]
fn evens_out_the_loudness_of_amps_but_not_of_pedals() {
    let file = |gear: &str, loudness: f64| {
        BOOST.replace(
            r#""gear_type": "pedal""#,
            &format!(r#""gear_type": "{gear}", "loudness": {loudness}"#),
        )
    };
    let play = |gear: &str, loudness: f64| gain(&mut rig(48_000.0, &file(gear, loudness), &[]));
    assert_gain(play("amp", -18.0), 2.0);
    assert_gain(play("amp", -12.0), 2.0 * 10.0_f32.powf(-6.0 / 20.0));
    assert_gain(play("amp_cab", -24.0), 2.0 * 10.0_f32.powf(6.0 / 20.0));
    assert_gain(play("pedal", -12.0), 2.0);
    // A file cannot ask for any gain at all.
    assert!(play("amp", -1000.0) < 2.0 * 32.0);
}

#[test]
fn output_is_independent_of_block_size() {
    let input: Vec<f32> = (0..8000).map(|n| 0.1 * (n as f32 * 0.07).sin()).collect();
    let render = |block: usize| {
        let mut rig = rig(44_100.0, BOOST, &[("input_db", 3.0)]);
        let mut out = vec![0.0; input.len()];
        for (i, o) in input.chunks(block).zip(out.chunks_mut(block)) {
            rig.process(i, o);
        }
        out
    };
    let whole = render(128);
    for block in [1, 37, 480] {
        assert_eq!(render(block), whole, "block {block}");
    }
}

#[test]
fn a_model_that_is_not_loaded_is_refused() {
    let (mut rig, mut control) = Rig::with_control(48_000.0);
    let error = control.compile(&description()).unwrap_err().to_string();
    assert!(error.contains("not loaded"), "{error}");
    control
        .models()
        .insert("boost", load_model(BOOST.as_bytes()).unwrap());
    rig.install(control.compile(&description()).unwrap());
    assert_gain(gain(&mut rig), 2.0);
}

#[test]
fn the_editor_can_ask_about_the_type() {
    let json = node_type_json("nam:whatever", "").unwrap();
    let v: serde_json::Value = serde_json::from_str(&json).unwrap();
    assert_eq!(v["type"], "nam:whatever");
    assert_eq!(v["params"][0]["name"], "input_db");
    assert_eq!(v["ports"].as_array().unwrap().len(), 2);
    assert!(node_type_json("nam:whatever", r#"{"stereo":true}"#).is_err());
}
