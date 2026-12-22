// What the library's player plays, or shows, of an asset: a riff, a sample, or the waveform of an
// impulse response.

import { decodeSound, MAX_SECONDS, type Sound } from '../samples/sound';
import type { Track } from '../ui/audio-player';
import { assetKey, type Asset } from './library';
import type { SoundFile } from './sounds';

/** Larger files are not decoded only to be looked at: a song takes a while, and 100 MB. */
const LARGE_BYTES = 8 * 2 ** 20;

export interface PreviewSources {
  file: (asset: Asset) => SoundFile | undefined;
  read: (file: SoundFile) => Promise<ArrayBuffer>;
  /** The sound of a riff that comes with Klirr, by its key. */
  riff: (key: string) => Promise<Sound>;
}

/** What there is to hear or see of an asset; null if there is nothing. */
export function trackOf(asset: Asset, from: PreviewSources): Track | null {
  const { kind, id, name, place } = asset;
  if (kind !== 'ir' && kind !== 'sample') return null;
  const track = { key: assetKey(asset), name, isPlayable: kind === 'sample' };
  if (place === 'built-in') {
    // The cabinets that are built in are no files.
    if (kind === 'ir') return null;
    return { ...track, isLarge: false, load: async () => toBuffer(await from.riff(id)) };
  }
  const file = from.file(asset);
  if (!file) return null;
  return {
    ...track,
    isLarge: file.size > LARGE_BYTES,
    load: async () => {
      const buffer = await decodeSound(await from.read(file));
      // As for the sample players.
      if (buffer.duration > MAX_SECONDS) {
        throw new Error(`it is longer than ${MAX_SECONDS / 60} minutes`);
      }
      return buffer;
    },
  };
}

function toBuffer({ samples, channels, sampleRate }: Sound): AudioBuffer {
  const length = samples.length / channels;
  const buffer = new AudioBuffer({ numberOfChannels: channels, length, sampleRate });
  for (let c = 0; c < channels; c++) {
    buffer.copyToChannel(samples.subarray(c * length, (c + 1) * length), c);
  }
  return buffer;
}
