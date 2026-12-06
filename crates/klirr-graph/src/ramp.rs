//! A linear ramp, advanced one sample at a time.

/// A value moving linearly to its target over a fixed time.
///
/// It is ticked per sample, so the values it produces do not depend on how the host splits
/// audio into blocks, and it lands exactly on its target.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Ramp {
    value: f32,
    target: f32,
    step: f32,
    left: u32,
    /// Samples for a full 0 → 1 move.
    length: u32,
}

impl Ramp {
    /// A ramp settled at `value`, taking `ms` for a full 0 → 1 move.
    pub(crate) fn new(value: f32, ms: f32, sample_rate: f32) -> Self {
        Self {
            value,
            target: value,
            step: 0.0,
            left: 0,
            length: ((ms / 1000.0 * sample_rate).round() as u32).max(1),
        }
    }

    /// Starts moving to `target` (0 – 1) from wherever it is.
    pub(crate) fn set_target(&mut self, target: f32) {
        if target == self.target {
            return;
        }
        self.target = target;
        let distance = (target - self.value).abs();
        self.left = ((distance * self.length as f32).ceil() as u32).max(1);
        self.step = (target - self.value) / self.left as f32;
    }

    /// Jumps to the target.
    pub(crate) fn settle(&mut self) {
        self.value = self.target;
        self.left = 0;
    }

    /// Advances one sample and returns the new value.
    #[inline]
    pub(crate) fn tick(&mut self) -> f32 {
        if self.left > 0 {
            self.left -= 1;
            self.value = if self.left == 0 {
                self.target
            } else {
                self.value + self.step
            };
        }
        self.value
    }

    pub(crate) fn value(&self) -> f32 {
        self.value
    }

    pub(crate) fn target(&self) -> f32 {
        self.target
    }

    /// Samples until the target is reached.
    pub(crate) fn left(&self) -> usize {
        self.left as usize
    }

    pub(crate) fn is_settled(&self) -> bool {
        self.left == 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lands_on_target_in_time() {
        let mut r = Ramp::new(1.0, 5.0, 48_000.0);
        r.set_target(0.0);
        assert_eq!(r.left(), 240);
        let mut last = 1.0;
        for _ in 0..240 {
            let v = r.tick();
            assert!(v < last);
            last = v;
        }
        assert_eq!(r.value(), 0.0);
        assert!(r.is_settled());
        r.set_target(1.0);
        r.tick();
        r.set_target(0.0); // turns around from where it is
        assert_eq!(r.left(), 1);
        assert_eq!(r.tick(), 0.0);
    }
}
