//! The WaveNet architecture: layer arrays of dilated convolutions with a shared "head".
//!
//! Follows the NAM trainer's PyTorch model and the reference C++ core (NeuralAmpModelerCore
//! 0.6), computed one sample at a time. Every convolution keeps a ring buffer of its past
//! inputs, long enough for its dilated kernel; the buffers start silent.
//!
//! Per sample, for each layer array `a` (array 0 gets the input sample, array `a` the residual
//! output of array `a - 1`):
//!
//! ```text
//! x = rechannel · input
//! for each layer:
//!     z     = conv_dilated(x history) + mixin · sample     // bottleneck rows (2× when gated)
//!     z     = act(z)                                       // gated: act(top) · act2(bottom)
//!                                                          // blended: mix top and act(top)
//!     head += head1x1 · z    (or z itself)
//!     x     = x + layer1x1 · z    (or x itself)
//! head_out = head_conv(head history)                       // starts array a + 1's head
//! ```
//!
//! The output is `head_scale · head_out` of the last array. A2 models (one array of 23
//! layers, per-layer kernel sizes, Leaky ReLU, a 16-tap head convolution) are one case of this.
//!
//! Not supported (rejected with [`NamError::Config`]): grouped convolutions, FiLM, a
//! conditioning model (`condition_dsp`), a post-stack head, slimmable layer arrays.

use serde_json::{Map, Value};

use crate::NamError;
use crate::activation::Activation;
use crate::weights::{Dense, Weights, accumulate, transpose};

type Json = Map<String, Value>;

fn config_err<T>(msg: impl Into<String>) -> Result<T, NamError> {
    Err(NamError::Config(msg.into()))
}

/// A key that is absent or `null`.
fn absent(obj: &Json, key: &str) -> bool {
    obj.get(key).is_none_or(Value::is_null)
}

fn get_usize(obj: &Json, key: &str, ctx: &str) -> Result<usize, NamError> {
    obj.get(key)
        .and_then(Value::as_u64)
        .map(|v| v as usize)
        .ok_or_else(|| NamError::Config(format!("{ctx}: {key} must be a whole number")))
}

fn get_bool(obj: &Json, key: &str, ctx: &str) -> Result<bool, NamError> {
    obj.get(key)
        .and_then(Value::as_bool)
        .ok_or_else(|| NamError::Config(format!("{ctx}: {key} must be true or false")))
}

/// A value given once for all layers or as an array with one entry per layer.
fn per_layer<'a>(
    value: &'a Value,
    layers: usize,
    key: &str,
    ctx: &str,
) -> Result<Vec<&'a Value>, NamError> {
    match value {
        Value::Array(items) if items.len() == layers => Ok(items.iter().collect()),
        Value::Array(items) => config_err(format!(
            "{ctx}: {key} has {} entries for {layers} layers",
            items.len()
        )),
        single => Ok(vec![single; layers]),
    }
}

#[derive(Debug, Clone, PartialEq)]
enum Gating {
    None,
    /// `act(top) · secondary(bottom)`.
    Gated(Activation),
    /// `α · act(top) + (1 − α) · top` with `α = secondary(bottom)`.
    Blended(Activation),
}

struct LayerParams {
    kernel_size: usize,
    dilation: usize,
    activation: Activation,
    gating: Gating,
}

struct ArrayParams {
    input_size: usize,
    channels: usize,
    bottleneck: usize,
    layers: Vec<LayerParams>,
    layer1x1: bool,
    /// Output channels of the head 1×1, when it is active.
    head1x1: Option<usize>,
    head_size: usize,
    head_kernel_size: usize,
    head_dilation: usize,
    head_bias: bool,
}

const FILM_KEYS: [&str; 8] = [
    "conv_pre_film",
    "conv_post_film",
    "input_mixin_pre_film",
    "input_mixin_post_film",
    "activation_pre_film",
    "activation_post_film",
    "layer1x1_post_film",
    "head1x1_post_film",
];

impl ArrayParams {
    fn parse(obj: &Json, index: usize) -> Result<Self, NamError> {
        let ctx = format!("layer array {index}");
        let ctx = ctx.as_str();
        let input_size = get_usize(obj, "input_size", ctx)?;
        let channels = get_usize(obj, "channels", ctx)?;
        let bottleneck = match obj.get("bottleneck") {
            None => channels,
            Some(_) => get_usize(obj, "bottleneck", ctx)?,
        };
        if get_usize(obj, "condition_size", ctx)? != 1 {
            return config_err(format!("{ctx}: only a condition size of 1 is supported"));
        }

        // Features this crate does not implement (yet). Their defaults are fine.
        for key in ["groups_input", "groups_input_mixin"] {
            if obj.get(key).is_some_and(|g| g.as_u64() != Some(1)) {
                return config_err(format!(
                    "{ctx}: grouped convolutions ({key}) are not supported"
                ));
            }
        }
        for key in FILM_KEYS {
            let active = match obj.get(key) {
                None | Some(Value::Null) | Some(Value::Bool(false)) => false,
                Some(Value::Object(film)) => {
                    film.get("active").and_then(Value::as_bool) != Some(false)
                }
                Some(_) => true,
            };
            if active {
                return config_err(format!("{ctx}: FiLM ({key}) is not supported"));
            }
        }
        if let Some(Value::Object(slim)) = obj.get("slimmable") {
            if slim
                .get("method")
                .and_then(Value::as_str)
                .is_some_and(|m| !m.is_empty())
            {
                return config_err(format!("{ctx}: slimmable layer arrays are not supported"));
            }
        }

        let layer1x1 = match obj.get("layer1x1") {
            None => true,
            Some(Value::Object(l)) => {
                let active = get_bool(l, "active", ctx)?;
                if active && l.get("groups").and_then(Value::as_u64).unwrap_or(1) != 1 {
                    return config_err(format!("{ctx}: grouped layer1x1 is not supported"));
                }
                active
            }
            Some(_) => return config_err(format!("{ctx}: layer1x1 must be an object")),
        };
        let head1x1 = match obj.get("head1x1") {
            None => None,
            Some(Value::Object(h)) if get_bool(h, "active", ctx)? => {
                if h.get("groups").and_then(Value::as_u64).unwrap_or(1) != 1 {
                    return config_err(format!("{ctx}: grouped head1x1 is not supported"));
                }
                Some(get_usize(h, "out_channels", ctx)?)
            }
            Some(Value::Object(_)) => None,
            Some(_) => return config_err(format!("{ctx}: head1x1 must be an object")),
        };

        // The layer array's head: an object since format 0.6, head_size + head_bias before.
        let (head_size, head_kernel_size, head_dilation, head_bias) = match obj.get("head") {
            Some(Value::Object(h)) => (
                get_usize(h, "out_channels", ctx)?,
                get_usize(h, "kernel_size", ctx)?,
                match h.get("head_dilation") {
                    None => 1,
                    Some(_) => get_usize(h, "head_dilation", ctx)?,
                },
                get_bool(h, "bias", ctx)?,
            ),
            None | Some(Value::Null) => (
                get_usize(obj, "head_size", ctx)?,
                1,
                1,
                get_bool(obj, "head_bias", ctx)?,
            ),
            Some(_) => return config_err(format!("{ctx}: head must be an object")),
        };

        let dilations: Vec<usize> = obj
            .get("dilations")
            .and_then(Value::as_array)
            .and_then(|d| d.iter().map(|v| v.as_u64().map(|v| v as usize)).collect())
            .ok_or_else(|| NamError::Config(format!("{ctx}: dilations must be whole numbers")))?;
        let n = dilations.len();
        let kernel_sizes: Vec<usize> = match (obj.get("kernel_size"), obj.get("kernel_sizes")) {
            (Some(_), None) => vec![get_usize(obj, "kernel_size", ctx)?; n],
            (None, Some(Value::Array(ks))) if ks.len() == n => ks
                .iter()
                .map(|v| v.as_u64().map(|v| v as usize))
                .collect::<Option<_>>()
                .ok_or_else(|| {
                    NamError::Config(format!("{ctx}: kernel_sizes must be whole numbers"))
                })?,
            _ => {
                return config_err(format!(
                    "{ctx}: needs either kernel_size or kernel_sizes with one entry per layer"
                ));
            }
        };

        let activation = obj
            .get("activation")
            .ok_or_else(|| NamError::Config(format!("{ctx}: activation is missing")))?;
        let activations = per_layer(activation, n, "activation", ctx)?
            .into_iter()
            .map(Activation::from_json)
            .collect::<Result<Vec<_>, _>>()?;

        // The secondary activation of gated and blended layers defaults to a sigmoid.
        let secondary = |i: usize| -> Result<Activation, NamError> {
            match obj.get("secondary_activation") {
                None | Some(Value::Null) => Ok(Activation::Sigmoid),
                Some(Value::Array(items)) => match items.get(i) {
                    None | Some(Value::Null) => Ok(Activation::Sigmoid),
                    Some(v) => Activation::from_json(v),
                },
                Some(v) => Activation::from_json(v),
            }
        };
        let gatings: Vec<Gating> = match obj.get("gating_mode") {
            Some(mode) if !mode.is_null() => per_layer(mode, n, "gating_mode", ctx)?
                .into_iter()
                .enumerate()
                .map(|(i, m)| match m.as_str() {
                    Some("none") => Ok(Gating::None),
                    Some("gated") => secondary(i).map(Gating::Gated),
                    Some("blended") => secondary(i).map(Gating::Blended),
                    _ => config_err(format!("{ctx}: unknown gating_mode {m}")),
                })
                .collect::<Result<_, _>>()?,
            _ if obj.get("gated").and_then(Value::as_bool) == Some(true) => {
                vec![Gating::Gated(Activation::Sigmoid); n]
            }
            _ => vec![Gating::None; n],
        };

        let layers = (0..n)
            .map(|i| LayerParams {
                kernel_size: kernel_sizes[i],
                dilation: dilations[i],
                activation: activations[i].clone(),
                gating: gatings[i].clone(),
            })
            .collect();
        Ok(Self {
            input_size,
            channels,
            bottleneck,
            layers,
            layer1x1,
            head1x1,
            head_size,
            head_kernel_size,
            head_dilation,
            head_bias,
        })
    }

    /// Rows of `z` (the convolution's output).
    fn z_rows(&self, gating: &Gating) -> usize {
        match gating {
            Gating::None => self.bottleneck,
            _ => 2 * self.bottleneck,
        }
    }

    /// Size of the head accumulator.
    fn head_inputs(&self) -> usize {
        self.head1x1.unwrap_or(self.bottleneck)
    }

    fn weight_count(&self) -> usize {
        let (ch, b) = (self.channels, self.bottleneck);
        let layers: usize = self
            .layers
            .iter()
            .map(|l| {
                let z = self.z_rows(&l.gating);
                ch * z * l.kernel_size + z // dilated conv and its bias
                    + z // input mixin, no bias
                    + if self.layer1x1 { Dense::weight_count(b, ch, true) } else { 0 }
                    + self.head1x1.map_or(0, |h| Dense::weight_count(b, h, true))
            })
            .sum();
        Dense::weight_count(self.input_size, ch, false)
            + layers
            + self.head_inputs() * self.head_size * self.head_kernel_size
            + if self.head_bias { self.head_size } else { 0 }
    }

    /// Samples of past input each output depends on, minus one.
    fn receptive_field(&self) -> usize {
        self.layers
            .iter()
            .map(|l| l.dilation * (l.kernel_size - 1))
            .sum::<usize>()
            + self.head_dilation * (self.head_kernel_size - 1)
    }
}

fn validate(arrays: &[ArrayParams]) -> Result<(), NamError> {
    let Some(last) = arrays.last() else {
        return config_err("no layer arrays");
    };
    if last.head_size != 1 {
        return config_err(format!(
            "the last head size is {}, expected 1",
            last.head_size
        ));
    }
    for (i, a) in arrays.iter().enumerate() {
        let ctx = format!("layer array {i}");
        if a.channels == 0 || a.bottleneck == 0 || a.layers.is_empty() || a.head_size == 0 {
            return config_err(format!("{ctx} has no channels or layers"));
        }
        if a.head_kernel_size == 0 || a.head_dilation == 0 || a.head1x1 == Some(0) {
            return config_err(format!("{ctx} has an empty head"));
        }
        if !a.layer1x1 && a.bottleneck != a.channels {
            return config_err(format!(
                "{ctx}: without layer1x1 the bottleneck must equal the channels"
            ));
        }
        for (j, l) in a.layers.iter().enumerate() {
            if l.kernel_size == 0 || l.dilation == 0 {
                return config_err(format!(
                    "{ctx}, layer {j}: kernel size and dilation must be at least 1"
                ));
            }
            let secondary_fits = match &l.gating {
                Gating::None => true,
                Gating::Gated(s) | Gating::Blended(s) => s.fits(a.bottleneck),
            };
            if !l.activation.fits(a.bottleneck) || !secondary_fits {
                return config_err(format!(
                    "{ctx}, layer {j}: PReLU slopes do not match the channels"
                ));
            }
        }
        let input = if i == 0 { 1 } else { arrays[i - 1].channels };
        if a.input_size != input {
            return config_err(format!(
                "{ctx} has input size {}, expected {input}",
                a.input_size
            ));
        }
        if i > 0 {
            let prev = arrays[i - 1].head_size;
            if a.channels != prev || a.head_inputs() != prev {
                return config_err(format!(
                    "{ctx} does not fit the previous array's head size {prev}"
                ));
            }
        }
    }
    Ok(())
}

pub(crate) struct WaveNet {
    arrays: Vec<LayerArray>,
    head_scale: f32,
    /// `heads[a]` is the head accumulator of array `a`; the last entry holds the network's
    /// output before `head_scale`.
    heads: Vec<Vec<f32>>,
    /// Samples processed so far; indexes the ring buffers (wrapping is fine, as every ring
    /// length is a power of two).
    pos: usize,
    receptive_field: usize,
}

impl WaveNet {
    pub(crate) fn new(config: &Value, weights: &[f32]) -> Result<Self, NamError> {
        let Some(config) = config.as_object() else {
            return config_err("the WaveNet config must be an object");
        };
        if !absent(config, "head") {
            return config_err("a post-stack head network is not supported");
        }
        if !absent(config, "condition_dsp") {
            return config_err("a conditioning model (condition_dsp) is not supported");
        }
        if config
            .get("in_channels")
            .is_some_and(|c| c.as_u64() != Some(1))
        {
            return config_err("only one input channel is supported");
        }
        let params = config
            .get("layers")
            .and_then(Value::as_array)
            .ok_or_else(|| NamError::Config("layers must be an array".into()))?
            .iter()
            .enumerate()
            .map(|(i, a)| match a {
                Value::Object(obj) => ArrayParams::parse(obj, i),
                _ => config_err(format!("layer array {i} must be an object")),
            })
            .collect::<Result<Vec<_>, _>>()?;
        validate(&params)?;

        let expected = params.iter().map(ArrayParams::weight_count).sum::<usize>() + 1; // head_scale
        if weights.len() != expected {
            return Err(NamError::WeightCount {
                expected,
                found: weights.len(),
            });
        }

        let mut w = Weights::new(weights);
        let arrays: Vec<LayerArray> = params.iter().map(|p| LayerArray::read(p, &mut w)).collect();
        // The file's last weight is the head scale (the config has a copy, as the core
        // reads the weight).
        let head_scale = w.take_one();
        debug_assert!(w.is_empty());

        let mut heads: Vec<Vec<f32>> = params.iter().map(|a| vec![0.0; a.head_inputs()]).collect();
        heads.push(vec![0.0; 1]);
        Ok(Self {
            arrays,
            head_scale,
            heads,
            pos: 0,
            receptive_field: 1 + params
                .iter()
                .map(ArrayParams::receptive_field)
                .sum::<usize>(),
        })
    }

    /// How many samples of input affect one output sample.
    pub(crate) fn receptive_field(&self) -> usize {
        self.receptive_field
    }

    pub(crate) fn clear(&mut self) {
        for array in &mut self.arrays {
            array.clear();
        }
        self.pos = 0;
    }

    #[inline]
    pub(crate) fn tick(&mut self, x: f32) -> f32 {
        let condition = [x];
        self.heads[0].fill(0.0);
        for a in 0..self.arrays.len() {
            let (done, rest) = self.arrays.split_at_mut(a);
            let input: &[f32] = match done.last() {
                Some(prev) => &prev.residual,
                None => &condition,
            };
            let (head_in, head_out) = self.heads.split_at_mut(a + 1);
            rest[0].tick(
                self.pos,
                input,
                &condition,
                &mut head_in[a],
                &mut head_out[0],
            );
        }
        self.pos = self.pos.wrapping_add(1);
        self.head_scale * self.heads[self.arrays.len()][0]
    }
}

/// A causal, dilated 1-D convolution that keeps its own input history.
struct DilatedConv {
    inputs: usize,
    outputs: usize,
    kernel_size: usize,
    dilation: usize,
    /// Weights as `[tap][in][out]`; tap `kernel_size - 1` is the newest input.
    weight: Vec<f32>,
    /// Empty when the convolution has no bias.
    bias: Vec<f32>,
    /// Ring buffer of past inputs, one frame of `inputs` per slot.
    history: Vec<f32>,
    mask: usize,
}

impl DilatedConv {
    fn read(
        w: &mut Weights,
        inputs: usize,
        outputs: usize,
        kernel_size: usize,
        dilation: usize,
        bias: bool,
    ) -> Self {
        // The file stores the weights as PyTorch does: [out][in][tap].
        let raw = w.take(outputs * inputs * kernel_size);
        let mut weight = vec![0.0; raw.len()];
        for o in 0..outputs {
            for i in 0..inputs {
                for t in 0..kernel_size {
                    weight[(t * inputs + i) * outputs + o] =
                        raw[(o * inputs + i) * kernel_size + t];
                }
            }
        }
        let slots = ((kernel_size - 1) * dilation + 1).next_power_of_two();
        Self {
            inputs,
            outputs,
            kernel_size,
            dilation,
            weight,
            bias: if bias {
                w.take(outputs).to_vec()
            } else {
                Vec::new()
            },
            history: vec![0.0; slots * inputs],
            mask: slots - 1,
        }
    }

    /// Stores `x` as the input at `pos` and writes the output at `pos` to `y`.
    #[inline]
    fn tick(&mut self, pos: usize, x: &[f32], y: &mut [f32]) {
        let (n, out) = (self.inputs, self.outputs);
        let slot = (pos & self.mask) * n;
        self.history[slot..slot + n].copy_from_slice(x);
        if self.bias.is_empty() {
            y.fill(0.0);
        } else {
            y.copy_from_slice(&self.bias);
        }
        for (t, taps) in self.weight.chunks_exact(n * out).enumerate() {
            let delay = self.dilation * (self.kernel_size - 1 - t);
            let slot = (pos.wrapping_sub(delay) & self.mask) * n;
            accumulate(taps, out, &self.history[slot..slot + n], y);
        }
    }

    fn clear(&mut self) {
        self.history.fill(0.0);
    }
}

struct LayerArray {
    rechannel: Dense,
    layers: Vec<Layer>,
    head: DilatedConv,
    /// The current layer's input, then the array's output.
    residual: Vec<f32>,
    scratch: Vec<f32>,
}

impl LayerArray {
    fn read(p: &ArrayParams, w: &mut Weights) -> Self {
        let rechannel = Dense::read(w, p.input_size, p.channels, false);
        let layers = p.layers.iter().map(|l| Layer::read(p, l, w)).collect();
        let head = DilatedConv::read(
            w,
            p.head_inputs(),
            p.head_size,
            p.head_kernel_size,
            p.head_dilation,
            p.head_bias,
        );
        Self {
            rechannel,
            layers,
            head,
            residual: vec![0.0; p.channels],
            scratch: vec![0.0; p.channels],
        }
    }

    fn clear(&mut self) {
        for layer in &mut self.layers {
            layer.conv.clear();
        }
        self.head.clear();
    }

    #[inline]
    fn tick(
        &mut self,
        pos: usize,
        input: &[f32],
        condition: &[f32],
        head: &mut [f32],
        head_out: &mut [f32],
    ) {
        self.rechannel.apply(input, &mut self.residual);
        for layer in &mut self.layers {
            layer.tick(pos, &self.residual, condition, head, &mut self.scratch);
            std::mem::swap(&mut self.residual, &mut self.scratch);
        }
        self.head.tick(pos, head, head_out);
    }
}

struct Layer {
    bottleneck: usize,
    conv: DilatedConv,
    /// Input mixin weights, one per `z` row (the condition is one sample; no bias).
    mixin: Vec<f32>,
    activation: Activation,
    gating: Gating,
    layer1x1: Option<Dense>,
    head1x1: Option<Dense>,
    /// Pre-activation, then activation; `2 · bottleneck` long when gated or blended.
    z: Vec<f32>,
    /// The pre-activation top half (blended mode) or the head 1×1's output.
    scratch: Vec<f32>,
}

impl Layer {
    fn read(a: &ArrayParams, l: &LayerParams, w: &mut Weights) -> Self {
        let z = a.z_rows(&l.gating);
        let conv = DilatedConv::read(w, a.channels, z, l.kernel_size, l.dilation, true);
        let mixin = transpose(w.take(z), z, 1);
        let layer1x1 = a
            .layer1x1
            .then(|| Dense::read(w, a.bottleneck, a.channels, true));
        let head1x1 = a.head1x1.map(|h| Dense::read(w, a.bottleneck, h, true));
        Self {
            bottleneck: a.bottleneck,
            conv,
            mixin,
            activation: l.activation.clone(),
            gating: l.gating.clone(),
            layer1x1,
            head1x1,
            z: vec![0.0; z],
            scratch: vec![0.0; a.bottleneck.max(a.head1x1.unwrap_or(0))],
        }
    }

    #[inline]
    fn tick(
        &mut self,
        pos: usize,
        input: &[f32],
        condition: &[f32],
        head: &mut [f32],
        output: &mut [f32],
    ) {
        let b = self.bottleneck;
        self.conv.tick(pos, input, &mut self.z);
        accumulate(&self.mixin, self.z.len(), condition, &mut self.z);

        let (top, bottom) = self.z.split_at_mut(b);
        match &self.gating {
            Gating::None => self.activation.apply(top),
            Gating::Gated(secondary) => {
                self.activation.apply(top);
                secondary.apply(bottom);
                for (t, g) in top.iter_mut().zip(bottom.iter()) {
                    *t *= g;
                }
            }
            Gating::Blended(secondary) => {
                let pre = &mut self.scratch[..b];
                pre.copy_from_slice(top);
                self.activation.apply(top);
                secondary.apply(bottom);
                for ((t, alpha), p) in top.iter_mut().zip(bottom.iter()).zip(pre.iter()) {
                    *t = alpha * *t + (1.0 - alpha) * p;
                }
            }
        }
        let activated: &[f32] = top;

        let head_term: &[f32] = match &self.head1x1 {
            Some(h) => {
                let out = &mut self.scratch[..head.len()];
                h.apply(activated, out);
                out
            }
            None => activated,
        };
        for (h, z) in head.iter_mut().zip(head_term) {
            *h += z;
        }

        output.copy_from_slice(input);
        if let Some(l) = &self.layer1x1 {
            l.apply_add(activated, output);
        }
    }
}
