// Decoding impulse responses in the page, for both engines: the browser's decoder reads
// every format it knows, and the file never leaves the machine.

import { wavSampleRate } from './wav';

export interface Ir {
  samples: Float32Array<ArrayBuffer>;
  sampleRate: number;
}

/**
 * Decodes the first channel of an impulse response at the file's own rate (the engine
 * resamples once, to its rate). `fallbackRate` is used for formats whose rate is not read
 * from the header.
 */
export async function decodeIr(bytes: ArrayBuffer, fallbackRate: number): Promise<Ir> {
  const rate = wavSampleRate(bytes) ?? fallbackRate;
  const decoder = new OfflineAudioContext(1, 1, Math.min(384000, Math.max(8000, rate)));
  let buffer: AudioBuffer;
  try {
    buffer = await decoder.decodeAudioData(bytes);
  } catch {
    throw new Error('this is no sound file, or of a kind that cannot be read here');
  }
  return { samples: buffer.getChannelData(0).slice(), sampleRate: buffer.sampleRate };
}

/** Whether a file is an impulse response that can be played: throws an error that says why not. */
export async function checkIr(bytes: ArrayBuffer): Promise<void> {
  // A copy: decoding takes the bytes away.
  const { samples } = await decodeIr(bytes.slice(0), 48000);
  if (samples.every((x) => x === 0)) throw new Error('it is silent');
}
