import { describe, expect, it } from 'vitest';
import { audibleLength, clock, outline, peaksOf } from './waveform';

describe('the picture of a sound', () => {
  it('has the loudest of each part, of all channels', () => {
    const left = Float32Array.of(0, 0.1, 0, 0, -0.5, 0);
    const right = Float32Array.of(0, 0, 0.25, 0, 0, 0);
    expect(Array.from(peaksOf([left, right], 3))).toEqual([expect.closeTo(0.2) as number, 0.5, 1]);
  });

  it('is there for sounds of any length', () => {
    expect(Array.from(peaksOf([Float32Array.of(1)], 3))).toEqual([1, 1, 1]);
    expect(Array.from(peaksOf([new Float32Array(9)], 2))).toEqual([0, 0]);
    expect(Array.from(peaksOf([], 2))).toEqual([0, 0]);
  });

  it('is the same above and below the middle', () => {
    expect(outline(Float32Array.of(1, 0.5, 0))).toBe(
      'M0 0.000L1 0.500L2 0.980L2 1.020L1 1.500L0 2.000Z',
    );
    expect(outline(new Float32Array(0))).toBe('');
  });

  it('leaves the end of an impulse response out', () => {
    const ir = new Float32Array(1000);
    ir.set([0, 1, -0.5, 0.2]);
    ir.fill(0.001, 4);
    expect(audibleLength(ir)).toBe(4);
    expect(audibleLength(new Float32Array(5))).toBe(1);
  });
});

describe('the time within a sound', () => {
  it('is in minutes and seconds, or in tenths in a short one', () => {
    expect([0, 7.9, 65].map((s) => clock(s, 300))).toEqual(['0:00', '0:07', '1:05']);
    expect([0, 0.35, 3.29, 0.3].map((s) => clock(s, 4))).toEqual(['0.0', '0.3', '3.2', '0.3']);
  });
});
