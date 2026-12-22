import { describe, expect, it } from 'vitest';
import { wavSampleRate, wavSeconds } from './wav';

type Chunk = [id: string, length: number, fill?: (v: DataView, offset: number) => void];

function riff(chunks: Chunk[]): ArrayBuffer {
  const size = 12 + chunks.reduce((n, [, len]) => n + 8 + len + (len % 2), 0);
  const b = new ArrayBuffer(size);
  const v = new DataView(b);
  const tag = (o: number, s: string) => {
    for (let i = 0; i < 4; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  tag(0, 'RIFF');
  v.setUint32(4, size - 8, true);
  tag(8, 'WAVE');
  let o = 12;
  for (const [id, len, fill] of chunks) {
    tag(o, id);
    v.setUint32(o + 4, len, true);
    fill?.(v, o + 8);
    o += 8 + len + (len % 2);
  }
  return b;
}

describe('wavSampleRate', () => {
  it('reads the fmt chunk, skipping others (with padding)', () => {
    const b = riff([
      ['LIST', 5],
      [
        'fmt ',
        16,
        (v, o) => {
          v.setUint32(o + 4, 96000, true);
        },
      ],
    ]);
    expect(wavSampleRate(b)).toBe(96000);
  });

  it('returns null for other data', () => {
    expect(wavSampleRate(new ArrayBuffer(4))).toBeNull();
    const notWav = new TextEncoder().encode('ID3 this is not a wav file');
    expect(wavSampleRate(notWav.buffer)).toBeNull();
    expect(wavSampleRate(riff([['data', 4]]))).toBeNull();
  });
});

describe('wavSeconds', () => {
  const format: Chunk = [
    'fmt ',
    16,
    (v, o) => {
      v.setUint32(o + 4, 100, true);
      v.setUint32(o + 8, 200, true); // bytes in a second
    },
  ];

  it('goes by the data, also where its size was left open', () => {
    expect(wavSeconds(riff([format, ['LIST', 3], ['data', 500]]))).toBe(2.5);
    const open = riff([format, ['data', 500]]);
    new DataView(open).setUint32(open.byteLength - 504, 0xffffffff, true);
    expect(wavSeconds(open)).toBe(2.5);
  });

  it('returns null for what does not say', () => {
    expect(wavSeconds(new ArrayBuffer(4))).toBeNull();
    expect(wavSeconds(riff([format]))).toBeNull();
    expect(wavSeconds(riff([['data', 4]]))).toBeNull();
  });
});
