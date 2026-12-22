import { describe, expect, it } from 'vitest';
import { search } from './search';

const entries = [
  ['Pedal', 'Noise Gate'],
  ['Pedal', 'Delay'],
  ['Amp', 'Amp'],
  ['Utility', 'Mixer'],
  ['Lane', 'New lane'],
  ['NAM Amp', 'Plexi Lead'],
  ['NAM Pedal', 'Gated Fuzz'],
].map(([category = '', name = '']) => ({ category, name }));
const found = (text: string) => search(entries, text).map((e) => e.name);

describe('the search of the Add menu', () => {
  it('lists everything, in order, when nothing is typed', () => {
    expect(search(entries, '  ')).toEqual(entries);
  });

  it('finds by name and by category', () => {
    expect(found('DEL')).toEqual(['Delay']);
    expect(found('pedal')).toEqual(['Noise Gate', 'Delay', 'Gated Fuzz']);
    expect(found('nam')).toEqual(['Plexi Lead', 'Gated Fuzz']);
  });

  it('wants every word, in any order', () => {
    expect(found('ped del')).toEqual(['Delay']);
    expect(found('lead nam')).toEqual(['Plexi Lead']);
    expect(found('Pedal ▸ Delay')).toEqual(['Delay']);
    expect(found('amp delay')).toEqual([]);
  });

  it('finds what an entry does, after what is called that', () => {
    const nodes = [
      { category: 'Pedal', name: 'Delay', about: 'Echoes that repeat what you play.' },
      { category: 'Pedal', name: 'Looper', about: 'Plays a phrase over and over.' },
      { category: 'Lane', name: 'Play Room' },
    ];
    const names = (text: string) => search(nodes, text).map((e) => e.name);
    expect(names('echo')).toEqual(['Delay']);
    expect(names('pedal phrase')).toEqual(['Looper']);
    expect(names('play')).toEqual(['Play Room', 'Delay', 'Looper']);
    expect(names('hoes')).toEqual([]); // not in the middle of a word
  });

  it('puts names that start with the text first, then words that do', () => {
    expect(found('gate')).toEqual(['Gated Fuzz', 'Noise Gate']);
    expect(found('la')).toEqual(['New lane', 'Delay']);
  });
});
