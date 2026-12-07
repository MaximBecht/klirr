//! Reading the flat weight list of a `.nam` file, blocks of multi-channel audio, and the 1×1
//! convolution (a dense layer) over a block.

/// Hands out the file's weights in order. The caller checks the total count first, so
/// [`Weights::take`] never runs out.
pub(crate) struct Weights<'a> {
    data: &'a [f32],
}

impl<'a> Weights<'a> {
    pub(crate) fn new(data: &'a [f32]) -> Self {
        Self { data }
    }

    pub(crate) fn take(&mut self, n: usize) -> &'a [f32] {
        let (head, rest) = self.data.split_at(n);
        self.data = rest;
        head
    }

    pub(crate) fn take_one(&mut self) -> f32 {
        self.take(1)[0]
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.data.is_empty()
    }
}

/// `n` frames of a multi-channel signal, channel-major: channel `c` is the `n` samples at
/// `c · stride`, in time order.
#[derive(Clone, Copy)]
pub(crate) struct Block<'a> {
    data: &'a [f32],
    stride: usize,
    n: usize,
}

impl<'a> Block<'a> {
    /// Channels stored back to back.
    pub(crate) fn new(data: &'a [f32], n: usize) -> Self {
        Self::strided(data, n, n)
    }

    pub(crate) fn strided(data: &'a [f32], stride: usize, n: usize) -> Self {
        Self { data, stride, n }
    }

    #[inline]
    pub(crate) fn row(&self, c: usize) -> &'a [f32] {
        &self.data[c * self.stride..][..self.n]
    }
}

/// A [`Block`] to write to.
pub(crate) struct BlockMut<'a> {
    data: &'a mut [f32],
    stride: usize,
    n: usize,
}

impl<'a> BlockMut<'a> {
    /// Channels stored back to back.
    pub(crate) fn new(data: &'a mut [f32], n: usize) -> Self {
        Self::strided(data, n, n)
    }

    pub(crate) fn strided(data: &'a mut [f32], stride: usize, n: usize) -> Self {
        Self { data, stride, n }
    }

    #[inline]
    pub(crate) fn row(&mut self, c: usize) -> &mut [f32] {
        &mut self.data[c * self.stride..][..self.n]
    }
}

/// `y += a·x`.
#[inline]
pub(crate) fn axpy(a: f32, x: &[f32], y: &mut [f32]) {
    for (y, &x) in y.iter_mut().zip(x) {
        *y += a * x;
    }
}

/// `y += x`.
#[inline]
pub(crate) fn add(x: &[f32], y: &mut [f32]) {
    for (y, &x) in y.iter_mut().zip(x) {
        *y += x;
    }
}

/// `y = W·x + b`: a 1×1 convolution, i.e. a dense layer applied to each frame of a block.
#[derive(Clone)]
pub(crate) struct Dense {
    inputs: usize,
    outputs: usize,
    /// `[out][in]`, as the file stores it (PyTorch's layout).
    weight: Vec<f32>,
    /// Empty when the layer has no bias.
    bias: Vec<f32>,
}

impl Dense {
    pub(crate) fn weight_count(inputs: usize, outputs: usize, bias: bool) -> usize {
        inputs * outputs + if bias { outputs } else { 0 }
    }

    pub(crate) fn read(w: &mut Weights, inputs: usize, outputs: usize, bias: bool) -> Self {
        Self {
            inputs,
            outputs,
            weight: w.take(inputs * outputs).to_vec(),
            bias: if bias {
                w.take(outputs).to_vec()
            } else {
                Vec::new()
            },
        }
    }

    pub(crate) fn outputs(&self) -> usize {
        self.outputs
    }

    /// `y = W·x + b`.
    #[inline]
    pub(crate) fn apply(&self, x: Block, y: &mut BlockMut) {
        for o in 0..self.outputs {
            let y_o = y.row(o);
            y_o.fill(self.bias.get(o).copied().unwrap_or(0.0));
            self.accumulate_row(o, x, y_o);
        }
    }

    /// `y += W·x + b`.
    #[inline]
    pub(crate) fn apply_add(&self, x: Block, y: &mut BlockMut) {
        for o in 0..self.outputs {
            let y_o = y.row(o);
            if let Some(&b) = self.bias.get(o) {
                y_o.iter_mut().for_each(|y| *y += b);
            }
            self.accumulate_row(o, x, y_o);
        }
    }

    /// Output row `o` of `y += W·x`.
    #[inline]
    fn accumulate_row(&self, o: usize, x: Block, y_o: &mut [f32]) {
        let row = &self.weight[o * self.inputs..][..self.inputs];
        for (i, &w) in row.iter().enumerate() {
            axpy(w, x.row(i), y_o);
        }
    }
}
