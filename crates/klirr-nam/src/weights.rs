//! Reading the flat weight list of a `.nam` file, and the 1×1 convolution (a dense layer).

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

/// `y = W·x + b`: a 1×1 convolution, i.e. a dense layer applied to one frame.
///
/// The file stores `W` as `[out][in]` (PyTorch's layout); it is kept here as `[in][out]` so
/// the inner loop runs over contiguous outputs and vectorises.
pub(crate) struct Dense {
    outputs: usize,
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
            outputs,
            weight: transpose(w.take(inputs * outputs), outputs, inputs),
            bias: if bias {
                w.take(outputs).to_vec()
            } else {
                Vec::new()
            },
        }
    }

    /// `y = W·x + b`.
    #[inline]
    pub(crate) fn apply(&self, x: &[f32], y: &mut [f32]) {
        if self.bias.is_empty() {
            y.fill(0.0);
        } else {
            y.copy_from_slice(&self.bias);
        }
        accumulate(&self.weight, self.outputs, x, y);
    }

    /// `y += W·x + b`.
    #[inline]
    pub(crate) fn apply_add(&self, x: &[f32], y: &mut [f32]) {
        for (y, b) in y.iter_mut().zip(&self.bias) {
            *y += b;
        }
        accumulate(&self.weight, self.outputs, x, y);
    }
}

/// `y += W·x` with `W` stored as `[in][out]`.
#[inline]
pub(crate) fn accumulate(weight: &[f32], outputs: usize, x: &[f32], y: &mut [f32]) {
    let y = &mut y[..outputs];
    for (&xi, row) in x.iter().zip(weight.chunks_exact(outputs)) {
        for (y, &w) in y.iter_mut().zip(row) {
            *y += xi * w;
        }
    }
}

/// Turns a row-major `rows × cols` matrix into a row-major `cols × rows` one.
pub(crate) fn transpose(m: &[f32], rows: usize, cols: usize) -> Vec<f32> {
    let mut t = vec![0.0; rows * cols];
    for r in 0..rows {
        for c in 0..cols {
            t[c * rows + r] = m[r * cols + c];
        }
    }
    t
}
