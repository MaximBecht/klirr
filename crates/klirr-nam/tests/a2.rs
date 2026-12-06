//! Format 0.6/0.7 models: A2, the newer WaveNet options and `SlimmableContainer` files.

mod common;

use common::*;
use klirr_nam::{Architecture, Model, NamError, prepare};
use serde_json::{Value, json};

fn run(model: &mut Model, input: &[f32]) -> Vec<f32> {
    let mut out = vec![0.0; input.len()];
    model.process(input, &mut out);
    out
}

/// Loads `arrays` with random weights (times `scale`) and compares the model with the
/// reference implementation over `samples` samples after the prewarm.
fn check(arrays: &[ArraySpec], seed: u64, scale: f32, samples: usize, what: &str) {
    let weights: Vec<f32> = wavenet_weights(arrays, seed)
        .iter()
        .map(|w| w * scale)
        .collect();
    let mut model = Model::from_json(&wavenet_json(arrays, &weights)).unwrap();
    assert_eq!(model.architecture(), Architecture::WaveNet);
    let input = pluck_signal(samples, 48_000.0);
    let out = run(&mut model, &input);

    let prewarm = model.prewarm_samples();
    let mut padded = vec![0.0; prewarm];
    padded.extend_from_slice(&input);
    let reference = &reference_wavenet(arrays, &weights, &padded)[prewarm..];
    let peak = reference.iter().fold(0.0_f32, |m, v| m.max(v.abs()));
    assert!(peak > 1e-3, "{what}: reference output is silent");
    let worst = out
        .iter()
        .zip(reference)
        .map(|(a, b)| (a - b).abs())
        .fold(0.0_f32, f32::max);
    assert!(
        worst <= 1e-4 * peak.max(1.0),
        "{what}: worst difference {worst} (peak {peak})"
    );
}

#[test]
fn a2_full_and_lite_match_reference() {
    for (channels, name) in [(8, "A2 Full"), (3, "A2 Lite")] {
        let arrays = a2(channels);
        let weights = wavenet_weights(&arrays, 1);
        let model = Model::from_json(&wavenet_json(&arrays, &weights)).unwrap();
        // 1 + Σ dilation · (kernel − 1) + the head's 15 taps, as the NAM core counts.
        assert_eq!(model.prewarm_samples(), 1 + 3 * 409 * 5 + 14 + 13 * 14 + 15);
        check(&arrays, channels as u64, 0.5, 1500, name);
    }
}

/// One model that uses every newer option this crate supports.
fn all_options() -> Vec<ArraySpec> {
    let mut a = ArraySpec::new(4, 3, &[1, 2, 4]);
    a.modern = true;
    a.bottleneck = Some(3);
    a.head1x1 = Some(2);
    a.head_kernel_size = 3;
    a.head_dilation = 2;
    a.head_bias = true;
    a.kernel_sizes = Some(vec![2, 3, 4]);
    a.activation = json!([
        { "type": "PReLU", "negative_slopes": [0.1, 0.2, 0.3] },
        "Softsign",
        // A narrow range, so that both slopes are used.
        { "type": "LeakyHardtanh", "min_val": -0.1, "max_val": 0.2, "min_slope": 0.05, "max_slope": 0.3 },
    ]);
    a.gating_mode = Some(json!(["gated", "blended", "none"]));
    a.secondary_activation = Some(json!([{ "type": "SiLU" }, null, null]));

    let mut b = ArraySpec::new(3, 1, &[1, 3]);
    b.modern = true;
    b.layer1x1 = false;
    b.head_kernel_size = 2;
    b.head_bias = true;
    b.activation = json!({ "type": "LeakyReLU", "negative_slope": 0.2 });
    b.gating_mode = Some(json!("gated"));
    b.secondary_activation = Some(json!("Hardswish"));
    vec![a, b]
}

#[test]
fn newer_options_match_reference() {
    check(&all_options(), 3, 1.0, 2000, "all options");
}

#[test]
fn legacy_and_new_keys_agree() {
    // The same A1-style network written with the old and the new keys.
    let mut old = ArraySpec::new(3, 1, &[1, 2, 4]);
    old.head_bias = true;
    let mut new = old.clone();
    new.modern = true;
    new.activation = json!({ "type": "Tanh" });
    let weights = wavenet_weights(&[old.clone()], 9);
    let input = pluck_signal(1000, 48_000.0);
    let a = run(
        &mut Model::from_json(&wavenet_json(&[old], &weights)).unwrap(),
        &input,
    );
    let b = run(
        &mut Model::from_json(&wavenet_json(&[new], &weights)).unwrap(),
        &input,
    );
    assert_eq!(a, b);
}

/// A container of A2 Lite (below 0.5) and Full, like the trainer writes it.
fn container() -> (String, Value, Value) {
    let lite = a2(3);
    let full = a2(8);
    let sub = |arrays: &[ArraySpec], seed| {
        let weights: Vec<f32> = wavenet_weights(arrays, seed)
            .iter()
            .map(|w| w * 0.5)
            .collect();
        nam_value(
            "WaveNet",
            wavenet_config(arrays),
            &weights,
            json!({ "version": "0.7.0", "sample_rate": 48000 }),
        )
    };
    let (lite, full) = (sub(&lite, 1), sub(&full, 2));
    let file = nam_json(
        "SlimmableContainer",
        json!({ "submodels": [
            { "max_value": 0.5, "model": lite },
            { "max_value": 1.0, "model": full },
        ] }),
        &[],
        json!({ "version": "0.7.0", "sample_rate": 48000.0, "metadata": { "loudness": -26.4 } }),
    );
    (file, lite, full)
}

#[test]
fn container_switches_sizes() {
    let (file, lite, full) = container();
    let mut model = Model::from_json(&file).unwrap();
    assert_eq!(model.size_count(), 2);
    assert_eq!(model.size_breakpoints().collect::<Vec<_>>(), [0.5]);
    assert_eq!(model.sample_rate(), Some(48_000.0));
    assert_eq!(model.metadata().loudness_db, Some(-26.4));

    let input = pluck_signal(2000, 48_000.0);
    let alone = |m: &Value| run(&mut Model::from_json(&m.to_string()).unwrap(), &input);

    // The largest size plays by default.
    assert_eq!(model.active_size(), 1);
    assert_eq!(run(&mut model, &input), alone(&full));

    // Switching resets and prewarms the new size, so it sounds as if loaded alone.
    for (size, active, expected) in [(0.2, 0, &lite), (0.5, 1, &full), (0.49, 0, &lite)] {
        model.set_size(size);
        assert_eq!(model.active_size(), active, "size {size}");
        assert_eq!(run(&mut model, &input), alone(expected), "size {size}");
    }
    // Out-of-range sizes pick the nearest end.
    model.set_size(-1.0);
    assert_eq!(model.active_size(), 0);
    model.set_size(7.0);
    assert_eq!(model.active_size(), 1);
}

#[test]
fn container_mixes_architectures() {
    let weights = Rng::new(4).vec(lstm_weight_count(3, 1), 0.5);
    let lstm: Value =
        serde_json::from_str(&lstm_json(3, 1, &weights, json!({ "sample_rate": 2000 }))).unwrap();
    let arrays = [ArraySpec::new(2, 1, &[1, 2])];
    let wavenet = nam_value(
        "WaveNet",
        wavenet_config(&arrays),
        &wavenet_weights(&arrays, 4),
        json!({ "sample_rate": 2000 }),
    );
    let file = nam_json(
        "SlimmableContainer",
        json!({ "submodels": [
            { "max_value": 0.33, "model": lstm },
            { "max_value": 1.0, "model": wavenet },
        ] }),
        &[],
        json!({ "version": "0.7.0" }),
    );
    let mut model = Model::from_json(&file).unwrap();
    assert_eq!(model.architecture(), Architecture::WaveNet);
    assert_eq!(model.sample_rate(), Some(2000.0));
    model.set_size(0.1);
    assert_eq!(model.architecture(), Architecture::Lstm);
    assert_eq!(model.prewarm_samples(), 1000);
}

#[test]
fn prepared_models_play_the_same() {
    let input = pluck_signal(1000, 48_000.0);
    let weights = Rng::new(3).vec(lstm_weight_count(4, 2), 0.5);
    let lstm = lstm_json(4, 2, &weights, json!({ "sample_rate": 2000.0 }));
    for file in [container().0, lstm] {
        let mut model = Model::from_json(&file).unwrap();
        let bytes = prepare(file.as_bytes()).unwrap();
        let mut prepared = Model::from_prepared(&bytes).unwrap();
        assert_eq!(prepared.metadata(), model.metadata());
        assert_eq!(prepared.sample_rate(), model.sample_rate());
        assert_eq!(prepared.prewarm_samples(), model.prewarm_samples());
        for size in [1.0, 0.0] {
            model.set_size(size);
            prepared.set_size(size);
            assert_eq!(run(&mut prepared, &input), run(&mut model, &input));
        }
        prepared.reset();
        model.reset();
        assert_eq!(run(&mut prepared, &input), run(&mut model, &input));

        for len in [0, 3, 4, 100, bytes.len() - 1] {
            assert!(Model::from_prepared(&bytes[..len]).is_err(), "{len} bytes");
        }
    }
    assert!(matches!(prepare(b"{}"), Err(NamError::Json(_))));
}

#[test]
fn container_errors() {
    let (_, lite, full) = container();
    let make = |submodels: Value, extra: Value| {
        let mut top = json!({ "version": "0.7.0" });
        top.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        Model::from_json(&nam_json(
            "SlimmableContainer",
            json!({ "submodels": submodels }),
            &[],
            top,
        ))
    };
    let config_err = |r: Result<Model, NamError>| matches!(r, Err(NamError::Config(_)));

    assert!(config_err(make(json!([]), json!({}))));
    // Not ascending, or not reaching 1.
    assert!(config_err(make(
        json!([{ "max_value": 1.0, "model": full }, { "max_value": 0.5, "model": lite }]),
        json!({})
    )));
    assert!(config_err(make(
        json!([{ "max_value": 0.5, "model": lite }, { "max_value": 0.9, "model": full }]),
        json!({})
    )));
    // A submodel at another sample rate than the container.
    assert!(config_err(make(
        json!([{ "max_value": 1.0, "model": full }]),
        json!({ "sample_rate": 44100 })
    )));
    // Containers do not nest.
    let inner: Value = serde_json::from_str(&nam_json(
        "SlimmableContainer",
        json!({ "submodels": [{ "max_value": 1.0, "model": full }] }),
        &[],
        json!({ "version": "0.7.0" }),
    ))
    .unwrap();
    assert!(matches!(
        make(json!([{ "max_value": 1.0, "model": inner }]), json!({})),
        Err(NamError::Architecture(_))
    ));
}

#[test]
fn unsupported_options_are_rejected() {
    let base = || {
        let mut a = ArraySpec::new(2, 1, &[1, 2]);
        a.modern = true;
        a
    };
    let weights = wavenet_weights(&[base()], 1);
    let with = |key: &str, value: Value| {
        let mut config = wavenet_config(&[base()]);
        config["layers"][0][key] = value;
        Model::from_json(&nam_json(
            "WaveNet",
            config,
            &weights,
            json!({ "version": "0.6.0" }),
        ))
    };
    let rejected = |r: Result<Model, NamError>| match r {
        Err(NamError::Config(msg)) => msg,
        other => panic!("expected a config error, got {other:?}"),
    };

    rejected(with("groups_input", json!(2)));
    rejected(with("groups_input_mixin", json!(2)));
    rejected(with(
        "conv_pre_film",
        json!({ "active": true, "shift": true, "groups": 1 }),
    ));
    rejected(with("layer1x1_post_film", json!(true)));
    rejected(with("layer1x1", json!({ "active": true, "groups": 2 })));
    rejected(with(
        "slimmable",
        json!({ "method": "slice_channels_uniform", "kwargs": {} }),
    ));
    rejected(with("kernel_sizes", json!([3, 3]))); // next to kernel_size
    rejected(with("gating_mode", json!("sometimes")));
    rejected(with("activation", json!(["Tanh"])));
    rejected(with(
        "activation",
        json!({ "type": "PReLU", "negative_slopes": [0.1, 0.2, 0.3] }),
    ));

    let mut config = wavenet_config(&[base()]);
    config["condition_dsp"] = json!({});
    rejected(Model::from_json(&nam_json(
        "WaveNet",
        config,
        &weights,
        json!({}),
    )));
}
