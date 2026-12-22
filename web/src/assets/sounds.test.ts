import { describe, expect, it } from 'vitest';
import { guessKind, soundFile, soundId, soundKey } from './sounds';

/** A mono 16-bit .wav of this length. */
function wav(seconds: number, rate = 8000): ArrayBuffer {
  const size = seconds * rate * 2;
  const v = new DataView(new ArrayBuffer(44 + size));
  const text = (at: number, s: string) => {
    new TextEncoder().encode(s).forEach((c, i) => {
      v.setUint8(at + i, c);
    });
  };
  text(0, 'RIFF');
  v.setUint32(4, 36 + size, true);
  text(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, 'data');
  v.setUint32(40, size, true);
  return v.buffer;
}

describe('sound files', () => {
  it('have an id that depends on their contents alone, as in the desktop app', async () => {
    const id = await soundId(new TextEncoder().encode('abc').buffer);
    expect(id).toBe('ba7816bf8f01cfea414140de5dae2223');
    expect(soundKey({ id })).toBe(`file-${id}`);
  });

  it('are impulse responses if they are short and .wav', () => {
    expect(guessKind('Cab.WAV', wav(0.5))).toBe('ir');
    expect(guessKind('Take.wav', wav(4))).toBe('sample');
    expect(guessKind('Take.mp3', new ArrayBuffer(8))).toBe('sample');
  });

  it('are read from storage only if they are whole', () => {
    const file = { id: 'a'.repeat(32), kind: 'ir', name: 'V30.wav', size: 10, seconds: 0.5 };
    expect(soundFile({ ...file, more: 1, folder: '' })).toEqual(file);
    expect(soundFile({ ...file, folder: 'IRs/old' })?.folder).toBe('IRs/old');
    expect(soundFile({ ...file, size: -1, seconds: 'x' })).toEqual({
      ...file,
      size: 0,
      seconds: null,
    });
    for (const broken of [null, 'x', { ...file, id: '../x' }, { ...file, kind: 'nam' }]) {
      expect(soundFile(broken)).toBeNull();
    }
  });
});
