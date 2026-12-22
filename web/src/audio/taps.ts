// What nodes have to show, on its way from the engine to the screen: what analyzers hear, and the
// state of loopers and sample players.

/** What one node has to show: for an analyzer, what it heard since the last time. */
export interface Tap {
  node: string;
  /** The samples, channel by channel: one array in mono, two of the same length in stereo. */
  channels: Float32Array[];
}

/** Bytes of a packet before the node's id. */
const HEADER = 12;

const roundUp = (n: number) => Math.ceil(n / 4) * 4;

/**
 * Reads the engine's packets (`klirr_rig::Rig::take_taps` has the format). The samples are views
 * of `data`. Like the engine itself, this takes the machine to be little-endian, as they all are.
 */
export function parseTaps(data: ArrayBuffer): Tap[] {
  const words = new Uint32Array(data, 0, Math.floor(data.byteLength / 4));
  const out: Tap[] = [];
  let at = 0;
  while (at + HEADER <= data.byteLength) {
    const [idLength = 0, channels = 0, frames = 0] = words.subarray(at / 4, at / 4 + 3);
    const samplesAt = at + HEADER + roundUp(idLength);
    const end = samplesAt + channels * frames * 4;
    if (end > data.byteLength) break;
    out.push({
      node: new TextDecoder().decode(new Uint8Array(data, at + HEADER, idLength)),
      channels: Array.from(
        { length: channels },
        (_, c) => new Float32Array(data, samplesAt + c * frames * 4, frames),
      ),
    });
    at = end;
  }
  return out;
}
