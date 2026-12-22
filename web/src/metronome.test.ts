import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PREFS,
  loadMetronomePrefs,
  saveMetronomePrefs,
  TapTempo,
  toBpm,
  toRhythm,
} from './metronome';

function storageWith(value: string | null): Storage {
  let kept = value;
  return {
    getItem: () => kept,
    setItem: (_: string, v: string) => {
      kept = v;
    },
  } as unknown as Storage;
}

describe('the tempo from taps', () => {
  const tapAll = (times: number[]) => {
    const tempo = new TapTempo();
    return times.map((t) => tempo.tap(t));
  };

  it('is known from the second tap on, and evens out the hand', () => {
    expect(tapAll([1000, 1500])).toEqual([null, 120]);
    expect(tapAll([0, 520, 990, 1510, 2000]).at(-1)).toBe(120);
  });

  it('follows a new tempo, and starts over after a pause', () => {
    expect(tapAll([0, 500, 1000, 1500, 1800, 2100, 2400, 2700, 3000]).at(-1)).toBe(200);
    expect(tapAll([0, 500, 1000, 9000, 10000])).toEqual([null, 120, 120, null, 60]);
  });

  it('stays within what can be set', () => {
    expect(tapAll([0, 50]).at(-1)).toBe(300);
    expect(tapAll([0, 2100]).at(-1)).toBe(30);
    expect(tapAll([5, 5]).at(-1)).toBeNull();
    expect([toBpm(99.6), toBpm(-4), toBpm(1e9)]).toEqual([100, 30, 300]);
  });
});

describe('the settings of the metronome', () => {
  it('are kept', () => {
    const storage = storageWith(null);
    expect(loadMetronomePrefs(storage)).toEqual(DEFAULT_PREFS);
    const mine = { bpm: 92, beats: 7, clicks: 2, volume: 0.25 };
    saveMetronomePrefs(storage, mine);
    expect(loadMetronomePrefs(storage)).toEqual(mine);
    expect(loadMetronomePrefs(undefined)).toEqual(DEFAULT_PREFS);
  });

  it('are usable, whatever was kept', () => {
    const load = (raw: string) => loadMetronomePrefs(storageWith(raw));
    expect(load('not json')).toEqual(DEFAULT_PREFS);
    expect(load('{"bpm":9999,"beats":0,"clicks":"x","volume":7}')).toEqual({
      bpm: 300,
      beats: 1,
      clicks: 1,
      volume: 1,
    });
  });

  it('go to the engine with a level that sounds like the knob', () => {
    expect(toRhythm({ bpm: 90, beats: 3, clicks: 4, volume: 0.5 })).toEqual({
      bpm: 90,
      beats: 3,
      clicks: 4,
      level: 0.25,
    });
  });
});
