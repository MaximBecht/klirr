//! Mono and stereo buses: the audio on one port for one block.

/// A read-only bus of one or two channels.
///
/// A mono bus reports one channel, but [`Bus::channel`] gives the same samples for any
/// channel index, so a stereo processor can read a mono bus without a special case.
#[derive(Clone, Copy, Debug, Default)]
pub struct Bus<'a> {
    left: &'a [f32],
    right: &'a [f32],
    stereo: bool,
}

impl<'a> Bus<'a> {
    /// A mono bus.
    pub fn mono(samples: &'a [f32]) -> Self {
        Self {
            left: samples,
            right: samples,
            stereo: false,
        }
    }

    /// A stereo bus. Both channels must have the same length.
    pub fn stereo(left: &'a [f32], right: &'a [f32]) -> Self {
        debug_assert_eq!(left.len(), right.len());
        Self {
            left,
            right,
            stereo: true,
        }
    }

    /// 1 or 2.
    pub fn channels(&self) -> usize {
        1 + usize::from(self.stereo)
    }

    /// Samples per channel.
    pub fn frames(&self) -> usize {
        self.left.len()
    }

    /// Channel `index` (0 = left). On a mono bus every index gives the one channel.
    pub fn channel(&self, index: usize) -> &'a [f32] {
        if index == 0 { self.left } else { self.right }
    }
}

/// A writable bus of one or two channels.
#[derive(Debug, Default)]
pub struct BusMut<'a> {
    left: &'a mut [f32],
    right: &'a mut [f32],
    stereo: bool,
}

impl<'a> BusMut<'a> {
    /// A mono bus.
    pub fn mono(samples: &'a mut [f32]) -> Self {
        Self {
            left: samples,
            right: &mut [],
            stereo: false,
        }
    }

    /// A stereo bus. Both channels must have the same length.
    pub fn stereo(left: &'a mut [f32], right: &'a mut [f32]) -> Self {
        debug_assert_eq!(left.len(), right.len());
        Self {
            left,
            right,
            stereo: true,
        }
    }

    /// 1 or 2.
    pub fn channels(&self) -> usize {
        1 + usize::from(self.stereo)
    }

    /// Samples per channel.
    pub fn frames(&self) -> usize {
        self.left.len()
    }

    /// Channel `index` (0 = left). On a mono bus every index gives the one channel.
    pub fn channel_mut(&mut self, index: usize) -> &mut [f32] {
        if index == 0 || !self.stereo {
            &mut *self.left
        } else {
            &mut *self.right
        }
    }

    /// Both channels at once; the second is `None` on a mono bus.
    pub fn split(&mut self) -> (&mut [f32], Option<&mut [f32]>) {
        if self.stereo {
            (&mut *self.left, Some(&mut *self.right))
        } else {
            (&mut *self.left, None)
        }
    }

    /// Sets every sample to `value`.
    pub fn fill(&mut self, value: f32) {
        self.left.fill(value);
        self.right.fill(value);
    }

    /// Writes `input` into this bus, converting the channel count: mono is duplicated,
    /// stereo is averaged.
    pub fn copy_from(&mut self, input: &Bus<'_>) {
        match (input.channels(), self.stereo) {
            (2, false) => {
                for ((o, &l), &r) in self.left.iter_mut().zip(input.left).zip(input.right) {
                    *o = (l + r) * 0.5;
                }
            }
            _ => {
                self.left.copy_from_slice(input.channel(0));
                if self.stereo {
                    self.right.copy_from_slice(input.channel(1));
                }
            }
        }
    }
}
