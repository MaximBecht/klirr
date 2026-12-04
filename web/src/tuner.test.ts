import { describe, expect, it } from 'vitest';
import {
  HOLD_MS,
  PitchSmoother,
  cents,
  findTuning,
  hzOf,
  loadTunerPrefs,
  midiOf,
  note,
  saveTunerPrefs,
  target,
} from './tuner';

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => {
      data.clear();
    },
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => {
      data.delete(k);
    },
    setItem: (k, v) => {
      data.set(k, v);
    },
  };
}

describe('notes', () => {
  it('names notes with their octave', () => {
    expect(note(40)).toEqual({ midi: 40, name: 'E', octave: 2 });
    expect(note(69)).toEqual({ midi: 69, name: 'A', octave: 4 });
    expect(note(61)).toEqual({ midi: 61, name: 'C♯', octave: 4 });
  });

  it('converts between Hz and MIDI for any reference', () => {
    expect(midiOf(440)).toBeCloseTo(69, 10);
    expect(hzOf(40)).toBeCloseTo(82.407, 3);
    expect(midiOf(432, 432)).toBeCloseTo(69, 10);
    expect(hzOf(midiOf(123.4, 442), 442)).toBeCloseTo(123.4, 10);
  });
});

describe('target', () => {
  const standard = findTuning('standard');
  const chromatic = findTuning('chromatic');

  it('finds the nearest semitone in chromatic mode', () => {
    const t = target(hzOf(45.1), chromatic);
    expect(t.note.name).toBe('A');
    expect(t.string).toBeNull();
    expect(t.cents).toBeCloseTo(10, 6);
  });

  it('points at the nearest string, even a whole step away', () => {
    // A low E string tuned down to D: still the E string, 200 cents flat.
    const t = target(hzOf(38), standard);
    expect(t.string).toBe(0);
    expect(t.note.name).toBe('E');
    expect(t.cents).toBeCloseTo(-200, 6);
    expect(target(hzOf(59.3), standard)).toMatchObject({ string: 4, note: { name: 'B' } });
  });

  it('follows the reference pitch', () => {
    const t = target(442, chromatic, 442);
    expect(t.note.name).toBe('A');
    expect(t.cents).toBeCloseTo(0, 6);
    expect(target(442, chromatic).cents).toBeCloseTo(cents(442, 440), 6);
  });

  it('falls back to standard tuning for an unknown id', () => {
    expect(findTuning('nope').id).toBe('standard');
  });
});

describe('PitchSmoother', () => {
  it('takes the first reading at once and steadies small wobbles', () => {
    const s = new PitchSmoother();
    s.push(110, 0);
    expect(s.reading(0)?.hz).toBe(110);
    for (let t = 33; t < 1000; t += 33) s.push(t % 66 ? 110.2 : 109.8, t);
    const hz = s.reading(1000)?.hz ?? 0;
    expect(Math.abs(cents(hz, 110))).toBeLessThan(1.5);
  });

  it('ignores a single stray reading but follows a new note', () => {
    const s = new PitchSmoother();
    s.push(110, 0);
    s.push(220, 33); // an octave glitch
    expect(s.reading(33)?.hz).toBe(110);
    s.push(110, 66);
    s.push(146.8, 100);
    s.push(146.8, 133); // confirmed
    expect(s.reading(133)?.hz).toBe(146.8);
  });

  it('holds the last note for a moment, then lets it go', () => {
    const s = new PitchSmoother();
    s.push(196, 0);
    s.push(0, 33);
    expect(s.reading(200)).toEqual({ hz: 196, live: false });
    expect(s.reading(HOLD_MS + 1)).toBeNull();
    s.push(82.4, HOLD_MS + 100); // a new note after the hold starts fresh
    expect(s.reading(HOLD_MS + 100)).toEqual({ hz: 82.4, live: true });
  });
});

describe('tuner prefs', () => {
  it('round-trips and checks what it reads', () => {
    const storage = memoryStorage();
    expect(loadTunerPrefs(storage)).toEqual({ tuning: 'standard', reference: 440, mute: true });
    saveTunerPrefs(storage, { tuning: 'drop-d', reference: 442, mute: false });
    expect(loadTunerPrefs(storage)).toEqual({ tuning: 'drop-d', reference: 442, mute: false });
    storage.setItem('klirr.tuner.v1', '{"tuning":"x","reference":9999,"mute":"yes"}');
    expect(loadTunerPrefs(storage)).toEqual({ tuning: 'standard', reference: 450, mute: true });
    storage.setItem('klirr.tuner.v1', 'not json');
    expect(loadTunerPrefs(storage).tuning).toBe('standard');
  });
});
