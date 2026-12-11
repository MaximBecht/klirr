//! Analyzer nodes: they pass the sound through as it is and keep a copy for the UI, which works
//! out and draws what they show. So they cost the audio thread next to nothing.

use klirr_graph::{Bus, BusMut, Processor};

/// Samples per channel an analyzer keeps until they are taken: enough for 30 times a second at
/// 192 kHz. Older ones are lost.
const KEPT: usize = 8192;

/// A good size for the buffer of [`crate::Rig::take_taps`]: room for about 20 stereo analyzers at
/// 48 kHz, read 30 times a second.
pub const TAP_BYTES: usize = 256 * 1024;

/// Bytes of a packet before the node's id.
const HEADER: usize = 12;

/// Writes a packet of node `id` (see [`crate::Rig::take_taps`]) to the start of `out`: `frames`
/// samples of each of `channels`, channel by channel. Returns its length in bytes, or 0 if there
/// is not enough room.
pub(crate) fn write_packet(
    id: &str,
    channels: usize,
    frames: usize,
    samples: impl Iterator<Item = f32>,
    out: &mut [u8],
) -> usize {
    let samples_at = HEADER + id.len().next_multiple_of(4);
    let size = samples_at + channels * frames * 4;
    if size > out.len() {
        return 0;
    }
    let header = [id.len(), channels, frames];
    for (bytes, v) in out.chunks_exact_mut(4).zip(header) {
        bytes.copy_from_slice(&(v as u32).to_le_bytes());
    }
    out[HEADER..samples_at].fill(0);
    out[HEADER..HEADER + id.len()].copy_from_slice(id.as_bytes());
    for (bytes, v) in out[samples_at..size].chunks_exact_mut(4).zip(samples) {
        bytes.copy_from_slice(&v.to_le_bytes());
    }
    size
}

/// An analyzer: what comes in goes out again, sample for sample. It may have more inputs, which it
/// only listens to.
pub struct AnalyzerNode {
    /// A ring of [`KEPT`] samples for each channel: those of the first input, then the next.
    heard: Vec<Vec<f32>>,
    /// Channels of each input.
    channels: usize,
    /// Where the next sample goes.
    pos: usize,
    /// Samples not taken yet.
    len: usize,
}

impl AnalyzerNode {
    pub(crate) fn new(inputs: usize, channels: usize) -> Self {
        Self {
            heard: vec![vec![0.0; KEPT]; inputs * channels],
            channels,
            pos: 0,
            len: 0,
        }
    }

    /// Writes what was heard since the last call to the start of `out`, as a packet of node `id`
    /// (see [`crate::Rig::take_taps`]). Returns its length in bytes: 0 if nothing was heard, or
    /// if there is not enough room, in which case the samples are lost.
    pub(crate) fn take(&mut self, id: &str, out: &mut [u8]) -> usize {
        let frames = std::mem::take(&mut self.len);
        if frames == 0 {
            return 0;
        }
        let start = (self.pos + KEPT - frames) % KEPT;
        let samples = self
            .heard
            .iter()
            .flat_map(|ring| ring.iter().cycle().skip(start).take(frames));
        write_packet(id, self.heard.len(), frames, samples.copied(), out)
    }
}

impl Processor for AnalyzerNode {
    fn process(&mut self, inputs: &[Bus<'_>], outputs: &mut [BusMut<'_>], frames: usize) {
        let (Some(input), Some(output)) = (inputs.first(), outputs.first_mut()) else {
            return;
        };
        for ch in 0..self.channels {
            output.channel_mut(ch)[..frames].copy_from_slice(&input.channel(ch)[..frames]);
        }
        let pos = self.pos;
        let fit = frames.min(KEPT - pos);
        for (rings, input) in self.heard.chunks_mut(self.channels).zip(inputs) {
            for (ch, ring) in rings.iter_mut().enumerate() {
                let x = &input.channel(ch)[..frames];
                ring[pos..pos + fit].copy_from_slice(&x[..fit]);
                ring[..frames - fit].copy_from_slice(&x[fit..]);
            }
        }
        self.pos = (pos + frames) % KEPT;
        self.len = (self.len + frames).min(KEPT);
    }

    fn reset(&mut self) {
        self.len = 0;
    }
}
