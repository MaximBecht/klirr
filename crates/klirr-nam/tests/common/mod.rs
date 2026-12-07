//! Synthetic `.nam` models with random weights, and plain reference implementations that
//! compute a whole signal at once in `f64`, reading the weights straight from the flat list in
//! PyTorch's layout (`Conv1d` weights `[out][in][tap]`, `Linear` weights `[out][in]`).

#![allow(dead_code, missing_docs)]

use serde_json::{Value, json};

/// Deterministic xorshift generator.
pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Self {
        Self(seed.max(1))
    }

    /// Uniform in [-1, 1).
    pub fn next(&mut self) -> f32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 40) as f32 / (1u64 << 23) as f32 - 1.0
    }

    pub fn vec(&mut self, n: usize, scale: f32) -> Vec<f32> {
        (0..n).map(|_| self.next() * scale).collect()
    }
}

#[derive(Clone)]
pub struct ArraySpec {
    pub channels: usize,
    pub head_size: usize,
    pub kernel_size: usize,
    pub dilations: Vec<usize>,
    /// A name, an object or an array with one per layer, as in the file.
    pub activation: Value,
    pub gated: bool,
    pub head_bias: bool,
    // Format 0.6 options; any of them makes the config use the new keys.
    pub modern: bool,
    pub kernel_sizes: Option<Vec<usize>>,
    pub bottleneck: Option<usize>,
    pub layer1x1: bool,
    pub head1x1: Option<usize>,
    pub head_kernel_size: usize,
    pub head_dilation: usize,
    /// `gating_mode`: one string or one per layer.
    pub gating_mode: Option<Value>,
    pub secondary_activation: Option<Value>,
}

impl ArraySpec {
    pub fn new(channels: usize, head_size: usize, dilations: &[usize]) -> Self {
        Self {
            channels,
            head_size,
            kernel_size: 3,
            dilations: dilations.to_vec(),
            activation: json!("Tanh"),
            gated: false,
            head_bias: false,
            modern: false,
            kernel_sizes: None,
            bottleneck: None,
            layer1x1: true,
            head1x1: None,
            head_kernel_size: 1,
            head_dilation: 1,
            gating_mode: None,
            secondary_activation: None,
        }
    }

    fn layers(&self) -> usize {
        self.dilations.len()
    }

    fn kernel(&self, layer: usize) -> usize {
        self.kernel_sizes
            .as_ref()
            .map_or(self.kernel_size, |k| k[layer])
    }

    fn bottleneck(&self) -> usize {
        self.bottleneck.unwrap_or(self.channels)
    }

    fn head_inputs(&self) -> usize {
        self.head1x1.unwrap_or_else(|| self.bottleneck())
    }

    fn activation(&self, layer: usize) -> Value {
        match &self.activation {
            Value::Array(items) => items[layer].clone(),
            v => v.clone(),
        }
    }

    /// The gating mode of a layer and its secondary activation.
    fn gating(&self, layer: usize) -> (String, Value) {
        let mode = match &self.gating_mode {
            Some(Value::Array(items)) => items[layer].as_str().unwrap().to_owned(),
            Some(v) => v.as_str().unwrap().to_owned(),
            None if self.gated => "gated".to_owned(),
            None => "none".to_owned(),
        };
        let secondary = match &self.secondary_activation {
            Some(Value::Array(items)) => items[layer].clone(),
            Some(v) => v.clone(),
            None => Value::Null,
        };
        let secondary = if secondary.is_null() {
            json!("Sigmoid")
        } else {
            secondary
        };
        (mode, secondary)
    }

    fn z_rows(&self, layer: usize) -> usize {
        if self.gating(layer).0 == "none" {
            self.bottleneck()
        } else {
            2 * self.bottleneck()
        }
    }
}

/// The trainer's "standard" WaveNet.
pub fn standard() -> Vec<ArraySpec> {
    let d: Vec<usize> = (0..10).map(|i| 1 << i).collect();
    let mut second = ArraySpec::new(8, 1, &d);
    second.head_bias = true;
    vec![ArraySpec::new(16, 8, &d), second]
}

/// The trainer's "lite" (12 channels), "feather" (8) and "nano" (4) WaveNets.
pub fn small(channels: usize) -> Vec<ArraySpec> {
    let d1 = [1, 2, 4, 8, 16, 32, 64];
    let d2 = [128, 256, 512, 1, 2, 4, 8, 16, 32, 64, 128, 256, 512];
    let mut second = ArraySpec::new(channels / 2, 1, &d2);
    second.head_bias = true;
    vec![ArraySpec::new(channels, channels / 2, &d1), second]
}

/// The A2 shape (as in NeuralAmpModelerCore's example A2.nam): one array of 23 layers with
/// kernel sizes 6 and 15, Leaky ReLU and a 16-tap head; 8 channels for Full, 3 for Lite.
pub fn a2(channels: usize) -> Vec<ArraySpec> {
    let dilations = [
        1, 3, 7, 17, 41, 101, 239, 1, 3, 7, 17, 41, 101, 239, 1, 13, 1, 3, 7, 17, 41, 101, 239,
    ];
    let mut kernels = vec![6; 23];
    kernels[14] = 15;
    kernels[15] = 15;
    let mut a = ArraySpec::new(channels, 1, &dilations);
    a.modern = true;
    a.kernel_sizes = Some(kernels);
    a.activation = Value::Array(vec![
        json!({ "type": "LeakyReLU", "negative_slope": 0.01 });
        23
    ]);
    a.gating_mode = Some(Value::Array(vec![json!("none"); 23]));
    a.secondary_activation = Some(Value::Array(vec![Value::Null; 23]));
    a.head_kernel_size = 16;
    a.head_bias = true;
    vec![a]
}

pub fn wavenet_weight_count(arrays: &[ArraySpec]) -> usize {
    let mut input = 1;
    let mut n = 1; // head_scale
    for a in arrays {
        let (ch, b) = (a.channels, a.bottleneck());
        n += input * ch;
        for l in 0..a.layers() {
            let z = a.z_rows(l);
            n += z * ch * a.kernel(l) + z + z;
            if a.layer1x1 {
                n += b * ch + ch;
            }
            if let Some(h) = a.head1x1 {
                n += b * h + h;
            }
        }
        n += a.head_inputs() * a.head_size * a.head_kernel_size;
        n += if a.head_bias { a.head_size } else { 0 };
        input = ch;
    }
    n
}

/// Random weights scaled so the signal neither dies nor explodes; the head scale is last.
pub fn wavenet_weights(arrays: &[ArraySpec], seed: u64) -> Vec<f32> {
    let mut rng = Rng::new(seed);
    let mut w = rng.vec(wavenet_weight_count(arrays) - 1, 0.4);
    w.push(0.5);
    w
}

pub fn wavenet_config(arrays: &[ArraySpec]) -> Value {
    let mut input = 1;
    let layers: Vec<Value> = arrays
        .iter()
        .map(|a| {
            let mut v = json!({
                "input_size": input,
                "condition_size": 1,
                "channels": a.channels,
                "dilations": a.dilations,
                "activation": a.activation,
            });
            let obj = v.as_object_mut().unwrap();
            if a.modern {
                obj.insert(
                    "head".into(),
                    json!({
                        "out_channels": a.head_size,
                        "kernel_size": a.head_kernel_size,
                        "bias": a.head_bias,
                        "head_dilation": a.head_dilation,
                    }),
                );
                obj.insert(
                    "layer1x1".into(),
                    json!({ "active": a.layer1x1, "groups": 1 }),
                );
                obj.insert(
                    "head1x1".into(),
                    json!({
                        "active": a.head1x1.is_some(),
                        "out_channels": a.head1x1.unwrap_or(1),
                        "groups": 1,
                    }),
                );
                obj.insert("groups_input".into(), json!(1));
                obj.insert("groups_input_mixin".into(), json!(1));
                obj.insert("slimmable".into(), Value::Null);
                for film in ["conv_pre_film", "layer1x1_post_film"] {
                    obj.insert(
                        film.into(),
                        json!({ "active": false, "shift": true, "groups": 1 }),
                    );
                }
            } else {
                obj.insert("head_size".into(), json!(a.head_size));
                obj.insert("head_bias".into(), json!(a.head_bias));
                obj.insert("gated".into(), json!(a.gated));
            }
            match &a.kernel_sizes {
                Some(k) => obj.insert("kernel_sizes".into(), json!(k)),
                None => obj.insert("kernel_size".into(), json!(a.kernel_size)),
            };
            if let Some(b) = a.bottleneck {
                obj.insert("bottleneck".into(), json!(b));
            }
            if let Some(g) = &a.gating_mode {
                obj.insert("gating_mode".into(), g.clone());
            }
            if let Some(s) = &a.secondary_activation {
                obj.insert("secondary_activation".into(), s.clone());
            }
            input = a.channels;
            v
        })
        .collect();
    json!({ "layers": layers, "head": null, "head_scale": 0.02 })
}

pub fn nam_json(architecture: &str, config: Value, weights: &[f32], extra: Value) -> String {
    nam_value(architecture, config, weights, extra).to_string()
}

pub fn nam_value(architecture: &str, config: Value, weights: &[f32], extra: Value) -> Value {
    let mut file = json!({
        "version": "0.5.4",
        "architecture": architecture,
        "config": config,
        "weights": weights,
    });
    if let (Some(file), Some(extra)) = (file.as_object_mut(), extra.as_object()) {
        file.extend(extra.clone());
    }
    file
}

pub fn wavenet_json(arrays: &[ArraySpec], weights: &[f32]) -> String {
    let version = if arrays.iter().any(|a| a.modern) {
        "0.7.0"
    } else {
        "0.5.4"
    };
    nam_json(
        "WaveNet",
        wavenet_config(arrays),
        weights,
        json!({ "version": version }),
    )
}

/// An activation as the file gives it, applied to one value of channel `c`.
fn activate(activation: &Value, c: usize, x: f64) -> f64 {
    let (name, p) = match activation {
        Value::String(name) => (name.as_str(), None),
        Value::Object(map) => (map["type"].as_str().unwrap(), Some(map)),
        other => panic!("bad activation {other}"),
    };
    let param = |key: &str, default: f64| {
        p.and_then(|p| p.get(key))
            .and_then(Value::as_f64)
            .unwrap_or(default)
    };
    let leaky = |x: f64, slope: f64| if x > 0.0 { x } else { slope * x };
    match name {
        "Tanh" => x.tanh(),
        "Fasttanh" => {
            let ax = x.abs();
            let x2 = x * x;
            x * (2.455_507_507_029_56
                + 2.455_507_507_029_56 * ax
                + (0.893_229_853_513_558 + 0.821_226_666_969_744 * ax) * x2)
                / (2.445_066_346_522_99
                    + (2.445_066_346_522_99 + x2) * (x + 0.814_642_734_961_073 * x * ax).abs())
        }
        "Hardtanh" => x.clamp(-1.0, 1.0),
        "LeakyHardtanh" => {
            let (lo, hi) = (param("min_val", -1.0), param("max_val", 1.0));
            if x < lo {
                (x - lo) * param("min_slope", 0.01) + lo
            } else if x > hi {
                (x - hi) * param("max_slope", 0.01) + hi
            } else {
                x
            }
        }
        "ReLU" => x.max(0.0),
        "LeakyReLU" => leaky(x, param("negative_slope", 0.01)),
        "PReLU" => match p.and_then(|p| p.get("negative_slopes")) {
            Some(Value::Array(s)) => leaky(x, s[c % s.len()].as_f64().unwrap()),
            _ => leaky(x, param("negative_slope", 0.01)),
        },
        "Sigmoid" => sigmoid(x),
        "SiLU" => x * sigmoid(x),
        "Hardswish" => x * (x + 3.0).clamp(0.0, 6.0) / 6.0,
        "Softsign" => x / (1.0 + x.abs()),
        other => panic!("no reference for {other}"),
    }
}

fn sigmoid(x: f64) -> f64 {
    1.0 / (1.0 + (-x).exp())
}

struct Reader<'a> {
    w: &'a [f32],
    pos: usize,
}

impl Reader<'_> {
    fn next(&mut self) -> f64 {
        self.pos += 1;
        f64::from(self.w[self.pos - 1])
    }

    fn vec(&mut self, n: usize) -> Vec<f64> {
        (0..n).map(|_| self.next()).collect()
    }

    /// A row-major `rows × cols` matrix.
    fn matrix(&mut self, rows: usize, cols: usize) -> Vec<Vec<f64>> {
        (0..rows).map(|_| self.vec(cols)).collect()
    }

    /// A `Conv1d` weight `[out][in][tap]`.
    fn conv(&mut self, outputs: usize, inputs: usize, taps: usize) -> Vec<Vec<Vec<f64>>> {
        (0..outputs).map(|_| self.matrix(inputs, taps)).collect()
    }
}

fn mat_mul(m: &[Vec<f64>], x: &[Vec<f64>]) -> Vec<Vec<f64>> {
    let n = x[0].len();
    m.iter()
        .map(|row| {
            (0..n)
                .map(|t| row.iter().zip(x).map(|(w, xi)| w * xi[t]).sum())
                .collect()
        })
        .collect()
}

/// A causal dilated convolution over whole signals, silent before the start.
fn conv(
    w: &[Vec<Vec<f64>>],
    bias: Option<&[f64]>,
    dilation: usize,
    x: &[Vec<f64>],
) -> Vec<Vec<f64>> {
    let n = x[0].len();
    w.iter()
        .enumerate()
        .map(|(o, per_input)| {
            (0..n)
                .map(|t| {
                    let mut s = bias.map_or(0.0, |b| b[o]);
                    for (xi, taps) in x.iter().zip(per_input) {
                        let k = taps.len();
                        for (tap, w) in taps.iter().enumerate() {
                            let delay = dilation * (k - 1 - tap);
                            if t >= delay {
                                s += w * xi[t - delay];
                            }
                        }
                    }
                    s
                })
                .collect()
        })
        .collect()
}

/// The whole WaveNet over the whole signal, starting from silence.
pub fn reference_wavenet(arrays: &[ArraySpec], weights: &[f32], input: &[f32]) -> Vec<f32> {
    let n = input.len();
    let cond: Vec<f64> = input.iter().map(|&x| f64::from(x)).collect();
    let mut r = Reader { w: weights, pos: 0 };
    let mut layer_in = vec![cond.clone()];
    let mut head: Option<Vec<Vec<f64>>> = None;

    for a in arrays {
        let (ch, b) = (a.channels, a.bottleneck());
        let rechannel = r.matrix(ch, layer_in.len());
        let mut x = mat_mul(&rechannel, &layer_in);
        let mut acc = head
            .take()
            .unwrap_or_else(|| vec![vec![0.0; n]; a.head_inputs()]);
        assert_eq!(acc.len(), a.head_inputs());

        for (l, &d) in a.dilations.iter().enumerate() {
            let z_rows = a.z_rows(l);
            let w = r.conv(z_rows, ch, a.kernel(l));
            let bias = r.vec(z_rows);
            let mixin = r.vec(z_rows);
            let layer1x1 = a.layer1x1.then(|| (r.matrix(ch, b), r.vec(ch)));
            let head1x1 = a.head1x1.map(|h| (r.matrix(h, b), r.vec(h)));

            let mut z = conv(&w, Some(&bias), d, &x);
            for (row, m) in z.iter_mut().zip(&mixin) {
                for (v, c) in row.iter_mut().zip(&cond) {
                    *v += m * c;
                }
            }
            let (mode, secondary) = a.gating(l);
            let act = a.activation(l);
            let activated: Vec<Vec<f64>> = (0..b)
                .map(|c| {
                    (0..n)
                        .map(|t| {
                            let top = z[c][t];
                            let v = activate(&act, c, top);
                            match mode.as_str() {
                                "none" => v,
                                "gated" => v * activate(&secondary, c, z[b + c][t]),
                                "blended" => {
                                    let alpha = activate(&secondary, c, z[b + c][t]);
                                    alpha * v + (1.0 - alpha) * top
                                }
                                m => panic!("unknown gating {m}"),
                            }
                        })
                        .collect()
                })
                .collect();

            let head_term = match &head1x1 {
                Some((w, bias)) => {
                    let mut h = mat_mul(w, &activated);
                    for (row, b) in h.iter_mut().zip(bias) {
                        row.iter_mut().for_each(|v| *v += b);
                    }
                    h
                }
                None => activated.clone(),
            };
            for (acc_row, term) in acc.iter_mut().zip(&head_term) {
                for (v, t) in acc_row.iter_mut().zip(term) {
                    *v += t;
                }
            }
            if let Some((w, bias)) = &layer1x1 {
                let mixed = mat_mul(w, &activated);
                for c in 0..ch {
                    for t in 0..n {
                        x[c][t] += bias[c] + mixed[c][t];
                    }
                }
            }
        }

        let hw = r.conv(a.head_size, a.head_inputs(), a.head_kernel_size);
        let hb = a.head_bias.then(|| r.vec(a.head_size));
        head = Some(conv(&hw, hb.as_deref(), a.head_dilation, &acc));
        layer_in = x;
    }
    let scale = r.next();
    assert_eq!(r.pos, weights.len(), "reference did not read every weight");
    head.unwrap()[0]
        .iter()
        .map(|v| (scale * v) as f32)
        .collect()
}

pub fn lstm_weight_count(hidden: usize, layers: usize) -> usize {
    let cell = |input: usize| 4 * hidden * (input + hidden) + 4 * hidden + 2 * hidden;
    cell(1) + (layers - 1) * cell(hidden) + hidden + 1
}

pub fn lstm_json(hidden: usize, layers: usize, weights: &[f32], extra: Value) -> String {
    let config = json!({ "input_size": 1, "hidden_size": hidden, "num_layers": layers });
    nam_json("LSTM", config, weights, extra)
}

/// The LSTM over the whole signal, starting from its trained initial state.
pub fn reference_lstm(hidden: usize, layers: usize, weights: &[f32], input: &[f32]) -> Vec<f32> {
    let mut r = Reader { w: weights, pos: 0 };
    struct Cell {
        w: Vec<Vec<f64>>,
        b: Vec<f64>,
        h: Vec<f64>,
        c: Vec<f64>,
    }
    let mut cells: Vec<Cell> = (0..layers)
        .map(|l| {
            let inputs = if l == 0 { 1 } else { hidden };
            Cell {
                w: r.matrix(4 * hidden, inputs + hidden),
                b: (0..4 * hidden).map(|_| r.next()).collect(),
                h: (0..hidden).map(|_| r.next()).collect(),
                c: (0..hidden).map(|_| r.next()).collect(),
            }
        })
        .collect();
    let head: Vec<f64> = (0..hidden).map(|_| r.next()).collect();
    let head_bias = r.next();
    assert_eq!(r.pos, weights.len());

    input
        .iter()
        .map(|&x| {
            let mut v = vec![f64::from(x)];
            for cell in &mut cells {
                let xh: Vec<f64> = v.iter().chain(&cell.h).copied().collect();
                let g: Vec<f64> = cell
                    .w
                    .iter()
                    .zip(&cell.b)
                    .map(|(row, b)| b + row.iter().zip(&xh).map(|(w, x)| w * x).sum::<f64>())
                    .collect();
                for j in 0..hidden {
                    let (i, f, gg, o) = (g[j], g[hidden + j], g[2 * hidden + j], g[3 * hidden + j]);
                    cell.c[j] = sigmoid(f) * cell.c[j] + sigmoid(i) * gg.tanh();
                    cell.h[j] = sigmoid(o) * cell.c[j].tanh();
                }
                v = cell.h.clone();
            }
            (head_bias + v.iter().zip(&head).map(|(h, w)| h * w).sum::<f64>()) as f32
        })
        .collect()
}

/// A guitar-like test signal: decaying plucks with harmonics, peaking near ±0.8.
pub fn pluck_signal(n: usize, sample_rate: f32) -> Vec<f32> {
    (0..n)
        .map(|i| {
            let t = (i % 4800) as f32 / sample_rate;
            let f = 110.0 * (1 + (i / 4800) % 3) as f32;
            let env = (-t * 8.0).exp();
            let p = std::f32::consts::TAU * f * t;
            0.8 * env * (0.7 * p.sin() + 0.2 * (2.0 * p).sin() + 0.1 * (3.0 * p).sin())
        })
        .collect()
}
