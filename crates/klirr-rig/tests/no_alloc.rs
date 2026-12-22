//! The audio thread never allocates or frees: processing, parameter and bypass changes and
//! re-patching, counted by a global allocator. Its own test binary with one test, so no other
//! test allocates meanwhile.

use std::alloc::System;

use klirr_dsp::Param;
use klirr_rig::{Recording, Rig, default_description, load_model};
use stats_alloc::{INSTRUMENTED_SYSTEM, Region, StatsAlloc};

#[global_allocator]
static GLOBAL: &StatsAlloc<System> = &INSTRUMENTED_SYSTEM;

/// Samples to process.
const LEN: usize = 20_000;

#[test]
fn the_audio_thread_never_allocates() {
    // Not the NAM model's rate, so it is resampled.
    let (mut rig, mut control) = Rig::with_channels(44_100.0, 1, 2);
    let model = load_model(include_bytes!("boost.nam")).unwrap();
    control.models().insert("boost", model);
    let mut stereo = default_description();
    for id in ["delay", "reverb"] {
        stereo
            .node_mut(id)
            .unwrap()
            .config
            .insert("stereo".into(), klirr_graph::ConfigValue::Bool(true));
    }
    stereo
        .node_mut("delay")
        .unwrap()
        .params
        .insert("mix".into(), 0.5);
    // The gate's place goes to a NAM model.
    stereo.node_mut("gate").unwrap().node_type = "nam:boost".into();
    stereo.node_mut("gate").unwrap().params.clear();
    // And the amp plays beside a lane without one, which has to wait for it.
    for (id, node_type) in [("split", "split"), ("mix", "mix")] {
        let mut node = stereo.node_mut("gate").unwrap().clone();
        node.id = id.into();
        node.node_type = node_type.into();
        stereo.nodes.push(node);
    }
    for c in &mut stereo.cables {
        if c.to.node == "amp" {
            c.to.node = "split".into();
        }
        if c.from.node == "amp" {
            c.from.node = "mix".into();
        }
    }
    for (from, to) in [
        (("split", "out_a"), ("amp", "in")),
        (("amp", "out"), ("mix", "in")),
        (("split", "out_b"), ("mix", "in2")),
    ] {
        let end = |(node, port): (&str, &str)| klirr_graph::Endpoint {
            node: node.into(),
            port: port.into(),
        };
        stereo.cables.push(klirr_graph::Cable {
            from: end(from),
            to: end(to),
        });
    }
    // The other pedals come last.
    let pedals = [
        "overdrive",
        "fuzz",
        "compressor",
        "chorus",
        "phaser",
        "tremolo",
    ];
    for id in pedals {
        let mut node = stereo.node_mut("reverb").unwrap().clone();
        node.id = id.into();
        node.node_type = id.into();
        node.params.clear();
        if id == "overdrive" || id == "fuzz" {
            node.config.clear(); // always mono
        }
        stereo.nodes.push(node);
        let last = stereo.cables.iter_mut().find(|c| c.to.node == "output");
        let last = last.unwrap();
        let mut cable = last.clone();
        last.to.node = id.into();
        cable.from.node = id.into();
        stereo.cables.push(cable);
    }
    // And a looper.
    let mut looper = stereo.node_mut("reverb").unwrap().clone();
    looper.id = "looper".into();
    looper.node_type = "looper".into();
    looper.params.clear();
    stereo.nodes.push(looper);
    let last = stereo.cables.iter_mut().find(|c| c.to.node == "output");
    let last = last.unwrap();
    let mut cable = last.clone();
    last.to.node = "looper".into();
    cable.from.node = "looper".into();
    stereo.cables.push(cable);
    // And an analyzer listens to the output.
    let mut analyzer = stereo.node_mut("split").unwrap().clone();
    analyzer.id = "compare".into();
    analyzer.node_type = "compare".into();
    analyzer
        .config
        .insert("stereo".into(), klirr_graph::ConfigValue::Bool(true));
    stereo.nodes.push(analyzer);
    let end = |node: &str, port: &str| klirr_graph::Endpoint {
        node: node.into(),
        port: port.into(),
    };
    for c in &mut stereo.cables {
        if c.to.node == "output" {
            c.to.node = "compare".into();
        }
    }
    stereo.cables.push(klirr_graph::Cable {
        from: end("compare", "out"),
        to: end("output", "in"),
    });
    let mut taps = vec![0; klirr_rig::TAP_BYTES];
    let mut tapped = 0;
    let patch = control.compile(&stereo).unwrap();
    let pedals = pedals.map(|id| control.handle(id).unwrap());
    let nam = control.handle("gate").unwrap();
    let press = control.action("looper", "press").unwrap();
    let undo = control.action("looper", "undo").unwrap();
    let clear = control.action("looper", "clear").unwrap();
    // The default rig has a sample player; it gets a recording at another rate, and later another.
    let recording = |channels| {
        let samples = (0..4000).map(|i| (i as f32 * 0.05).sin() * 0.2).collect();
        std::sync::Arc::new(Recording::new(samples, channels, 48_000.0).unwrap())
    };
    rig.load_recording(&mut control, "", recording(1));
    let (player, play) = control.action("player", "play").unwrap();
    let (_, stop) = control.action("player", "stop").unwrap();
    let [(_, tape)] = control.set_recording("", recording(2)).try_into().unwrap();
    let mut tape = Some(tape);
    let mut actions = 0;
    let (amp_gain, gain_index) = control.set_param("amp", "gain", 0.9).unwrap();
    let delay = control.handle("delay").unwrap();
    let amp = control.handle("amp").unwrap();
    let input: Vec<f32> = (0..LEN).map(|i| (i as f32 * 0.03).sin() * 0.3).collect();
    let mut left = vec![0.0; LEN];
    let mut right = vec![0.0; LEN];
    rig.set_tuner(true, false);
    rig.set_metronome(true, klirr_dsp::Rhythm::default());
    // Warm up once (lazy one-time set-up in the standard library, if any).
    rig.process_channels(&[&input[..256]], &mut [&mut left[..256], &mut right[..256]]);

    let region = Region::new(GLOBAL);
    rig.submit(patch);
    for (k, chunk) in input.chunks(100).enumerate() {
        let n = chunk.len();
        let o = k * 100;
        rig.process_channels(&[chunk], &mut [&mut left[o..o + n], &mut right[o..o + n]]);
        rig.set_param(Param::Gain, 0.3 + 0.01 * k as f32);
        rig.set_param(Param::Channel, (k % 3) as f32);
        rig.set_node_param(amp_gain, gain_index, 0.5);
        rig.set_node_bypass(delay, k % 4 == 0);
        rig.set_node_bypass(nam, k % 16 < 8); // long enough to finish its fade, which resets it
        rig.set_node_bypass(amp, k % 12 < 6); // realigns the lanes
        for (j, pedal) in pedals.into_iter().enumerate() {
            for index in 0..4 {
                rig.set_node_param(pedal, index, (k % 2) as f32);
            }
            rig.set_node_bypass(pedal, (k + j) % 12 < 6);
        }
        // It records 4800 samples, plays, overdubs; then that again. The graph is there early on.
        if matches!(k, 5 | 65 | 70 | 75 | 80 | 100 | 160) {
            actions += u32::from(rig.node_action(press.0, press.1));
        }
        if k == 85 {
            actions += u32::from(rig.node_action(undo.0, undo.1));
        }
        if k == 90 {
            actions += u32::from(rig.node_action(clear.0, clear.1));
        }
        // The new graph's player has the second recording already: it is swapped for its like.
        if matches!(k, 5 | 20 | 125) {
            actions += u32::from(rig.node_action(player, play));
        }
        if k == 100 {
            actions += u32::from(rig.node_action(player, stop));
        }
        if k == 120 {
            assert!(rig.swap_tape(player, &mut tape));
        }
        let _ = rig.take_meters();
        tapped += rig.take_taps(&mut taps);
    }
    let retired = rig.take_retired();
    let stats = region.change();
    assert_eq!(stats.allocations, 0, "{stats:?}");
    assert_eq!(stats.reallocations, 0, "{stats:?}");
    assert_eq!(stats.deallocations, 0, "{stats:?}");
    assert!(
        retired.is_some(),
        "the old graph came back to be freed here"
    );
    assert_eq!(actions, 13);
    assert!(tapped > 0, "the analyzer heard something");
    assert!(left.iter().chain(&right).all(|v| v.is_finite()));
}
