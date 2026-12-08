//! The pedals that are not in the amp's own chain: overdrive, fuzz, compressor, chorus,
//! phaser and tremolo.

mod common;

use common::*;
use klirr_dsp::biquad::{Biquad, Coeffs};
use klirr_dsp::chorus::Chorus;
use klirr_dsp::compressor::Compressor;
use klirr_dsp::fuzz::Fuzz;
use klirr_dsp::overdrive::Overdrive;
use klirr_dsp::phaser::Phaser;
use klirr_dsp::tremolo::{Tremolo, Wave};
use klirr_dsp::util::{db_to_gain, gain_to_db};

fn overdrive(drive: f32, tone: f32) -> Overdrive {
    let mut pedal = Overdrive::new(SR);
    pedal.set(drive, tone, 0.0);
    pedal.reset();
    pedal
}

fn fuzz(amount: f32, tone: f32) -> Fuzz {
    let mut pedal = Fuzz::new(SR);
    pedal.set(amount, tone, 0.0);
    pedal.reset();
    pedal
}

fn compressor(sustain: f32, attack_ms: f32, mix: f32) -> Compressor {
    let mut pedal = Compressor::new(SR);
    pedal.set(sustain, attack_ms, mix, 0.0);
    pedal.reset();
    pedal
}

fn chorus(channels: usize, rate_hz: f32, depth: f32, mix: f32) -> Chorus {
    let mut pedal = Chorus::new(channels, SR);
    pedal.set(rate_hz, depth, mix);
    pedal.reset();
    pedal
}

fn phaser(channels: usize, rate_hz: f32, depth: f32, feedback: f32, mix: f32) -> Phaser {
    let mut pedal = Phaser::new(channels, SR);
    pedal.set(rate_hz, depth, feedback, mix);
    pedal.reset();
    pedal
}

fn tremolo(rate_hz: f32, depth: f32, wave: Wave, auto_pan: bool) -> Tremolo {
    let mut pedal = Tremolo::new(SR);
    pedal.set(rate_hz, depth, wave, auto_pan);
    pedal.reset();
    pedal
}

fn map(x: &[f32], f: impl FnMut(f32) -> f32) -> Vec<f32> {
    x.iter().copied().map(f).collect()
}

/// Peak level in dB of the steady part of a sine played through `f`.
fn steady_db(freq: f32, level_db: f32, f: impl FnMut(f32) -> f32) -> f32 {
    let y = map(&sine(freq, db_to_gain(level_db), secs(1.5)), f);
    gain_to_db(peak(&y[secs(1.0)..]))
}

/// Energy that is not at `f0`, relative to what is, in dB.
fn distortion_db(x: &[f32], f0: f64) -> f64 {
    let (power, freqs) = power_spectrum(x);
    let (mut tone, mut rest) = (0.0, 0.0);
    for (p, f) in power.iter().zip(&freqs) {
        if (f - f0).abs() < 15.0 {
            tone += p;
        } else {
            rest += p;
        }
    }
    10.0 * (rest / tone).log10()
}

// ── Overdrive ──────────────────────────────────────────────

#[test]
fn overdrive_does_not_alias() {
    let f0 = 1760.0;
    let mut pedal = overdrive(1.0, 1.0);
    let y = map(&sine(f0, 0.3, secs(1.2)), |x| pedal.process(x));
    let db = inharmonic_db(&y[secs(0.2)..], f64::from(f0)); // measured: -67 dB
    assert!(db < -62.0, "inharmonic content at {db:.1} dB");
}

#[test]
fn overdrive_distorts_more_the_higher_the_drive() {
    let distortion = |drive| {
        let mut pedal = overdrive(drive, 1.0);
        let y = map(&sine(1000.0, 0.1, secs(1.2)), |x| pedal.process(x));
        distortion_db(&y[secs(0.2)..], 1000.0)
    };
    let (clean, half, full) = (distortion(0.0), distortion(0.5), distortion(1.0));
    assert!(clean < -30.0, "drive down: {clean:.1} dB");
    assert!(half > clean + 12.0, "{clean:.1} dB, {half:.1} dB");
    assert!(full > half + 2.0, "{half:.1} dB, {full:.1} dB");
}

/// What makes it a pedal to put in front of a distorted amp.
#[test]
fn overdrive_tightens_the_lows() {
    let mut low = overdrive(1.0, 0.5);
    let mut mid = overdrive(1.0, 0.5);
    let low_db = steady_db(80.0, -60.0, |x| low.process(x)) + 60.0;
    let mid_db = steady_db(800.0, -60.0, |x| mid.process(x)) + 60.0;
    assert!(mid_db > low_db + 12.0, "{low_db:.1} dB, {mid_db:.1} dB");
}

#[test]
fn overdrive_drive_hardly_changes_the_loudness() {
    let input = map(&plucks(secs(2.1)), |x| x * 0.6);
    for drive in [0.0, 0.25, 0.5, 0.75, 1.0] {
        let mut pedal = overdrive(drive, 0.5);
        let y = map(&input, |x| pedal.process(x));
        let db = gain_to_db(rms(&y) / rms(&input));
        assert!(db.abs() < 3.0, "{db:.1} dB louder at drive {drive}");
    }
}

#[test]
fn overdrive_tone_darkens() {
    let highs = |tone| {
        let mut pedal = overdrive(0.5, tone);
        steady_db(5000.0, -30.0, |x| pedal.process(x))
    };
    let (dark, middle, bright) = (highs(0.0), highs(0.5), highs(1.0));
    assert!(dark + 6.0 < middle && middle + 3.0 < bright);
}

#[test]
fn overdrive_reports_its_latency() {
    let mut pedal = overdrive(0.0, 1.0);
    let y = map(&noise(4096, 1), |x| pedal.process(x * 0.01));
    let x = noise(4096, 1);
    let match_at = |lag: usize| -> f32 { y[lag..].iter().zip(&x).map(|(a, b)| a * b).sum() };
    let best = (0..60).max_by(|&a, &b| match_at(a).total_cmp(&match_at(b)));
    let best = best.unwrap_or(0);
    assert!(best.abs_diff(Overdrive::LATENCY) <= 1, "{best}");
}

// ── Fuzz ───────────────────────────────────────────────────

#[test]
fn fuzz_does_not_alias() {
    let f0 = 1760.0;
    let mut pedal = fuzz(1.0, 1.0);
    let y = map(&sine(f0, 0.3, secs(1.2)), |x| pedal.process(x));
    let db = inharmonic_db(&y[secs(0.2)..], f64::from(f0)); // measured: -70 dB
    assert!(db < -62.0, "inharmonic content at {db:.1} dB");
}

#[test]
fn fuzz_distorts_even_quiet_notes() {
    let x = sine(220.0, 0.005, secs(1.2));
    let distortion = |y: Vec<f32>| distortion_db(&y[secs(0.2)..], 220.0);
    let mut od = overdrive(1.0, 0.5);
    let overdriven = distortion(map(&x, |x| od.process(x)));
    let [down, half, full] = [0.0, 0.5, 1.0].map(|amount| {
        let mut pedal = fuzz(amount, 0.5);
        distortion(map(&x, |x| pedal.process(x)))
    });
    assert!(down + 6.0 < half && half < full, "{down}, {half}, {full}");
    assert!(full > overdriven + 6.0, "{full:.1} dB, {overdriven:.1} dB");
}

#[test]
fn fuzz_reports_its_latency() {
    let mut pedal = fuzz(0.0, 1.0);
    let x = noise(4096, 1);
    let y = map(&x, |x| pedal.process(x * 0.001));
    let match_at = |lag: usize| -> f32 { y[lag..].iter().zip(&x).map(|(a, b)| a * b).sum() };
    let best = (0..60).max_by(|&a, &b| match_at(a).total_cmp(&match_at(b)));
    let best = best.unwrap_or(0);
    assert!(best.abs_diff(Fuzz::LATENCY) <= 2, "{best}");
}

/// A note that decays by 26 dB a second hardly does with the fuzz up.
#[test]
fn fuzz_sustains() {
    let note: Vec<f32> = sine(196.0, 0.3, secs(1.5))
        .into_iter()
        .enumerate()
        .map(|(n, x)| x * (-3.0 * n as f32 / SR).exp())
        .collect();
    let mut pedal = fuzz(1.0, 0.5);
    let y = map(&note, |x| pedal.process(x));
    let at = |s: f32| rms(&y[secs(s)..secs(s + 0.05)]);
    let decay = gain_to_db(at(0.2) / at(1.2));
    assert!(decay.abs() < 1.5, "{decay:.1} dB");
}

/// The clippers are uneven, so even harmonics come with the odd ones.
#[test]
fn fuzz_has_even_harmonics() {
    let mut pedal = fuzz(0.5, 0.5);
    let y = map(&sine(220.0, 0.1, secs(1.2)), |x| pedal.process(x));
    let (power, freqs) = power_spectrum(&y[secs(0.2)..]);
    let at = |f: f64| -> f64 {
        let near = freqs.iter().zip(&power);
        near.filter(|(g, _)| (*g - f).abs() < 15.0)
            .map(|(_, p)| p)
            .sum()
    };
    let db = 10.0 * (at(440.0) / at(220.0)).log10();
    assert!((-40.0..-6.0).contains(&db), "second harmonic at {db:.1} dB");
}

#[test]
fn fuzz_amount_hardly_changes_the_loudness() {
    let input = map(&plucks(secs(2.1)), |x| x * 0.6);
    for amount in [0.0, 0.25, 0.5, 0.75, 1.0] {
        let mut pedal = fuzz(amount, 0.5);
        let y = map(&input, |x| pedal.process(x));
        let db = gain_to_db(rms(&y) / rms(&input));
        assert!(db.abs() < 2.0, "{db:.1} dB louder at {amount}");
    }
}

#[test]
fn fuzz_tone_goes_from_lows_to_highs_with_a_scoop_between() {
    // Quiet enough not to clip.
    let gain = |freq, tone| {
        let mut pedal = fuzz(0.0, tone);
        steady_db(freq, -80.0, |x| pedal.process(x))
    };
    let (low, mid, high) = (100.0, 850.0, 4000.0);
    assert!(gain(low, 0.0) > gain(high, 0.0) + 12.0);
    assert!(gain(high, 1.0) > gain(low, 1.0) + 12.0);
    assert!(gain(mid, 0.5) + 2.0 < gain(low, 0.5));
    assert!(gain(mid, 0.5) + 2.0 < gain(3000.0, 0.5));
}

// ── Compressor ─────────────────────────────────────────────

#[test]
fn compressor_evens_out_loud_and_quiet() {
    let range = |sustain| {
        let (mut loud, mut quiet) = (compressor(sustain, 5.0, 1.0), compressor(sustain, 5.0, 1.0));
        steady_db(220.0, -8.0, |x| loud.process([x])[0])
            - steady_db(220.0, -32.0, |x| quiet.process([x])[0])
    };
    let (little, medium, much) = (range(0.0), range(0.5), range(1.0));
    assert!(little > 18.0 && little < 24.0, "{little:.1} dB of 24 left");
    assert!(medium < little - 4.0, "{medium:.1} dB of 24 left");
    assert!(much < 9.0, "{much:.1} dB of 24 left");
}

/// More sustain is not quieter, nor much louder, at the level a guitar plays at.
#[test]
fn compressor_keeps_a_medium_level() {
    for sustain in [0.0, 0.5, 1.0] {
        let mut pedal = compressor(sustain, 5.0, 1.0);
        let db = steady_db(220.0, -18.0, |x| pedal.process([x])[0]);
        assert!((db + 18.0).abs() < 1.0, "{db:.1} dB at sustain {sustain}");
    }
}

#[test]
fn compressor_lets_notes_sustain() {
    let note: Vec<f32> = sine(196.0, 0.4, secs(2.0))
        .into_iter()
        .enumerate()
        .map(|(n, x)| x * (-3.0 * n as f32 / SR).exp())
        .collect();
    let mut pedal = compressor(0.8, 5.0, 1.0);
    let y = map(&note, |x| pedal.process([x])[0]);
    let decay = |x: &[f32]| {
        let at = |s: f32| peak(&x[secs(s)..secs(s + 0.05)]);
        gain_to_db(at(0.2) / at(1.2))
    };
    assert!(decay(&y) < decay(&note) * 0.5);
}

#[test]
fn compressor_attack_lets_the_pick_through() {
    let pick = |attack_ms| {
        let mut pedal = compressor(0.7, attack_ms, 1.0);
        let y = map(&sine(220.0, 0.5, secs(0.5)), |x| pedal.process([x])[0]);
        gain_to_db(peak(&y[..secs(0.05)]) / peak(&y[secs(0.4)..]))
    };
    let (fast, slow) = (pick(1.0), pick(30.0));
    assert!(slow > fast + 4.0, "{fast:.1} dB, {slow:.1} dB");
}

#[test]
fn compressor_does_not_distort_low_notes() {
    let mut pedal = compressor(1.0, 5.0, 1.0);
    let y = map(&sine(82.4, 0.5, secs(2.0)), |x| pedal.process([x])[0]);
    let db = distortion_db(&y[secs(1.0)..], 82.4);
    assert!(db < -45.0, "distortion at {db:.1} dB");
}

#[test]
fn compressor_mix_keeps_the_dry_signal() {
    let mut pedal = compressor(1.0, 5.0, 0.0);
    let input = plucks(secs(0.5));
    assert!(map(&input, |x| pedal.process([x])[0]) == input);
}

#[test]
fn compressor_keeps_the_stereo_image() {
    let mut pedal = compressor(1.0, 5.0, 1.0);
    for x in plucks(secs(1.0)) {
        let [l, r] = pedal.process([x, x * 0.25]);
        assert!((l * 0.25 - r).abs() < 1e-6);
    }
}

// ── Chorus ─────────────────────────────────────────────────

/// Lowest and highest pitch of a 1 kHz tone through a vibrato, from its zero crossings.
fn vibrato_range(rate_hz: f32, depth: f32) -> (f32, f32) {
    let mut pedal = chorus(1, rate_hz, depth, 1.0);
    let y = map(&sine(1000.0, 0.5, secs(3.0)), |x| pedal.process([x])[0]);
    let y = &y[secs(0.1)..];
    let crossings: Vec<f32> = (1..y.len())
        .filter(|&n| y[n - 1] < 0.0 && y[n] >= 0.0)
        .map(|n| n as f32 - y[n] / (y[n] - y[n - 1]))
        .collect();
    crossings
        .windows(11)
        .map(|w| 10.0 * SR / (w[10] - w[0]))
        .fold((f32::MAX, 0.0), |(lo, hi), f| (lo.min(f), hi.max(f)))
}

#[test]
fn chorus_bends_the_pitch_both_ways_but_never_far() {
    for rate in [0.4, 0.8, 3.0, 10.0] {
        let (low, high) = vibrato_range(rate, 1.0);
        assert!(low < 999.0 && high > 1001.0, "{rate} Hz: {low} to {high}");
        assert!(low > 945.0 && high < 1055.0, "{rate} Hz: {low} to {high}");
    }
    let (low, high) = vibrato_range(3.0, 0.0);
    assert!(low > 999.5 && high < 1000.5, "no depth: {low} to {high}");
    assert!(vibrato_range(3.0, 0.3).1 < vibrato_range(3.0, 1.0).1);
}

/// The moving copy keeps its highs, up to where a cabinet rolls off, so it does not flutter.
#[test]
fn chorus_keeps_the_highs() {
    let mut pedal = chorus(1, 0.8, 1.0, 1.0);
    let y = map(&sine(5000.0, 0.5, secs(2.0)), |x| pedal.process([x])[0]);
    for piece in y[secs(0.1)..].chunks(480) {
        assert!((0.49..0.51).contains(&peak(piece)), "{}", peak(piece));
    }
}

#[test]
fn chorus_is_as_loud_at_any_mix() {
    // What a cabinet lets through.
    let mut cab = Biquad::new(Coeffs::lowpass(5000.0, 0.707, SR));
    let input = map(&noise(secs(4.0), 5), |x| cab.process(x));
    for mix in [0.0, 0.25, 0.5, 0.75, 1.0] {
        let mut pedal = chorus(1, 0.8, 0.5, mix);
        let y = map(&input, |x| pedal.process([x])[0]);
        let db = gain_to_db(rms(&y) / rms(&input));
        assert!(db.abs() < 0.5, "{db:.1} dB louder at mix {mix}");
    }
    let mut pedal = chorus(1, 0.8, 0.5, 0.0);
    assert!(map(&input, |x| pedal.process([x])[0]) == input);
}

#[test]
fn chorus_is_wide_in_stereo() {
    let mut pedal = chorus(2, 0.8, 0.7, 0.5);
    let mut mono = chorus(1, 0.8, 0.7, 0.5);
    let (mut left, mut side) = (Vec::new(), Vec::new());
    for x in plucks(secs(2.0)) {
        let [l, r] = pedal.process([x, x]);
        assert_eq!(l, mono.process([x])[0], "the left side is the mono chorus");
        left.push(l);
        side.push((l - r) * 0.5);
    }
    assert!(rms(&side) > 0.1 * rms(&left));
}

// ── Phaser ─────────────────────────────────────────────────

/// How loud a phaser that stands still plays `freq`, in dB.
fn phaser_db(freq: f32, feedback: f32, mix: f32) -> f32 {
    let mut pedal = phaser(1, 0.4, 0.0, feedback, mix);
    let y = map(&sine(freq, 0.5, secs(0.6)), |x| pedal.process([x])[0]);
    gain_to_db(rms(&y[secs(0.1)..]) / (0.5 / 2.0_f32.sqrt()))
}

/// Two notches, at tan(22.5°) and tan(67.5°) times 700 Hz, which the feedback leaves there.
#[test]
fn phaser_has_two_notches_and_a_peak() {
    let beside = [0.0, 0.5, 1.0].map(|feedback| {
        let peak = phaser_db(700.0, feedback, 0.5);
        assert!((2.5..9.5).contains(&peak), "peak at {peak:.1} dB");
        for notch in [290.0, 1690.0] {
            let db = phaser_db(notch, feedback, 0.5) - peak;
            assert!(db < -30.0, "{db:.1} dB at {notch} Hz, feedback {feedback}");
        }
        peak - phaser_db(500.0, feedback, 0.5)
    });
    // The feedback makes the peak sharper.
    assert!(
        beside[0] + 1.0 < beside[1] && beside[1] + 1.0 < beside[2],
        "{beside:?}"
    );
}

#[test]
fn phaser_copy_alone_is_as_loud_at_any_frequency() {
    for feedback in [0.0, 1.0] {
        for freq in [50.0, 300.0, 700.0, 2000.0, 9000.0] {
            let db = phaser_db(freq, feedback, 1.0);
            assert!(db.abs() < 0.1, "{db:.2} dB at {freq} Hz");
        }
    }
}

#[test]
fn phaser_sweeps_as_far_as_the_depth_says() {
    // How much the level of a tone near a notch moves.
    let movement = |depth| {
        let mut pedal = phaser(1, 1.0, depth, 0.0, 0.5);
        let y = map(&sine(500.0, 0.5, secs(2.0)), |x| pedal.process([x])[0]);
        let levels: Vec<f32> = y[secs(0.5)..].chunks(960).map(peak).collect();
        let (low, high) = levels
            .iter()
            .fold((f32::MAX, 0.0_f32), |(l, h), &v| (l.min(v), h.max(v)));
        gain_to_db(high / low)
    };
    let (still, little, far) = (movement(0.0), movement(0.2), movement(1.0));
    assert!(still < 0.1, "{still:.1} dB");
    assert!(little > 3.0 && far > little + 3.0, "{little:.1}, {far:.1}");
}

#[test]
fn phaser_hardly_changes_the_loudness() {
    let input = plucks(secs(4.0));
    for feedback in [0.0, 0.5, 1.0] {
        for mix in [0.25, 0.5, 0.75, 1.0] {
            let mut pedal = phaser(1, 0.4, 0.7, feedback, mix);
            let y = map(&input, |x| pedal.process([x])[0]);
            let db = gain_to_db(rms(&y) / rms(&input));
            assert!(db.abs() < 2.5, "{db:.1} dB louder at {feedback}, {mix}");
        }
    }
    let mut pedal = phaser(1, 0.4, 0.7, 0.5, 0.0);
    assert!(map(&input, |x| pedal.process([x])[0]) == input);
}

#[test]
fn phaser_is_wide_in_stereo() {
    let mut pedal = phaser(2, 0.4, 0.7, 0.3, 0.5);
    let mut mono = phaser(1, 0.4, 0.7, 0.3, 0.5);
    let (mut left, mut side) = (Vec::new(), Vec::new());
    for x in plucks(secs(2.0)) {
        let [l, r] = pedal.process([x, x]);
        assert_eq!(l, mono.process([x])[0], "the left side is the mono phaser");
        left.push(l);
        side.push((l - r) * 0.5);
    }
    assert!(rms(&side) > 0.1 * rms(&left));
}

// ── Tremolo ────────────────────────────────────────────────

#[test]
fn tremolo_turns_down_as_far_as_the_depth_says() {
    for (depth, lowest) in [(0.0, 1.0), (0.5, 0.5), (1.0, 0.0)] {
        for wave in [Wave::Sine, Wave::Square] {
            let mut pedal = tremolo(5.0, depth, wave, false);
            let y = map(&vec![1.0; secs(1.0)], |x| pedal.process([x])[0]);
            let (low, high) = y
                .iter()
                .fold((f32::MAX, f32::MIN), |(l, h), &v| (l.min(v), h.max(v)));
            assert!((low - lowest).abs() < 0.01, "{wave:?} {depth}: {low}");
            assert!((0.99..=1.0).contains(&high), "{wave:?} {depth}: {high}");
        }
    }
}

#[test]
fn tremolo_keeps_its_rate() {
    for rate in [1.0, 5.0, 12.0] {
        let mut pedal = tremolo(rate, 1.0, Wave::Sine, false);
        let y = map(&vec![1.0; secs(4.0)], |x| pedal.process([x])[0]);
        let turns = y.windows(2).filter(|w| w[0] >= 0.5 && w[1] < 0.5).count();
        assert_eq!(turns, (rate * 4.0) as usize, "{rate} Hz");
    }
}

#[test]
fn tremolo_sides_move_together_or_in_turns() {
    let mut together = tremolo(4.0, 1.0, Wave::Sine, false);
    let mut in_turns = tremolo(4.0, 1.0, Wave::Sine, true);
    for _ in 0..secs(1.0) {
        let [l, r] = together.process([1.0, 1.0]);
        assert_eq!(l, r);
        let [l, r] = in_turns.process([1.0, 1.0]);
        assert!((l + r - 1.0).abs() < 1e-5, "{l} + {r}");
    }
}

// ── All of them ────────────────────────────────────────────

/// Turning every knob at once, all the way and back, must not click.
#[test]
fn pedal_knobs_do_not_click() {
    let input = sine(220.0, 0.1, secs(2.0));
    let click = |f: &mut dyn FnMut(f32, usize) -> f32| {
        let y: Vec<f32> = input.iter().enumerate().map(|(n, &x)| f(x, n)).collect();
        max_second_diff(&y[secs(0.1)..])
    };
    // Every 0.2 s: 0, 1, 0, 1, ...
    let turn = |n: usize| (n % secs(0.2) == 0).then(|| ((n / secs(0.2)) % 2) as f32);

    let mut o = overdrive(0.0, 0.0);
    let overdrive = click(&mut |x, n| {
        if let Some(v) = turn(n) {
            o.set(v, v, -12.0 * v);
        }
        o.process(x)
    });
    let mut f = fuzz(1.0, 1.0);
    let edges = click(&mut |x, _| f.process(x));
    f.set(0.0, 0.0, 0.0);
    f.reset();
    let fuzz = click(&mut |x, n| {
        if let Some(v) = turn(n) {
            f.set(v, v, -12.0 * v);
        }
        f.process(x)
    });
    let mut c = compressor(0.0, 5.0, 1.0);
    let compressor = click(&mut |x, n| {
        if let Some(v) = turn(n) {
            c.set(v, 1.0 + 40.0 * v, v, -6.0 * v);
        }
        c.process([x])[0]
    });
    let mut c = chorus(1, 0.1, 0.0, 0.0);
    let chorus = click(&mut |x, n| {
        if let Some(v) = turn(n) {
            c.set(0.1 + 9.9 * v, v, v);
        }
        c.process([x])[0]
    });
    let mut p = phaser(1, 0.05, 0.0, 0.0, 0.0);
    let phaser = click(&mut |x, n| {
        if let Some(v) = turn(n) {
            p.set(0.05 + 7.95 * v, v, v, v);
        }
        p.process([x])[0]
    });
    let mut t = tremolo(0.5, 0.0, Wave::Sine, false);
    let tremolo = click(&mut |x, n| {
        if let Some(v) = turn(n) {
            t.set(0.5 + 14.5 * v, v, Wave::from_value(v), v > 0.5);
        }
        t.process([x, x])[1]
    });
    // The overdriven sine has corners of its own, and the fuzzed one edges.
    for (name, worst, limit) in [
        ("overdrive", overdrive, 0.01),
        ("fuzz", fuzz, edges * 1.1),
        ("compressor", compressor, 0.001),
        ("chorus", chorus, 0.001),
        ("phaser", phaser, 0.001),
        ("tremolo", tremolo, 0.001),
    ] {
        assert!(worst < limit, "{name}: {worst}");
    }
}

#[test]
fn pedals_are_silent_in_silence_and_finite_at_any_rate() {
    for sr in [8_000.0, 44_100.0, 48_000.0, 96_000.0, 192_000.0] {
        let mut o = Overdrive::new(sr);
        let mut f = Fuzz::new(sr);
        let mut k = Compressor::new(sr);
        let mut c = Chorus::new(2, sr);
        let mut p = Phaser::new(2, sr);
        let mut t = Tremolo::new(sr);
        o.set(1.0, 1.0, 24.0);
        f.set(1.0, 1.0, 24.0);
        k.set(1.0, 1.0, 1.0, 24.0);
        c.set(0.1, 1.0, 0.5);
        p.set(8.0, 1.0, 1.0, 0.5);
        t.set(15.0, 1.0, Wave::Square, true);
        let mut play = |x: f32| {
            let y = k.process([x, x]);
            t.process(p.process(c.process([o.process(y[0]), f.process(y[1])])))
        };
        for _ in 0..sr as usize {
            assert_eq!(play(0.0), [0.0, 0.0], "{sr} Hz");
        }
        for x in noise(sr as usize, 9) {
            assert!(play(x * 4.0).iter().all(|v| v.abs() < 500.0), "{sr} Hz");
        }
    }
}
