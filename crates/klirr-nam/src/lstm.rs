//! The LSTM architecture: stacked LSTM cells and a linear head.
//!
//! Follows the NAM trainer's PyTorch model (gate order input, forget, cell, output) and the
//! reference C++ core. Each layer's weights are `[W_ih | W_hh]` as one `4H × (I + H)` matrix,
//! the summed biases, then the trained initial hidden and cell state.

use serde::Deserialize;
use serde_json::Value;

use crate::NamError;
use crate::activation::{sigmoid, tanh};
use crate::weights::Weights;

#[derive(Deserialize)]
struct Config {
    input_size: usize,
    hidden_size: usize,
    num_layers: usize,
}

pub(crate) struct Lstm {
    cells: Vec<Cell>,
    head_weight: Vec<f32>,
    head_bias: f32,
}

impl Lstm {
    pub(crate) fn new(config: Value, weights: &[f32]) -> Result<Self, NamError> {
        let config: Config =
            serde_json::from_value(config).map_err(|e| NamError::Config(e.to_string()))?;
        let (h, layers) = (config.hidden_size, config.num_layers);
        if config.input_size != 1 || h == 0 || layers == 0 {
            return Err(NamError::Config(format!(
                "unsupported LSTM (input size {}, hidden size {h}, {layers} layers)",
                config.input_size
            )));
        }
        let cell_count = |input: usize| 4 * h * (input + h) + 4 * h + 2 * h;
        let expected = cell_count(config.input_size) + (layers - 1) * cell_count(h) + h + 1;
        if weights.len() != expected {
            return Err(NamError::WeightCount {
                expected,
                found: weights.len(),
            });
        }

        let mut w = Weights::new(weights);
        let cells = (0..layers)
            .map(|i| Cell::read(if i == 0 { config.input_size } else { h }, h, &mut w))
            .collect();
        let head_weight = w.take(h).to_vec();
        let head_bias = w.take_one();
        debug_assert!(w.is_empty());
        Ok(Self {
            cells,
            head_weight,
            head_bias,
        })
    }

    pub(crate) fn clear(&mut self) {
        for cell in &mut self.cells {
            cell.clear();
        }
    }

    #[inline]
    pub(crate) fn tick(&mut self, x: f32) -> f32 {
        self.cells[0].tick(&[x]);
        for i in 1..self.cells.len() {
            let (done, rest) = self.cells.split_at_mut(i);
            rest[0].tick(done[i - 1].hidden());
        }
        let last = self.cells[self.cells.len() - 1].hidden();
        self.head_bias
            + last
                .iter()
                .zip(&self.head_weight)
                .map(|(h, w)| h * w)
                .sum::<f32>()
    }
}

struct Cell {
    inputs: usize,
    /// `[W_ih | W_hh]`, row-major `4H × (I + H)`.
    weight: Vec<f32>,
    bias: Vec<f32>,
    /// `[x | h]`: this step's input, then the hidden state.
    xh: Vec<f32>,
    c: Vec<f32>,
    initial_h: Vec<f32>,
    initial_c: Vec<f32>,
    gates: Vec<f32>,
}

impl Cell {
    fn read(inputs: usize, h: usize, w: &mut Weights) -> Self {
        let weight = w.take(4 * h * (inputs + h)).to_vec();
        let bias = w.take(4 * h).to_vec();
        let initial_h = w.take(h).to_vec();
        let initial_c = w.take(h).to_vec();
        let mut cell = Self {
            inputs,
            weight,
            bias,
            xh: vec![0.0; inputs + h],
            c: vec![0.0; h],
            initial_h,
            initial_c,
            gates: vec![0.0; 4 * h],
        };
        cell.clear();
        cell
    }

    fn clear(&mut self) {
        self.xh[..self.inputs].fill(0.0);
        self.xh[self.inputs..].copy_from_slice(&self.initial_h);
        self.c.copy_from_slice(&self.initial_c);
    }

    fn hidden(&self) -> &[f32] {
        &self.xh[self.inputs..]
    }

    #[inline]
    fn tick(&mut self, x: &[f32]) {
        self.xh[..self.inputs].copy_from_slice(x);
        let n = self.xh.len();
        for ((g, b), row) in self
            .gates
            .iter_mut()
            .zip(&self.bias)
            .zip(self.weight.chunks_exact(n))
        {
            *g = b + row.iter().zip(&self.xh).map(|(w, x)| w * x).sum::<f32>();
        }
        let h = self.c.len();
        let (i, rest) = self.gates.split_at(h);
        let (f, rest) = rest.split_at(h);
        let (g, o) = rest.split_at(h);
        for (j, c) in self.c.iter_mut().enumerate() {
            *c = sigmoid(f[j]) * *c + sigmoid(i[j]) * tanh(g[j]);
        }
        for (j, hidden) in self.xh[self.inputs..].iter_mut().enumerate() {
            *hidden = sigmoid(o[j]) * tanh(self.c[j]);
        }
    }
}
