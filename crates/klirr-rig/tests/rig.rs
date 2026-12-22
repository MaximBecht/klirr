//! The rig against the fixed engine, and the rig graph's real-time behaviour.

use klirr_dsp::{CustomIr, Engine, Param};
use klirr_rig::{Description, Rig, catalogue_json, default_description};

const SR: f32 = 48_000.0;

fn secs(s: f32) -> usize {
    (s * SR) as usize
}

fn noise(len: usize, seed: u32) -> Vec<f32> {
    let mut s = seed;
    (0..len)
        .map(|_| {
            s = s.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (s >> 8) as f32 / (1u32 << 24) as f32 * 2.0 - 1.0
        })
        .collect()
}

/// Plucked notes with decaying harmonics, plus a little hiss.
fn plucks(len: usize) -> Vec<f32> {
    let notes = [82.4_f32, 110.0, 146.8, 196.0, 246.9, 329.6];
    let note_len = secs(0.35);
    let hiss = noise(len, 7);
    (0..len)
        .map(|n| {
            let note = notes[(n / note_len) % notes.len()];
            let t = (n % note_len) as f32 / SR;
            let env = (-t * 6.0).exp();
            let tone: f32 = (1..=8)
                .map(|h| (std::f32::consts::TAU * note * h as f32 * t).sin() / h as f32)
                .sum();
            0.25 * env * tone + 0.001 * hiss[n]
        })
        .collect()
}

fn sine(freq: f32, amplitude: f32, len: usize) -> Vec<f32> {
    (0..len)
        .map(|n| amplitude * (std::f32::consts::TAU * freq * n as f32 / SR).sin())
        .collect()
}

fn render_rig(rig: &mut Rig, input: &[f32], block: usize) -> Vec<f32> {
    let mut out = vec![0.0; input.len()];
    for (i, o) in input.chunks(block).zip(out.chunks_mut(block)) {
        rig.process(i, o);
    }
    out
}

fn render_engine(engine: &mut Engine, input: &[f32]) -> Vec<f32> {
    let mut out = vec![0.0; input.len()];
    engine.process(input, &mut out);
    out
}

fn max_diff(a: &[f32], b: &[f32]) -> f32 {
    a.iter()
        .zip(b)
        .map(|(x, y)| (x - y).abs())
        .fold(0.0, f32::max)
}

fn rms(x: &[f32]) -> f32 {
    (x.iter().map(|v| v * v).sum::<f32>() / x.len() as f32).sqrt()
}

/// Largest second difference: tiny for smooth signals, large at clicks.
fn max_second_diff(x: &[f32]) -> f32 {
    x.windows(3)
        .map(|w| (w[2] - 2.0 * w[1] + w[0]).abs())
        .fold(0.0, f32::max)
}

const SETTINGS: [&[(Param, f32)]; 4] = [
    &[],
    &[
        (Param::GateThresholdDb, -60.0),
        (Param::Channel, 1.0),
        (Param::Gain, 0.7),
        (Param::BassDb, 6.0),
        (Param::MidDb, -4.0),
        (Param::TrebleDb, 3.0),
        (Param::Cabinet, 2.0),
        (Param::DelayTimeMs, 120.0),
        (Param::DelayFeedback, 0.5),
        (Param::DelayMix, 0.4),
        (Param::ReverbMix, 0.3),
    ],
    &[
        (Param::Channel, 2.0),
        (Param::Gain, 1.0),
        (Param::MasterDb, 12.0),
        (Param::InputGainDb, 12.0),
        (Param::Cabinet, 0.0),
    ],
    &[
        (Param::Channel, 0.0),
        (Param::Gain, 0.2),
        (Param::MasterDb, -20.0),
        (Param::ReverbSize, 0.9),
        (Param::ReverbDamping, 0.1),
        (Param::ReverbMix, 0.8),
        (Param::Bypass, 1.0),
    ],
];

/// The default rig sounds like the fixed chain of `klirr_dsp::Engine`, with the settings
/// applied settled and while they glide (the amp channel switch warms up and crossfades).
///
/// The amp node owns the master volume, so it now comes before the cabinet instead of after
/// it: settled, that is the same up to float rounding; while the master glides, its ramp
/// runs one cabinet latency (32 samples) earlier. So the master is settled first here.
#[test]
fn default_rig_sounds_like_the_engine() {
    let input = plucks(secs(2.0));
    for (n, settings) in SETTINGS.iter().enumerate() {
        for settle in [true, false] {
            let mut engine = Engine::new(SR);
            let mut rig = Rig::new(SR);
            let (master, others): (Vec<_>, Vec<_>) =
                settings.iter().partition(|(p, _)| *p == Param::MasterDb);
            for &(p, v) in master.iter().chain(&others) {
                engine.set_param(p, v);
                rig.set_param(p, v);
                assert_eq!(rig.param(p), engine.param(p));
                if p == Param::MasterDb {
                    engine.reset();
                    rig.reset();
                }
            }
            if settle {
                engine.reset();
                rig.reset();
            }
            let expected = render_engine(&mut engine, &input);
            let got = render_rig(&mut rig, &input, 128);
            // Only the order of the master volume and the cabinet differs (the amp node owns
            // its master), which is the same up to float rounding.
            let diff = max_diff(&got, &expected);
            assert!(
                diff < 1e-5,
                "settings {n} (settled: {settle}): differs by {diff}"
            );
            assert!(rms(&expected) > 1e-3);
            assert_eq!(rig.latency_samples(), engine.latency_samples());
            let (m1, m2) = (rig.take_meters(), engine.take_meters());
            assert_eq!(m1.input_peak, m2.input_peak);
            assert!((m1.output_peak - m2.output_peak).abs() < 1e-5);
            assert_eq!(m1.gate_open, m2.gate_open);
            assert!((m1.limiter_reduction_db - m2.limiter_reduction_db).abs() < 1e-3);
        }
    }
}

#[test]
fn tuner_and_custom_ir_work_like_the_engine() {
    let mut engine = Engine::new(SR);
    let (mut rig, mut control) = Rig::with_control(SR);
    let ir: Vec<f32> = (0..2000).map(|n| (-(n as f32) / 200.0).exp()).collect();
    engine.set_param(Param::Cabinet, 3.0);
    rig.set_param(Param::Cabinet, 3.0);
    engine.set_tuner(true, false);
    rig.set_tuner(true, false);
    engine.load_custom_ir(&ir, 44_100.0).unwrap();
    rig.load_custom_ir(&mut control, "", &ir, 44_100.0).unwrap();
    let input = sine(196.0, 0.3, secs(0.5));
    let expected = render_engine(&mut engine, &input);
    let got = render_rig(&mut rig, &input, 128);
    assert!(max_diff(&got, &expected) < 1e-5);
    let (m1, m2) = (rig.take_meters(), engine.take_meters());
    assert_eq!(m1.pitch, m2.pitch);
    assert!(m1.pitch.is_some());

    // A prepared IR swaps in like the engine's.
    let ir: Vec<f32> = (0..2000).map(|n| (-(n as f32) / 300.0).exp()).collect();
    let mut a = CustomIr::new(&ir, 44_100.0, SR).unwrap();
    let mut b = CustomIr::new(&ir, 44_100.0, SR).unwrap();
    assert!(engine.swap_custom_ir(&mut a));
    let cab = control.handle("cab").unwrap();
    assert!(rig.swap_custom_ir(cab, &mut b));
    let mut wrong = CustomIr::new(&ir, 44_100.0, 44_100.0).unwrap();
    assert!(!rig.swap_custom_ir(cab, &mut wrong));
    assert!(!rig.swap_custom_ir(control.handle("amp").unwrap(), &mut b));
    engine.set_tuner(false, false);
    rig.set_tuner(false, false);
    engine.reset();
    rig.reset();
    let input = plucks(secs(0.5));
    assert!(
        max_diff(
            &render_rig(&mut rig, &input, 64),
            &render_engine(&mut engine, &input)
        ) < 1e-5
    );
}

/// `input → cab → output`, the cabinet under the id `cab_id` and on the custom IR.
fn cab_rig(cab_id: &str) -> Description {
    Description::from_json(&format!(
        r#"{{
        "nodes": [
            {{ "id": "i", "type": "input" }},
            {{ "id": "{cab_id}", "type": "cab", "params": {{ "cabinet": 3 }} }},
            {{ "id": "o", "type": "output" }}
        ],
        "cables": [
            {{ "from": {{ "node": "i", "port": "out" }}, "to": {{ "node": "{cab_id}", "port": "in" }} }},
            {{ "from": {{ "node": "{cab_id}", "port": "out" }}, "to": {{ "node": "o", "port": "in" }} }}
        ]
    }}"#
    ))
    .unwrap()
}

#[test]
fn every_cabinet_has_the_custom_ir_whenever_it_is_built() {
    let ir = |decay: f32| -> Vec<f32> { (0..2000).map(|n| (-(n as f32) / decay).exp()).collect() };
    let input = plucks(secs(0.3));
    let expected = {
        let (mut rig, mut control) = Rig::with_control(SR);
        rig.install(control.compile(&cab_rig("a")).unwrap());
        rig.load_custom_ir(&mut control, "", &ir(300.0), SR)
            .unwrap();
        rig.reset();
        render_rig(&mut rig, &input, 128)
    };
    assert!(rms(&expected) > 0.01);

    // Loaded first, the cabinet patched in later.
    let (mut rig, mut control) = Rig::with_control(SR);
    rig.load_custom_ir(&mut control, "", &ir(300.0), SR)
        .unwrap();
    rig.install(control.compile(&cab_rig("b")).unwrap());
    rig.reset();
    assert!(max_diff(&render_rig(&mut rig, &input, 128), &expected) < 1e-6);

    // Loaded while the patch that adds the cabinet still waits for the dip.
    let (mut rig, mut control) = Rig::with_control(SR);
    rig.load_custom_ir(&mut control, "", &ir(50.0), SR).unwrap();
    rig.submit(control.compile(&cab_rig("c")).unwrap());
    rig.load_custom_ir(&mut control, "", &ir(300.0), SR)
        .unwrap();
    rig.reset();
    assert!(max_diff(&render_rig(&mut rig, &input, 128), &expected) < 1e-6);

    // A bad IR leaves the good one in place.
    assert!(rig.load_custom_ir(&mut control, "", &[], SR).is_err());
    rig.install(control.compile(&cab_rig("d")).unwrap());
    rig.reset();
    assert!(max_diff(&render_rig(&mut rig, &input, 128), &expected) < 1e-6);
}

/// A rig with parallel paths, stereo nodes and every node type.
fn big_rig() -> Description {
    Description::from_json(
        r#"{
        "nodes": [
            { "id": "in", "type": "input", "params": { "trim_db": 3 } },
            { "id": "gate", "type": "gate", "params": { "threshold_db": -70 } },
            { "id": "comp", "type": "compressor", "params": { "sustain": 0.8 } },
            { "id": "split", "type": "split" },
            { "id": "od", "type": "overdrive", "params": { "drive": 0.7, "level_db": 3 } },
            { "id": "fuzz", "type": "fuzz", "params": { "fuzz": 0.4, "tone": 0.6 } },
            { "id": "amp", "type": "amp", "params": { "channel": 1, "gain": 0.7 } },
            { "id": "cab", "type": "cab", "params": { "cabinet": 2 } },
            { "id": "eq", "type": "eq", "config": { "stereo": true }, "params": { "mid_db": 4 } },
            { "id": "cho", "type": "chorus", "config": { "stereo": true } },
            { "id": "pha", "type": "phaser", "config": { "stereo": true },
              "params": { "feedback": 0.8 } },
            { "id": "trem", "type": "tremolo", "config": { "stereo": true },
              "params": { "wave": 1, "auto_pan": 1 } },
            { "id": "dly", "type": "delay", "config": { "stereo": true },
              "params": { "time_ms": 140, "feedback": 0.5, "mix": 0.4, "ping_pong": 1 } },
            { "id": "mix", "type": "mix", "config": { "inputs": 3, "stereo": true },
              "params": { "in2_db": -6, "pan": -0.6, "pan3": 0.4 } },
            { "id": "verb", "type": "reverb", "config": { "stereo": true } },
            { "id": "out", "type": "output", "params": { "level_db": -3 } }
        ],
        "cables": [
            { "from": { "node": "in", "port": "out" }, "to": { "node": "gate", "port": "in" } },
            { "from": { "node": "gate", "port": "out" }, "to": { "node": "comp", "port": "in" } },
            { "from": { "node": "comp", "port": "out" }, "to": { "node": "split", "port": "in" } },
            { "from": { "node": "split", "port": "out_a" }, "to": { "node": "od", "port": "in" } },
            { "from": { "node": "od", "port": "out" }, "to": { "node": "fuzz", "port": "in" } },
            { "from": { "node": "fuzz", "port": "out" }, "to": { "node": "amp", "port": "in" } },
            { "from": { "node": "amp", "port": "out" }, "to": { "node": "cab", "port": "in" } },
            { "from": { "node": "cab", "port": "out" }, "to": { "node": "mix", "port": "in" } },
            { "from": { "node": "split", "port": "out_b" }, "to": { "node": "eq", "port": "in" } },
            { "from": { "node": "eq", "port": "out" }, "to": { "node": "cho", "port": "in" } },
            { "from": { "node": "cho", "port": "out" }, "to": { "node": "pha", "port": "in" } },
            { "from": { "node": "pha", "port": "out" }, "to": { "node": "trem", "port": "in" } },
            { "from": { "node": "trem", "port": "out" }, "to": { "node": "dly", "port": "in" } },
            { "from": { "node": "dly", "port": "out" }, "to": { "node": "mix", "port": "in2" } },
            { "from": { "node": "mix", "port": "out" }, "to": { "node": "verb", "port": "in" } },
            { "from": { "node": "verb", "port": "out" }, "to": { "node": "out", "port": "in" } }
        ]
    }"#,
    )
    .unwrap()
}

#[test]
fn output_is_independent_of_block_size() {
    let input = plucks(secs(1.5));
    let render = |block: usize| {
        let (mut rig, mut control) = Rig::with_channels(SR, 1, 2);
        rig.install(control.compile(&big_rig()).unwrap());
        let mut left = vec![0.0; input.len()];
        let mut right = vec![0.0; input.len()];
        let mut done = 0;
        let switch_at = secs(0.5);
        let repatch_at = secs(1.0);
        while done < input.len() {
            let mut n = block.min(input.len() - done);
            for at in [switch_at, repatch_at] {
                if done < at && done + n > at {
                    n = at - done;
                }
            }
            if done == switch_at {
                let (h, i) = control.set_param("amp", "channel", 2.0).unwrap();
                rig.set_node_param(h, i, 2.0);
                rig.set_node_bypass(control.set_bypass("dly", true).unwrap(), true);
            }
            if done == repatch_at {
                let mut d = big_rig();
                d.nodes[1].bypass = true;
                rig.submit(control.compile(&d).unwrap());
            }
            let (l, r) = (&mut left[done..done + n], &mut right[done..done + n]);
            rig.process_channels(&[&input[done..done + n]], &mut [l, r]);
            done += n;
        }
        (left, right)
    };
    let reference = render(input.len());
    assert!(rms(&reference.0) > 1e-3 && rms(&reference.1) > 1e-3);
    for block in [1, 37, 128, 1024] {
        assert!(
            render(block) == reference,
            "block size {block} changed the output"
        );
    }
}

#[test]
fn a_delay_tail_survives_a_cable_edit() {
    let json = |with_eq: bool| {
        let eq = if with_eq {
            r#"{ "id": "eq", "type": "eq" },"#
        } else {
            ""
        };
        let after_delay = if with_eq { "eq" } else { "out" };
        let eq_cable = if with_eq {
            r#",{ "from": { "node": "eq", "port": "out" }, "to": { "node": "out", "port": "in" } }"#
        } else {
            ""
        };
        format!(
            r#"{{ "nodes": [
                {{ "id": "in", "type": "input" }},
                {{ "id": "dly", "type": "delay", "params": {{ "time_ms": 100, "feedback": 0.7, "mix": 1 }} }},
                {eq}
                {{ "id": "out", "type": "output" }} ],
              "cables": [
                {{ "from": {{ "node": "in", "port": "out" }}, "to": {{ "node": "dly", "port": "in" }} }},
                {{ "from": {{ "node": "dly", "port": "out" }}, "to": {{ "node": "{after_delay}", "port": "in" }} }}
                {eq_cable} ] }}"#
        )
    };
    let (mut rig, mut control) = Rig::with_control(SR);
    rig.install(control.compile_json(&json(false)).unwrap());
    let mut input = vec![0.0; secs(0.3)];
    input[secs(0.01)] = 0.5; // once the delay is past fading in
    render_rig(&mut rig, &input, 128);
    rig.submit(control.compile_json(&json(true)).unwrap());
    let tail = render_rig(&mut rig, &vec![0.0; secs(0.5)], 128);
    let echoes = tail[secs(0.02)..]
        .iter()
        .fold(0.0_f32, |m, v| m.max(v.abs()));
    assert!(
        echoes > 0.02,
        "the echoes go on after the re-patch: {echoes}"
    );
    assert!(max_second_diff(&tail) < 0.3, "no click at the swap");
    assert!(rig.take_retired().is_some());
}

/// A delay or reverb starts empty when it is engaged or added, wherever the wave is then. What it
/// first gives back must not start with a jump.
#[test]
fn echoes_start_click_free() {
    let chain = |node: Option<&str>| {
        let (extra, hops) = match node {
            Some(node) => (format!("{node},"), &["i", "x", "o"][..]),
            None => (String::new(), &["i", "o"][..]),
        };
        let cables: Vec<String> = hops
            .windows(2)
            .map(|w| {
                format!(
                    r#"{{ "from": {{ "node": "{}", "port": "out" }}, "to": {{ "node": "{}", "port": "in" }} }}"#,
                    w[0], w[1]
                )
            })
            .collect();
        format!(
            r#"{{ "nodes": [{{ "id": "i", "type": "input" }}, {extra} {{ "id": "o", "type": "output" }}],
                 "cables": [{}] }}"#,
            cables.join(",")
        )
    };
    let input = sine(220.0, 0.2, secs(0.8));
    for (node_type, params) in [
        ("delay", r#""time_ms": 100, "feedback": 0.5"#),
        (
            "delay",
            r#""time_ms": 100, "feedback": 0.5, "ping_pong": 1"#,
        ),
        ("reverb", r#""size": 0.5"#),
    ] {
        for (stereo, mix) in [(false, 0.5), (false, 1.0), (true, 0.5), (true, 1.0)] {
            if !stereo && params.contains("ping_pong") {
                continue;
            }
            let node = format!(
                r#"{{ "id": "x", "type": "{node_type}", "config": {{ "stereo": {stereo} }},
                     "params": {{ {params}, "mix": {mix} }} }}"#
            );
            // Eight places in the wave, which is 218 samples long.
            for (on, added) in (0..8).flat_map(|k| [false, true].map(|a| (secs(0.2) + k * 27, a))) {
                let (mut rig, mut control) = Rig::with_channels(SR, 1, 2);
                let start = chain((!added).then_some(&node));
                rig.install(control.compile_json(&start).unwrap());
                if !added {
                    let h = control.set_bypass("x", true).unwrap();
                    rig.set_node_bypass(h, true);
                }
                rig.reset();
                let (mut l, mut r) = (vec![0.0; input.len()], vec![0.0; input.len()]);
                let mut play = |rig: &mut Rig, part: std::ops::Range<usize>| {
                    rig.process_channels(
                        &[&input[part.clone()]],
                        &mut [&mut l[part.clone()], &mut r[part]],
                    );
                };
                play(&mut rig, 0..on);
                if added {
                    rig.submit(control.compile_json(&chain(Some(&node))).unwrap());
                } else {
                    let h = control.set_bypass("x", false).unwrap();
                    rig.set_node_bypass(h, false);
                }
                play(&mut rig, on..input.len());
                for (side, y) in [("left", &l), ("right", &r)] {
                    // From when the switch or the re-patch has faded in. The sine itself is at
                    // 0.0002.
                    let worst = max_second_diff(&y[on + secs(0.015)..]);
                    assert!(
                        worst < 0.001,
                        "{worst} on the {side}: {node}, at {on}, added: {added}"
                    );
                }
            }
        }
    }
}

#[test]
fn bypass_is_click_free() {
    let (mut rig, mut control) = Rig::with_control(SR);
    let mut d = default_description();
    d.node_mut("amp").unwrap().params.insert("gain".into(), 1.0);
    d.node_mut("amp")
        .unwrap()
        .params
        .insert("channel".into(), 2.0);
    rig.install(control.compile(&d).unwrap());
    let input = sine(220.0, 0.3, secs(1.0));
    let mut out = Vec::new();
    for (k, chunk) in input.chunks(secs(0.25)).enumerate() {
        let on = k % 2 == 0;
        for id in ["amp", "cab"] {
            let h = control.set_bypass(id, on).unwrap();
            assert!(rig.set_node_bypass(h, on));
        }
        out.extend(render_rig(&mut rig, chunk, 128));
    }
    // The steady parts set the bar: a click would stick out far above it.
    let steady = [secs(0.1)..secs(0.24), secs(0.35)..secs(0.49)]
        .into_iter()
        .map(|r| max_second_diff(&out[r]))
        .fold(0.0, f32::max);
    let worst = max_second_diff(&out[secs(0.05)..]);
    assert!(worst < steady * 2.0, "switching: {worst}, steady: {steady}");
}

/// Bypassed, a chorus or phaser forgets what it heard: its copy starts anew, wherever the wave is
/// then.
#[test]
fn engaging_a_chorus_or_phaser_is_click_free() {
    let pedal = |kind: &str, stereo: bool, mix: f32| {
        let (mut rig, mut control) = Rig::with_channels(SR, 1, 2);
        let json = format!(
            r#"{{
                "nodes": [
                    {{ "id": "i", "type": "input" }},
                    {{ "id": "c", "type": "{kind}", "config": {{ "stereo": {stereo} }},
                       "params": {{ "depth": 1, "mix": {mix} }} }},
                    {{ "id": "o", "type": "output" }}
                ],
                "cables": [
                    {{ "from": {{ "node": "i", "port": "out" }}, "to": {{ "node": "c", "port": "in" }} }},
                    {{ "from": {{ "node": "c", "port": "out" }}, "to": {{ "node": "o", "port": "in" }} }}
                ]
            }}"#
        );
        rig.install(control.compile_json(&json).unwrap());
        rig.reset();
        (rig, control)
    };
    let input = sine(220.0, 0.2, secs(0.4));
    let (off, on) = (secs(0.2), secs(0.3));
    let cases = ["chorus", "phaser"].into_iter().flat_map(|kind| {
        [(false, 0.5), (false, 1.0), (true, 0.5), (true, 1.0)].map(|(s, mix)| (kind, s, mix))
    });
    for (kind, stereo, mix) in cases {
        // Eight places in the wave, which is 218 samples long.
        for on in (0..8).map(|k| on + k * 27) {
            let (mut rig, mut control) = pedal(kind, stereo, mix);
            let (mut l, mut r) = (vec![0.0; input.len()], vec![0.0; input.len()]);
            for (part, bypass) in [(0..off, false), (off..on, true), (on..input.len(), false)] {
                let h = control.set_bypass("c", bypass).unwrap();
                assert!(rig.set_node_bypass(h, bypass));
                rig.process_channels(
                    &[&input[part.clone()]],
                    &mut [&mut l[part.clone()], &mut r[part]],
                );
            }
            for (side, y) in [("left", &l), ("right", &r)] {
                // Switching it off sets the bar: that only fades.
                let fade = max_second_diff(&y[secs(0.1)..on]);
                let worst = max_second_diff(&y[on - 2..]);
                assert!(
                    worst < fade * 2.0,
                    "{kind}, {side}, stereo {stereo}, mix {mix}, at {on}: on {worst}, off {fade}"
                );
            }
        }
    }
}

#[test]
fn never_produces_nan_or_inf() {
    let (mut rig, mut control) = Rig::with_channels(SR, 1, 2);
    rig.install(control.compile(&big_rig()).unwrap());
    for (id, name) in [
        ("in", "trim_db"),
        ("amp", "gain"),
        ("amp", "master_db"),
        ("dly", "feedback"),
        ("mix", "in_db"),
        ("out", "level_db"),
    ] {
        let (h, i) = control.set_param(id, name, 1e9).unwrap();
        rig.set_node_param(h, i, 1e9);
        rig.set_node_param(h, i, f32::NAN);
        rig.set_node_param(h, i, f32::INFINITY);
    }
    let mut input = noise(secs(1.0), 3);
    input[100] = f32::NAN;
    input[200] = f32::INFINITY;
    input[300] = 1e30;
    let mut l = vec![0.0; input.len()];
    let mut r = vec![0.0; input.len()];
    rig.process_channels(&[&input], &mut [&mut l, &mut r]);
    assert!(l.iter().chain(&r).all(|v| v.is_finite() && v.abs() <= 1.0));
    assert!(rms(&l[secs(0.5)..]) > 1e-3, "keeps playing");
}

#[test]
fn unknown_types_and_bad_configs_are_refused() {
    let (_, mut control) = Rig::with_control(SR);
    let mut d = default_description();
    d.node_mut("amp").unwrap().node_type = "nope".into();
    assert!(control.compile(&d).is_err());
    let mut d = default_description();
    d.node_mut("amp")
        .unwrap()
        .config
        .insert("stereo".into(), klirr_graph::ConfigValue::Bool(true));
    assert!(control.compile(&d).is_err());
    let mut d = default_description();
    let amp = d.node_mut("amp").unwrap();
    amp.params.insert("volume".into(), 1.0);
    assert!(control.compile(&d).is_err());
    // The control side still describes the default rig.
    assert_eq!(control.description(), &default_description());
}

#[test]
fn catalogue_matches_the_global_params() {
    let v: serde_json::Value = serde_json::from_str(&catalogue_json()).unwrap();
    for param in Param::ALL {
        let Some((_, kind, name)) = klirr_rig::global_param(param) else {
            continue;
        };
        let t = v["types"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["type"] == kind.key())
            .unwrap();
        let p = t["params"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["name"] == name)
            .unwrap();
        let info = param.info();
        assert_eq!(p["min"].as_f64().unwrap() as f32, info.min, "{name}");
        assert_eq!(p["max"].as_f64().unwrap() as f32, info.max, "{name}");
        assert_eq!(p["stepped"], info.stepped);
    }
}

#[test]
fn a_cabinet_plays_the_ir_that_its_setting_names() {
    // Two taps apart by a length of their own: which one plays is seen in the output.
    let ir = |gap: usize| -> Vec<f32> {
        let mut ir = vec![0.0; 400];
        (ir[0], ir[gap]) = (1.0, 0.5);
        ir
    };
    let named = |key: &str| {
        let mut rig = cab_rig("a");
        let node = rig.node_mut("a").unwrap();
        let key = klirr_graph::ConfigValue::Text(key.to_owned());
        node.config.insert("ir".to_owned(), key);
        rig
    };
    let mut click = vec![0.0; 1000];
    click[0] = 1.0;
    let heard = |key: &str| {
        let (mut rig, mut control) = Rig::with_control(SR);
        rig.load_custom_ir(&mut control, "near", &ir(50), SR)
            .unwrap();
        rig.install(control.compile(&named(key)).unwrap());
        // After the cabinet was built, and only for the one that names it.
        rig.load_custom_ir(&mut control, "far", &ir(200), SR)
            .unwrap();
        rig.reset();
        let out = render_rig(&mut rig, &click, 128);
        let start = out.iter().position(|x| x.abs() > 1e-3).unwrap();
        [50, 200].map(|gap| out[start + gap].abs() > 1e-3)
    };
    assert_eq!(heard("near"), [true, false]);
    assert_eq!(heard("far"), [false, true]);
    assert_eq!(heard("neither"), [false, false]);
}

#[test]
fn the_metronome_is_heard_past_the_bypass_and_the_tuners_mute() {
    let rhythm = klirr_dsp::Rhythm {
        level: 1.0,
        ..klirr_dsp::Rhythm::default()
    };
    let play = |bypass: f32, mute: bool, on: bool| {
        let mut rig = Rig::new(SR);
        rig.set_param(Param::Bypass, bypass);
        rig.set_tuner(mute, mute);
        rig.reset();
        rig.set_metronome(on, rhythm);
        let mut out = vec![0.0; 4800];
        rig.process(&vec![0.0; 4800], &mut out);
        out
    };
    let peak = |out: &[f32]| out.iter().fold(0.0_f32, |p, y| p.max(y.abs()));
    assert!(peak(&play(0.0, false, false)) < 1e-3);
    let clicks = play(0.0, true, true);
    assert!(peak(&clicks) > 0.3);
    // The same one, whatever the rest does.
    assert_eq!(play(1.0, false, true), play(1.0, true, true));
}
