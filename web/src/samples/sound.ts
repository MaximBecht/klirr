// Sounds for the sample players, and reading them from the user's files.

/** A recording as the engine takes it. */
export interface Sound {
  /** All of the left channel, then in stereo all of the right. */
  samples: Float32Array<ArrayBuffer>;
  channels: 1 | 2;
  sampleRate: number;
}

/** The longest file, in seconds: a whole song, and still not too much for the memory of a tab. */
export const MAX_SECONDS = 300;
/** Larger files are not even read. */
const MAX_BYTES = 200 * 2 ** 20;
/** The rate files are decoded to: the usual one. The engine plays it at its own. */
const RATE = 48000;
/** The peak files are brought to, −6 dBFS: as the riffs, about what a guitar gives. */
const PEAK = 0.5;
/** The most that a quiet file is raised by (24 dB): what is nearly silent stays so. */
const MAX_GAIN = 16;

/** Whether two channels are the same, as in a mono recording in a stereo file. */
function same(a: Float32Array, b: Float32Array): boolean {
  return a.every((x, i) => x === b[i]);
}

/**
 * Makes a sound of decoded channels: of the first two, or of one if they are the same. It is
 * brought to the level of a guitar, so that the amp takes it as one.
 */
export function toSound(channels: readonly Float32Array[], sampleRate: number): Sound {
  const [left, right] = channels;
  if (!left || left.length === 0) throw new Error('there is no sound in it');
  if (left.length > MAX_SECONDS * sampleRate) {
    throw new Error(`it is longer than ${String(MAX_SECONDS / 60)} minutes`);
  }
  const parts = right && !same(left, right) ? [left, right] : [left];
  const samples = new Float32Array(left.length * parts.length);
  parts.forEach((p, i) => {
    samples.set(p, i * left.length);
  });
  let peak = 0;
  for (const x of samples) peak = Math.max(peak, Math.abs(x));
  if (peak === 0) throw new Error('it is silent');
  const gain = Math.min(MAX_GAIN, PEAK / peak);
  for (let i = 0; i < samples.length; i++) samples[i] = (samples[i] ?? 0) * gain;
  return { samples, channels: parts.length === 2 ? 2 : 1, sampleRate };
}

/**
 * Decodes a sound file of any format the browser knows (WAV, MP3, FLAC, OGG, M4A and others),
 * which takes `bytes` away. Throws an error that says why, for "Could not load it: …".
 */
export async function decodeSound(bytes: ArrayBuffer): Promise<AudioBuffer> {
  if (bytes.byteLength > MAX_BYTES) throw new Error('the file is too large');
  const decoder = new OfflineAudioContext(2, 1, RATE);
  try {
    return await decoder.decodeAudioData(bytes);
  } catch {
    throw new Error('this is no sound file, or of a kind that cannot be read here');
  }
}

/** Reads a sound file for the sample players. The file never leaves the machine. */
export async function readSound(file: Blob): Promise<Sound> {
  if (file.size > MAX_BYTES) throw new Error('the file is too large');
  const buffer = await decodeSound(await file.arrayBuffer());
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) =>
    buffer.getChannelData(c),
  );
  return toSound(channels, buffer.sampleRate);
}
