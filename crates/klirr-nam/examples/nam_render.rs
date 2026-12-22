//! Render a guitar recording through a NAM model, to listen to it without a UI.
//!
//! ```text
//! cargo run --release -p klirr-nam --example nam_render -- <model.nam> <input.wav> <output.wav> [normalize] [size=0..1]
//! ```
//!
//! Record your guitar "dry" (DI) to a `.wav` file in the `audio/` folder (ignored by git). The
//! output is 32-bit float at the input's sample rate, which should match the model's (usually
//! 48 kHz): this example does not resample. `normalize` brings the output to the loudness the
//! NAM plugin uses (-18 dB), when the model file states its loudness. Most models capture an
//! amp without its cabinet, so expect a raw, fizzy sound until a cabinet IR follows. `size`
//! picks the submodel of a file with several sizes (A2: below 0.5 Lite, else Full, the
//! default).

use std::error::Error;
use std::process::ExitCode;
use std::time::Instant;

use klirr_nam::{DEFAULT_SAMPLE_RATE, Model, NAM_TARGET_LOUDNESS_DB};

fn read_mono(path: &str) -> Result<(Vec<f32>, u32), Box<dyn Error>> {
    let mut reader = hound::WavReader::open(path)?;
    let spec = reader.spec();
    let channels = usize::from(spec.channels);
    let interleaved: Vec<f32> = match spec.sample_format {
        hound::SampleFormat::Float => reader.samples::<f32>().collect::<Result<_, _>>()?,
        hound::SampleFormat::Int => {
            let scale = 1.0 / (1_i64 << (spec.bits_per_sample - 1)) as f32;
            reader
                .samples::<i32>()
                .map(|s| s.map(|v| v as f32 * scale))
                .collect::<Result<_, _>>()?
        }
    };
    Ok((
        interleaved.chunks(channels).map(|f| f[0]).collect(),
        spec.sample_rate,
    ))
}

fn run(args: &[String]) -> Result<(), Box<dyn Error>> {
    let [model_path, input, output, options @ ..] = args else {
        return Err(
            "usage: render <model.nam> <input.wav> <output.wav> [normalize] [size=0..1]".into(),
        );
    };
    let mut normalize = false;
    let mut size = None;
    for option in options {
        match option.split_once('=') {
            None if option == "normalize" => normalize = true,
            Some(("size", v)) => size = Some(v.parse::<f64>()?),
            _ => return Err(format!("unknown option {option:?}").into()),
        }
    }

    let start = Instant::now();
    let mut model = Model::from_slice(&std::fs::read(model_path)?)?;
    if let Some(size) = size {
        model.set_size(size);
    }
    let meta = model.metadata();
    println!(
        "{:?} model {:?} by {:?} ({:?}, {:?}), loaded and prewarmed in {:.0} ms",
        model.architecture(),
        meta.name.as_deref().unwrap_or("?"),
        meta.modeled_by.as_deref().unwrap_or("?"),
        meta.gear_type.as_deref().unwrap_or("?"),
        meta.tone_type.as_deref().unwrap_or("?"),
        start.elapsed().as_secs_f64() * 1e3
    );
    if model.size_count() > 1 {
        println!(
            "size {} of {} (breakpoints {:?})",
            model.active_size() + 1,
            model.size_count(),
            model.size_breakpoints().collect::<Vec<_>>()
        );
    }

    let (mut samples, rate) = read_mono(input)?;
    let model_rate = model.sample_rate().unwrap_or(DEFAULT_SAMPLE_RATE);
    if f64::from(rate) != model_rate {
        eprintln!(
            "warning: the recording is at {rate} Hz but the model expects {model_rate} Hz; \
             it will sound off (no resampling here)"
        );
    }

    let start = Instant::now();
    model.process_in_place(&mut samples);
    let elapsed = start.elapsed().as_secs_f64();
    let seconds = samples.len() as f64 / f64::from(rate);
    println!(
        "processed {seconds:.1} s of audio in {elapsed:.2} s (real-time factor {:.1}×)",
        seconds / elapsed
    );

    if normalize {
        match model.metadata().normalization_gain(NAM_TARGET_LOUDNESS_DB) {
            Some(gain) => samples.iter_mut().for_each(|s| *s *= gain),
            None => eprintln!("warning: the model has no loudness, so it is not normalised"),
        }
    }
    let peak = samples.iter().fold(0.0_f32, |m, s| m.max(s.abs()));
    println!("output peak {:.1} dBFS", 20.0 * peak.max(1e-9).log10());

    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: rate,
        bits_per_sample: 32,
        sample_format: hound::SampleFormat::Float,
    };
    let mut writer = hound::WavWriter::create(output, spec)?;
    for s in samples {
        writer.write_sample(s)?;
    }
    writer.finalize()?;
    println!("wrote {output}");
    Ok(())
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("error: {e}");
            ExitCode::FAILURE
        }
    }
}
