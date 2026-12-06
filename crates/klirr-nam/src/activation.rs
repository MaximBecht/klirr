//! Activation functions, applied to a whole frame at once so the loops vectorise.

use serde_json::Value;

use crate::NamError;

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Activation {
    Tanh,
    /// The NAM core's cheap tanh approximation (a model asks for it by name).
    FastTanh,
    Hardtanh,
    LeakyHardtanh {
        min_val: f32,
        max_val: f32,
        min_slope: f32,
        max_slope: f32,
    },
    Relu,
    LeakyRelu(f32),
    /// One negative slope per channel (repeated when shorter than the frame).
    Prelu(Vec<f32>),
    Sigmoid,
    Silu,
    Hardswish,
    Softsign,
}

/// PyTorch's default `negative_slope` for `LeakyReLU` and `PReLU`.
const DEFAULT_SLOPE: f32 = 0.01;

impl Activation {
    /// Parses an activation as `.nam` files write it: a name (`"Tanh"`) or, since format 0.6,
    /// an object with a `type` and optional parameters (`{"type": "LeakyReLU",
    /// "negative_slope": 0.01}`).
    pub(crate) fn from_json(value: &Value) -> Result<Self, NamError> {
        let err = |msg: String| NamError::Config(msg);
        let (name, params) = match value {
            Value::String(name) => (name.as_str(), None),
            Value::Object(map) => (
                map.get("type")
                    .and_then(Value::as_str)
                    .ok_or_else(|| err(format!("activation without a type: {value}")))?,
                Some(map),
            ),
            _ => return Err(err(format!("invalid activation {value}"))),
        };
        let number = |key: &str, default: f32| -> Result<f32, NamError> {
            match params.and_then(|p| p.get(key)) {
                None | Some(Value::Null) => Ok(default),
                Some(v) => v
                    .as_f64()
                    .map(|v| v as f32)
                    .ok_or_else(|| err(format!("activation parameter {key} is not a number"))),
            }
        };
        Ok(match name {
            "Tanh" => Self::Tanh,
            "Fasttanh" => Self::FastTanh,
            "Hardtanh" => Self::Hardtanh,
            "LeakyHardtanh" | "LeakyHardTanh" => Self::LeakyHardtanh {
                min_val: number("min_val", -1.0)?,
                max_val: number("max_val", 1.0)?,
                min_slope: number("min_slope", DEFAULT_SLOPE)?,
                max_slope: number("max_slope", DEFAULT_SLOPE)?,
            },
            "ReLU" => Self::Relu,
            "LeakyReLU" => Self::LeakyRelu(number("negative_slope", DEFAULT_SLOPE)?),
            "PReLU" => match params.and_then(|p| p.get("negative_slopes")) {
                Some(slopes) => {
                    let slopes: Vec<f32> = slopes
                        .as_array()
                        .filter(|s| !s.is_empty())
                        .and_then(|s| s.iter().map(|v| v.as_f64().map(|v| v as f32)).collect())
                        .ok_or_else(|| err("PReLU negative_slopes must be numbers".into()))?;
                    Self::Prelu(slopes)
                }
                None => Self::Prelu(vec![number("negative_slope", DEFAULT_SLOPE)?]),
            },
            "Sigmoid" => Self::Sigmoid,
            "SiLU" => Self::Silu,
            "Hardswish" => Self::Hardswish,
            "Softsign" => Self::Softsign,
            other => return Err(err(format!("unsupported activation {other:?}"))),
        })
    }

    /// Whether the activation works on a frame of `channels` values.
    pub(crate) fn fits(&self, channels: usize) -> bool {
        match self {
            Self::Prelu(slopes) => slopes.len() == 1 || slopes.len() == channels,
            _ => true,
        }
    }

    /// Applies the activation to channels stored back to back, `n` values each (channel `c`
    /// is `xs[c * n..][..n]`).
    #[inline]
    pub(crate) fn apply_rows(&self, xs: &mut [f32], n: usize) {
        match self {
            Self::Prelu(slopes) => {
                for (row, &slope) in xs.chunks_exact_mut(n).zip(slopes.iter().cycle()) {
                    for x in row {
                        if *x <= 0.0 {
                            *x *= slope;
                        }
                    }
                }
            }
            _ => self.apply(xs),
        }
    }

    /// Applies the activation to every value; PReLU uses its first slope.
    #[inline]
    fn apply(&self, xs: &mut [f32]) {
        match self {
            Self::Tanh => xs.iter_mut().for_each(|x| *x = tanh(*x)),
            Self::FastTanh => xs.iter_mut().for_each(|x| *x = fast_tanh(*x)),
            Self::Hardtanh => xs.iter_mut().for_each(|x| *x = x.clamp(-1.0, 1.0)),
            &Self::LeakyHardtanh {
                min_val,
                max_val,
                min_slope,
                max_slope,
            } => xs.iter_mut().for_each(|x| {
                *x = if *x < min_val {
                    (*x - min_val) * min_slope + min_val
                } else if *x > max_val {
                    (*x - max_val) * max_slope + max_val
                } else {
                    *x
                }
            }),
            Self::Relu => xs.iter_mut().for_each(|x| *x = x.max(0.0)),
            &Self::LeakyRelu(slope) => xs
                .iter_mut()
                .for_each(|x| *x = if *x > 0.0 { *x } else { slope * *x }),
            Self::Prelu(slopes) => {
                let slope = slopes[0];
                xs.iter_mut().for_each(|x| {
                    if *x <= 0.0 {
                        *x *= slope;
                    }
                });
            }
            Self::Sigmoid => xs.iter_mut().for_each(|x| *x = sigmoid(*x)),
            Self::Silu => xs.iter_mut().for_each(|x| *x *= sigmoid(*x)),
            Self::Hardswish => xs
                .iter_mut()
                .for_each(|x| *x = *x * (*x + 3.0).clamp(0.0, 6.0) / 6.0),
            Self::Softsign => xs.iter_mut().for_each(|x| *x /= 1.0 + x.abs()),
        }
    }
}

/// `tanh` to within a few ULP, branch-free so it vectorises (a rational 13/6 approximation on
/// [-7.9, 7.9], where `tanh` rounds to ±1 in `f32` outside).
#[inline]
pub(crate) fn tanh(x: f32) -> f32 {
    const A1: f32 = 4.893_524_6e-3;
    const A3: f32 = 6.372_619_3e-4;
    const A5: f32 = 1.485_722_4e-5;
    const A7: f32 = 5.122_297e-8;
    const A9: f32 = -8.604_672e-11;
    const A11: f32 = 2.000_188e-13;
    const A13: f32 = -2.760_768_5e-16;
    const B0: f32 = 4.893_525e-3;
    const B2: f32 = 2.268_434_6e-3;
    const B4: f32 = 1.185_347_1e-4;
    const B6: f32 = 1.198_258_4e-6;
    let x = x.clamp(-7.905_311, 7.905_311);
    let x2 = x * x;
    let p = ((((((A13 * x2 + A11) * x2 + A9) * x2 + A7) * x2 + A5) * x2 + A3) * x2 + A1) * x;
    let q = ((B6 * x2 + B4) * x2 + B2) * x2 + B0;
    p / q
}

/// The NAM core's `fast_tanh`.
#[inline]
pub(crate) fn fast_tanh(x: f32) -> f32 {
    let ax = x.abs();
    let x2 = x * x;
    x * (2.455_507_5 + 2.455_507_5 * ax + (0.893_229_85 + 0.821_226_7 * ax) * x2)
        / (2.445_066_3 + (2.445_066_3 + x2) * (x + 0.814_642_7 * x * ax).abs())
}

#[inline]
pub(crate) fn sigmoid(x: f32) -> f32 {
    1.0 / (1.0 + (-x).exp())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn tanh_is_accurate() {
        let mut worst = 0.0_f64;
        for i in -200_000..=200_000 {
            let x = i as f32 * 1e-4;
            let err = (f64::from(tanh(x)) - f64::from(x).tanh()).abs();
            worst = worst.max(err);
        }
        assert!(worst < 5e-7, "worst error {worst}");
        assert_eq!(tanh(50.0), 1.0);
        assert_eq!(tanh(-50.0), -1.0);
        assert_eq!(tanh(0.0), 0.0);
    }

    #[test]
    fn fast_tanh_is_close() {
        for i in -1000..=1000 {
            let x = i as f32 * 0.01;
            assert!((fast_tanh(x) - x.tanh()).abs() < 3e-3, "x = {x}");
        }
    }

    #[test]
    fn parsing() {
        let parse = |v| Activation::from_json(&v);
        assert_eq!(parse(json!("Tanh")), Ok(Activation::Tanh));
        assert_eq!(parse(json!({ "type": "SiLU" })), Ok(Activation::Silu));
        assert_eq!(parse(json!("LeakyReLU")), Ok(Activation::LeakyRelu(0.01)));
        assert_eq!(
            parse(json!({ "type": "LeakyReLU", "negative_slope": 0.2 })),
            Ok(Activation::LeakyRelu(0.2))
        );
        assert_eq!(
            parse(json!({ "type": "PReLU", "negative_slopes": [0.1, 0.2] })),
            Ok(Activation::Prelu(vec![0.1, 0.2]))
        );
        assert_eq!(parse(json!("PReLU")), Ok(Activation::Prelu(vec![0.01])));
        assert!(parse(json!("Softplus")).is_err());
        assert!(parse(json!({ "negative_slope": 0.1 })).is_err());
        assert!(parse(json!(3)).is_err());
    }

    #[test]
    fn prelu_per_channel() {
        // Three channels of two values each; the two slopes repeat.
        let mut xs = [-1.0, 2.0, -1.0, -1.0, -1.0, 3.0];
        Activation::Prelu(vec![0.1, 0.2]).apply_rows(&mut xs, 2);
        assert_eq!(xs, [-0.1, 2.0, -0.2, -0.2, -0.1, 3.0]);
    }
}
