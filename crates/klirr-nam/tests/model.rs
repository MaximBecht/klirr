//! Loads synthetic `.nam` files and checks the models against plain reference implementations.

mod common;

use common::*;
use klirr_nam::{Architecture, Metadata, Model, NamError};
use serde_json::json;

/// Runs `model` over `input` after its prewarm, and the reference over the same silence plus
/// `input`, then compares the outputs relative to their peak.
fn assert_close(model_out: &[f32], reference: &[f32], what: &str) {
    let peak = reference.iter().fold(0.0_f32, |m, v| m.max(v.abs()));
    assert!(peak > 1e-3, "{what}: reference output is silent");
    let worst = model_out
        .iter()
        .zip(reference)
        .map(|(a, b)| (a - b).abs())
        .fold(0.0_f32, f32::max);
    assert!(
        worst <= 1e-4 * peak.max(1.0),
        "{what}: worst difference {worst} (peak {peak})"
    );
}

fn check_wavenet(arrays: &[ArraySpec], seed: u64, what: &str) {
    let weights = wavenet_weights(arrays, seed);
    let mut model = Model::from_json(&wavenet_json(arrays, &weights)).unwrap();
    assert_eq!(model.architecture(), Architecture::WaveNet);

    let input = pluck_signal(3000, 48_000.0);
    let mut out = vec![0.0; input.len()];
    model.process(&input, &mut out);

    let mut padded = vec![0.0; model.prewarm_samples()];
    padded.extend_from_slice(&input);
    let reference = reference_wavenet(arrays, &weights, &padded);
    assert_close(&out, &reference[model.prewarm_samples()..], what);
}

#[test]
fn wavenet_matches_reference() {
    let mut second = ArraySpec::new(3, 1, &[1, 3, 9]);
    second.head_bias = true;
    check_wavenet(&[ArraySpec::new(4, 3, &[1, 2, 4, 8]), second], 1, "plain");
}

#[test]
fn wavenet_single_array() {
    check_wavenet(&[ArraySpec::new(5, 1, &[1, 2, 4])], 2, "single array");
}

#[test]
fn wavenet_kernel_sizes() {
    for k in [1, 2, 4] {
        let mut a = ArraySpec::new(3, 2, &[1, 2, 16]);
        a.kernel_size = k;
        let mut b = ArraySpec::new(2, 1, &[3, 1]);
        b.kernel_size = k;
        check_wavenet(&[a, b], 3 + k as u64, &format!("kernel {k}"));
    }
}

#[test]
fn wavenet_gated() {
    let mut a = ArraySpec::new(4, 2, &[1, 2, 4]);
    a.gated = true;
    let mut b = ArraySpec::new(2, 1, &[1, 8]);
    b.gated = true;
    b.head_bias = true;
    check_wavenet(&[a, b], 7, "gated");
}

#[test]
fn wavenet_activations() {
    for (i, act) in [
        "Fasttanh",
        "Hardtanh",
        "ReLU",
        "LeakyReLU",
        "Sigmoid",
        "SiLU",
        "Hardswish",
    ]
    .into_iter()
    .enumerate()
    {
        let mut a = ArraySpec::new(4, 1, &[1, 2, 4]);
        a.activation = json!(act);
        a.head_bias = true;
        check_wavenet(&[a], 10 + i as u64, act);
    }
}

#[test]
fn standard_wavenet_matches_reference() {
    // Weights scaled down so 20 layers of random weights stay in a sane range.
    let arrays = standard();
    let weights: Vec<f32> = wavenet_weights(&arrays, 99)
        .iter()
        .map(|w| w * 0.5)
        .collect();
    let mut model = Model::from_json(&wavenet_json(&arrays, &weights)).unwrap();
    assert_eq!(model.prewarm_samples(), 1 + 2 * 2 * 1023);
    let input = pluck_signal(600, 48_000.0);
    let mut out = vec![0.0; input.len()];
    model.process(&input, &mut out);
    let mut padded = vec![0.0; model.prewarm_samples()];
    padded.extend_from_slice(&input);
    let reference = reference_wavenet(&arrays, &weights, &padded);
    assert_close(&out, &reference[model.prewarm_samples()..], "standard");
}

#[test]
fn lstm_matches_reference() {
    for (hidden, layers) in [(6, 1), (5, 2)] {
        let weights = Rng::new(hidden as u64).vec(lstm_weight_count(hidden, layers), 0.5);
        // A low sample rate keeps the half-second prewarm short.
        let json = lstm_json(hidden, layers, &weights, json!({ "sample_rate": 2000.0 }));
        let mut model = Model::from_json(&json).unwrap();
        assert_eq!(model.architecture(), Architecture::Lstm);
        assert_eq!(model.prewarm_samples(), 1000);

        let input = pluck_signal(2000, 48_000.0);
        let mut out = vec![0.0; input.len()];
        model.process(&input, &mut out);
        let mut padded = vec![0.0; model.prewarm_samples()];
        padded.extend_from_slice(&input);
        let reference = reference_lstm(hidden, layers, &weights, &padded);
        assert_close(
            &out,
            &reference[model.prewarm_samples()..],
            &format!("LSTM {hidden}x{layers}"),
        );
    }
}

fn small_wavenet() -> Model {
    let arrays = [ArraySpec::new(4, 2, &[1, 2, 4]), {
        let mut b = ArraySpec::new(2, 1, &[1, 2]);
        b.head_bias = true;
        b
    }];
    Model::from_json(&wavenet_json(&arrays, &wavenet_weights(&arrays, 5))).unwrap()
}

#[test]
fn block_size_does_not_matter() {
    let input = pluck_signal(2000, 48_000.0);
    let mut whole = vec![0.0; input.len()];
    small_wavenet().process(&input, &mut whole);
    for block in [1, 37, 128] {
        let mut model = small_wavenet();
        let mut out = vec![0.0; input.len()];
        for (i, o) in input.chunks(block).zip(out.chunks_mut(block)) {
            model.process(i, o);
        }
        assert_eq!(out, whole, "block size {block}");

        let mut model = small_wavenet();
        let mut in_place = input.clone();
        in_place
            .chunks_mut(block)
            .for_each(|b| model.process_in_place(b));
        assert_eq!(in_place, whole, "in place, block size {block}");
    }
}

#[test]
fn reset_restores_the_loaded_state() {
    let input = pluck_signal(1000, 48_000.0);
    let mut fresh = vec![0.0; input.len()];
    small_wavenet().process(&input, &mut fresh);

    let mut model = small_wavenet();
    let mut out = vec![0.0; input.len()];
    model.process(&input, &mut out);
    model.reset();
    model.process(&input, &mut out);
    assert_eq!(out, fresh);

    let weights = Rng::new(3).vec(lstm_weight_count(4, 2), 0.5);
    let json = lstm_json(4, 2, &weights, json!({ "sample_rate": 2000.0 }));
    let mut fresh = vec![0.0; input.len()];
    Model::from_json(&json).unwrap().process(&input, &mut fresh);
    let mut model = Model::from_json(&json).unwrap();
    model.process(&input, &mut out);
    model.reset();
    model.process(&input, &mut out);
    assert_eq!(out, fresh);
}

#[test]
fn a_clone_plays_on_its_own() {
    let input = pluck_signal(1000, 48_000.0);
    let mut fresh = vec![0.0; input.len()];
    small_wavenet().process(&input, &mut fresh);

    let mut model = small_wavenet();
    let mut clone = model.clone();
    let mut out = vec![0.0; input.len()];
    model.process(&input, &mut out);
    clone.process(&input, &mut out);
    assert_eq!(out, fresh);
}

#[test]
fn metadata_is_read_without_the_model() {
    let read = |json: &str| Metadata::from_slice(json.as_bytes());
    let header = |version: &str, architecture: &str| {
        json!({
            "version": version,
            "architecture": architecture,
            "config": "not read",
            "weights": ["not read"],
            "metadata": { "gear_type": "pedal" }
        })
        .to_string()
    };
    let meta = read(&header("0.5.4", "WaveNet")).unwrap();
    assert_eq!(meta.gear_type.as_deref(), Some("pedal"));
    assert!(matches!(
        read(&header("9.0.0", "WaveNet")),
        Err(NamError::Version(_))
    ));
    assert!(matches!(
        read(&header("0.5.4", "ConvNet")),
        Err(NamError::Architecture(_))
    ));
    assert!(matches!(read("{}"), Err(NamError::Json(_))));
}

#[test]
fn bad_input_is_silenced() {
    let mut model = small_wavenet();
    let mut out = [0.0; 4];
    model.process(&[f32::NAN, f32::INFINITY, f32::NEG_INFINITY, 0.0], &mut out);
    assert!(out.iter().all(|v| v.is_finite()));
}

#[test]
fn metadata_and_sample_rate() {
    let arrays = [ArraySpec::new(2, 1, &[1])];
    let weights = wavenet_weights(&arrays, 1);
    let json = nam_json(
        "WaveNet",
        wavenet_config(&arrays),
        &weights,
        json!({
            "sample_rate": 44100.0,
            "metadata": {
                "name": "Test amp",
                "modeled_by": "someone",
                "gear_type": "amp",
                "tone_type": "crunch",
                "loudness": -15.5,
                "input_level_dbu": 12.0,
                "output_level_dbu": null,
                "date": { "year": 2026 }
            }
        }),
    );
    let model = Model::from_slice(json.as_bytes()).unwrap();
    assert_eq!(model.sample_rate(), Some(44_100.0));
    let meta = model.metadata();
    assert_eq!(meta.name.as_deref(), Some("Test amp"));
    assert_eq!(meta.modeled_by.as_deref(), Some("someone"));
    assert_eq!(meta.gear_type.as_deref(), Some("amp"));
    assert_eq!(meta.tone_type.as_deref(), Some("crunch"));
    assert_eq!(meta.gear_make, None);
    assert_eq!(meta.loudness_db, Some(-15.5));
    assert_eq!(meta.input_level_dbu, Some(12.0));
    assert_eq!(meta.output_level_dbu, None);

    let bare = Model::from_json(&wavenet_json(&arrays, &weights)).unwrap();
    assert_eq!(bare.sample_rate(), None);
    assert_eq!(bare.metadata(), &klirr_nam::Metadata::default());
}

#[test]
fn errors() {
    let arrays = [ArraySpec::new(2, 1, &[1, 2])];
    let weights = wavenet_weights(&arrays, 1);

    assert!(matches!(
        Model::from_json("not json"),
        Err(NamError::Json(_))
    ));
    assert!(matches!(
        Model::from_json(&wavenet_json(&arrays, &weights[1..])),
        Err(NamError::WeightCount { expected, found }) if expected == weights.len() && found + 1 == expected
    ));
    assert!(matches!(
        Model::from_json(&nam_json("ConvNet", json!({}), &weights, json!({}))),
        Err(NamError::Architecture(a)) if a == "ConvNet"
    ));
    assert!(matches!(
        Model::from_json(&nam_json(
            "WaveNet",
            wavenet_config(&arrays),
            &weights,
            json!({ "version": "0.4.0" })
        )),
        Err(NamError::Version(_))
    ));

    let mut bad_act = arrays[0].clone();
    bad_act.activation = json!("Softplus");
    assert!(matches!(
        Model::from_json(&wavenet_json(&[bad_act], &weights)),
        Err(NamError::Config(_))
    ));

    // Head sizes must chain into the next array's channels and end at 1.
    let mismatched = [ArraySpec::new(2, 3, &[1]), ArraySpec::new(2, 1, &[1])];
    let w = wavenet_weights(&mismatched, 1);
    assert!(matches!(
        Model::from_json(&wavenet_json(&mismatched, &w)),
        Err(NamError::Config(_))
    ));
    let wide_head = [ArraySpec::new(2, 2, &[1])];
    let w = wavenet_weights(&wide_head, 1);
    assert!(matches!(
        Model::from_json(&wavenet_json(&wide_head, &w)),
        Err(NamError::Config(_))
    ));

    let lstm = lstm_json(3, 1, &[0.0; 7], json!({}));
    assert!(matches!(
        Model::from_json(&lstm),
        Err(NamError::WeightCount { .. })
    ));
}
