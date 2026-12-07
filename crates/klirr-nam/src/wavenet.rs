//! The WaveNet architecture: layer arrays of dilated convolutions with a shared "head".
//!
//! Follows the NAM trainer's PyTorch model and the reference C++ core (NeuralAmpModelerCore
//! 0.6). Audio runs through in blocks of up to `BLOCK` samples, with every signal stored
//! channel by channel, so that each convolution tap is one long loop over the block that
//! vectorises. Every convolution's input keeps the history its dilated kernel reads; the
//! histories start silent. Each output sample is computed in the same order whatever the
//! block size, so the output does not depend on how the host splits the audio.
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
use crate::weights::{Block, BlockMut, Dense, Weights, add, axpy};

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

/// Most samples one pass through the network handles; longer buffers are split.
const BLOCK: usize = 64;

#[derive(Clone)]
pub(crate) struct WaveNet {
    arrays: Vec<LayerArray>,
    head_scale: f32,
    /// The current block's input samples, which every layer mixes in.
    condition: Vec<f32>,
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

        Ok(Self {
            arrays,
            head_scale,
            condition: vec![0.0; BLOCK],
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

    /// Appends the state (every history) to `state`.
    pub(crate) fn save(&self, state: &mut Vec<f32>) {
        for array in &self.arrays {
            for layer in &array.layers {
                layer.input.save(state);
            }
            array.head.save(state);
        }
    }

    /// Goes back to a saved state.
    pub(crate) fn restore(&mut self, mut state: &[f32]) {
        for array in &mut self.arrays {
            for layer in &mut array.layers {
                state = layer.input.restore(state);
            }
            state = array.head.restore(state);
        }
        debug_assert!(state.is_empty());
    }

    /// Runs `samples` samples of silence through the network.
    pub(crate) fn prewarm(&mut self, samples: usize) {
        let mut left = samples;
        while left > 0 {
            let n = left.min(BLOCK);
            self.condition[..n].fill(0.0);
            self.process_block(n);
            left -= n;
        }
    }

    /// Processes `buffer` in place; its samples must be finite.
    pub(crate) fn process(&mut self, buffer: &mut [f32]) {
        for chunk in buffer.chunks_mut(BLOCK) {
            let n = chunk.len();
            self.condition[..n].copy_from_slice(chunk);
            let scale = self.head_scale;
            let out = self.process_block(n);
            for (y, &h) in chunk.iter_mut().zip(out) {
                *y = scale * h;
            }
        }
    }

    /// Runs the first `n` samples of `condition` through the network and returns the last
    /// head's output, before `head_scale`.
    fn process_block(&mut self, n: usize) -> &[f32] {
        let condition = &self.condition[..n];
        for a in 0..self.arrays.len() {
            let (done, rest) = self.arrays.split_at_mut(a);
            let (input, head) = match done.last() {
                Some(prev) => (
                    Block::new(&prev.output, n),
                    Some(Block::new(&prev.head_out, n)),
                ),
                None => (Block::new(condition, n), None),
            };
            rest[0].process(n, condition, input, head);
        }
        let last = self.arrays.last().expect("validated: at least one array");
        &last.head_out[..n]
    }
}

/// The current block of a multi-channel signal and the samples before it that dilated
/// convolutions read. Channel-major, so that one tap over a whole block reads one slice: each
/// channel is a run of `len` samples in time order, the current block starting at `pos`.
/// When the run is nearly full, its last `span` samples move back to the start.
#[derive(Clone)]
struct History {
    /// Past samples kept before the current block.
    span: usize,
    /// Samples per channel.
    len: usize,
    data: Vec<f32>,
    pos: usize,
}

impl History {
    fn new(channels: usize, span: usize) -> Self {
        // Room for several blocks after the span, so that moving it back is rare.
        let len = span + 4 * span.max(BLOCK);
        Self {
            span,
            len,
            data: vec![0.0; channels * len],
            pos: span,
        }
    }

    fn channels(&self) -> usize {
        self.data.len() / self.len
    }

    /// The current block of `n` samples, delayed by `delay` (at most `span`) samples.
    #[inline]
    fn block(&self, delay: usize, n: usize) -> Block<'_> {
        Block::strided(&self.data[self.pos - delay..], self.len, n)
    }

    /// The current block of `n` samples, to write.
    #[inline]
    fn block_mut(&mut self, n: usize) -> BlockMut<'_> {
        BlockMut::strided(&mut self.data[self.pos..], self.len, n)
    }

    /// Makes the `n` samples after the current block current.
    fn advance(&mut self, n: usize) {
        self.pos += n;
        if self.pos + BLOCK > self.len {
            for c in 0..self.channels() {
                let start = c * self.len;
                self.data
                    .copy_within(start + self.pos - self.span..start + self.pos, start);
            }
            self.pos = self.span;
        }
    }

    /// Appends the past samples the next block reads to `state`.
    fn save(&self, state: &mut Vec<f32>) {
        for channel in self.data.chunks_exact(self.len) {
            state.extend_from_slice(&channel[self.pos - self.span..self.pos]);
        }
    }

    /// Takes the past samples from the start of a saved state; returns the rest of it.
    fn restore<'a>(&mut self, state: &'a [f32]) -> &'a [f32] {
        let (own, rest) = state.split_at(self.channels() * self.span);
        for c in 0..self.channels() {
            self.data[c * self.len..][..self.span]
                .copy_from_slice(&own[c * self.span..][..self.span]);
        }
        self.pos = self.span;
        rest
    }
}

/// A causal, dilated 1-D convolution.
#[derive(Clone)]
struct DilatedConv {
    inputs: usize,
    outputs: usize,
    kernel_size: usize,
    dilation: usize,
    /// `[out][in][tap]`, as the file stores it (PyTorch's layout); tap `kernel_size - 1` is
    /// the newest input.
    weight: Vec<f32>,
    /// Empty when the convolution has no bias.
    bias: Vec<f32>,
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
        Self {
            inputs,
            outputs,
            kernel_size,
            dilation,
            weight: w.take(outputs * inputs * kernel_size).to_vec(),
            bias: if bias {
                w.take(outputs).to_vec()
            } else {
                Vec::new()
            },
        }
    }

    /// Past samples of input the convolution reads.
    fn span(&self) -> usize {
        self.dilation * (self.kernel_size - 1)
    }

    /// Writes the output for the current block of `x` (`n` samples) to `y`, channels back to
    /// back.
    #[inline]
    fn apply(&self, x: &History, n: usize, y: &mut [f32]) {
        let k = self.kernel_size;
        let rows = y[..self.outputs * n].chunks_exact_mut(n);
        for ((o, y_o), w_o) in rows
            .enumerate()
            .zip(self.weight.chunks_exact(self.inputs * k))
        {
            y_o.fill(self.bias.get(o).copied().unwrap_or(0.0));
            for (t, w_t) in (0..k).rev().zip(0..k) {
                // Tap `w_t` reads the input `t` dilations back.
                let past = x.block(t * self.dilation, n);
                for (i, w_oi) in w_o.chunks_exact(k).enumerate() {
                    axpy(w_oi[w_t], past.row(i), y_o);
                }
            }
        }
    }
}

#[derive(Clone)]
struct LayerArray {
    rechannel: Dense,
    layers: Vec<Layer>,
    /// The head accumulator, which every layer adds to, with the history the head
    /// convolution reads.
    head: History,
    head_conv: DilatedConv,
    /// This block's residual output (the next array's input), channels back to back.
    output: Vec<f32>,
    /// This block's head output, channels back to back.
    head_out: Vec<f32>,
}

impl LayerArray {
    fn read(p: &ArrayParams, w: &mut Weights) -> Self {
        let rechannel = Dense::read(w, p.input_size, p.channels, false);
        let layers = p.layers.iter().map(|l| Layer::read(p, l, w)).collect();
        let head_conv = DilatedConv::read(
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
            head: History::new(p.head_inputs(), head_conv.span()),
            head_conv,
            output: vec![0.0; p.channels * BLOCK],
            head_out: vec![0.0; p.head_size * BLOCK],
        }
    }

    /// Processes `n` samples. `head_in` is the previous array's head output, which this
    /// array's head accumulator starts from (zero for the first array).
    #[inline]
    fn process(&mut self, n: usize, condition: &[f32], input: Block, head_in: Option<Block>) {
        self.rechannel
            .apply(input, &mut self.layers[0].input.block_mut(n));
        let mut head = self.head.block_mut(n);
        for c in 0..self.head_conv.inputs {
            match head_in {
                Some(h) => head.row(c).copy_from_slice(h.row(c)),
                None => head.row(c).fill(0.0),
            }
        }

        for l in 0..self.layers.len() {
            let (done, rest) = self.layers.split_at_mut(l + 1);
            let mut output = match rest.first_mut() {
                Some(next) => next.input.block_mut(n),
                None => BlockMut::new(&mut self.output, n),
            };
            done[l].process(n, condition, &mut self.head, &mut output);
        }

        let head_size = self.head_conv.outputs;
        self.head_conv
            .apply(&self.head, n, &mut self.head_out[..head_size * n]);

        for layer in &mut self.layers {
            layer.input.advance(n);
        }
        self.head.advance(n);
    }
}

#[derive(Clone)]
struct Layer {
    bottleneck: usize,
    /// This layer's input, with the history its dilated convolution reads.
    input: History,
    conv: DilatedConv,
    /// Input mixin weights, one per `z` row (the condition is one channel; no bias).
    mixin: Vec<f32>,
    activation: Activation,
    gating: Gating,
    layer1x1: Option<Dense>,
    head1x1: Option<Dense>,
    /// Pre-activation, then activation, channels back to back; `2 · bottleneck` rows when
    /// gated or blended.
    z: Vec<f32>,
    /// The pre-activation top half (blended mode) or the head 1×1's output.
    scratch: Vec<f32>,
}

impl Layer {
    fn read(a: &ArrayParams, l: &LayerParams, w: &mut Weights) -> Self {
        let z = a.z_rows(&l.gating);
        let conv = DilatedConv::read(w, a.channels, z, l.kernel_size, l.dilation, true);
        let mixin = w.take(z).to_vec();
        let layer1x1 = a
            .layer1x1
            .then(|| Dense::read(w, a.bottleneck, a.channels, true));
        let head1x1 = a.head1x1.map(|h| Dense::read(w, a.bottleneck, h, true));
        Self {
            bottleneck: a.bottleneck,
            input: History::new(a.channels, conv.span()),
            conv,
            mixin,
            activation: l.activation.clone(),
            gating: l.gating.clone(),
            layer1x1,
            head1x1,
            z: vec![0.0; z * BLOCK],
            scratch: vec![0.0; a.bottleneck.max(a.head1x1.unwrap_or(0)) * BLOCK],
        }
    }

    /// Processes the current block of `input` (`n` samples): adds to the current block of
    /// `head` and writes the residual to `output`.
    #[inline]
    fn process(&mut self, n: usize, condition: &[f32], head: &mut History, output: &mut BlockMut) {
        let b = self.bottleneck;
        let z = &mut self.z[..self.mixin.len() * n];
        self.conv.apply(&self.input, n, z);
        for (z_o, &m) in z.chunks_exact_mut(n).zip(&self.mixin) {
            axpy(m, condition, z_o);
        }

        let (top, bottom) = z.split_at_mut(b * n);
        match &self.gating {
            Gating::None => self.activation.apply_rows(top, n),
            Gating::Gated(secondary) => {
                self.activation.apply_rows(top, n);
                secondary.apply_rows(bottom, n);
                for (t, g) in top.iter_mut().zip(bottom.iter()) {
                    *t *= g;
                }
            }
            Gating::Blended(secondary) => {
                let pre = &mut self.scratch[..b * n];
                pre.copy_from_slice(top);
                self.activation.apply_rows(top, n);
                secondary.apply_rows(bottom, n);
                for ((t, alpha), p) in top.iter_mut().zip(bottom.iter()).zip(pre.iter()) {
                    *t = alpha * *t + (1.0 - alpha) * p;
                }
            }
        }
        let activated = Block::new(top, n);

        let mut head = head.block_mut(n);
        match &self.head1x1 {
            Some(h) => {
                let rows = h.outputs();
                let out = &mut self.scratch[..rows * n];
                h.apply(activated, &mut BlockMut::new(out, n));
                for (c, term) in out.chunks_exact(n).enumerate() {
                    add(term, head.row(c));
                }
            }
            None => {
                for c in 0..b {
                    add(activated.row(c), head.row(c));
                }
            }
        }

        let residual = self.input.block(0, n);
        for c in 0..self.conv.inputs {
            output.row(c).copy_from_slice(residual.row(c));
        }
        if let Some(l) = &self.layer1x1 {
            l.apply_add(activated, output);
        }
    }
}
