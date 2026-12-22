//! Measures how fast NAM models of the trainer's sizes (A1 and A2) run, with random weights
//! (speed does not depend on the weights, so no model file is needed).
//!
//! ```text
//! cargo run --release -p klirr-nam --example nam_bench
//! ```
//!
//! Prints the real-time factor: how many seconds of audio one second of CPU processes on one
//! core. Above 1 the model keeps up; the headroom is what is left for everything else.

#[path = "../tests/common/mod.rs"]
mod common;

use std::hint::black_box;
use std::time::Instant;

use common::*;
use klirr_nam::Model;
use serde_json::json;

const SAMPLE_RATE: f32 = 48_000.0;
const SECONDS: usize = 10;
const BLOCK: usize = 128;

fn bench(name: &str, mut model: Model) {
    let input = pluck_signal(SAMPLE_RATE as usize * SECONDS, SAMPLE_RATE);
    let mut out = vec![0.0; BLOCK];
    let start = Instant::now();
    for block in input.chunks(BLOCK) {
        model.process(block, &mut out[..block.len()]);
        black_box(&out);
    }
    let elapsed = start.elapsed().as_secs_f64();
    let ns = elapsed * 1e9 / input.len() as f64;
    println!(
        "{name:<10} {:>8.0} ns/sample   real-time factor {:>6.1}×   ({:.1}% of one core)",
        ns,
        SECONDS as f64 / elapsed,
        100.0 * elapsed / SECONDS as f64
    );
}

fn main() {
    println!("{SECONDS} s of audio at {SAMPLE_RATE} Hz in blocks of {BLOCK}\n");
    for (name, arrays) in [
        ("standard", standard()),
        ("lite", small(12)),
        ("feather", small(8)),
        ("nano", small(4)),
        ("A2 Full", a2(8)),
        ("A2 Lite", a2(3)),
    ] {
        let weights: Vec<f32> = wavenet_weights(&arrays, 1)
            .iter()
            .map(|w| w * 0.5)
            .collect();
        bench(
            name,
            Model::from_json(&wavenet_json(&arrays, &weights)).unwrap(),
        );
    }
    for (hidden, layers) in [(16, 1), (24, 1), (16, 2)] {
        let weights = Rng::new(1).vec(lstm_weight_count(hidden, layers), 0.3);
        let json = lstm_json(hidden, layers, &weights, json!({}));
        bench(
            &format!("LSTM {hidden}x{layers}"),
            Model::from_json(&json).unwrap(),
        );
    }
}
