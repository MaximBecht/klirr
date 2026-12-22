// The recordings to choose from for the sample players: the riffs that come with Klirr, and the
// files the user opens, which are kept until the page is closed.

import type { AmpEngine } from '../audio/types';
import { ARPEGGIO, BLUES, HEAVY } from './riffs';
import { readSound, type Sound } from './sound';
import { render, type Riff } from './synth';

/** What a file picker offers for them. */
export const SOUND_FILES = 'audio/*,.wav,.mp3,.flac,.ogg,.opus,.m4a,.aac';

export interface Sample {
  /** What a player's `sample` setting has for it. */
  key: string;
  name: string;
}

interface Entry extends Sample {
  load: () => Sound;
}

const riff = (key: string, name: string, notes: Riff): Entry => ({
  key,
  name,
  load: () => render(notes),
});

const RIFFS: readonly Entry[] = [
  riff('riff-arpeggio', 'Clean arpeggio', ARPEGGIO),
  riff('riff-blues', 'Blues riff', BLUES),
  riff('riff-heavy', 'Heavy riff', HEAVY),
];

/** Letters and digits that belong to these bytes only. */
async function fingerprint(file: Blob): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(hash, 0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface SamplesOptions {
  engine: Pick<AmpEngine, 'loadRecording' | 'nodeAction' | 'running'>;
  /**
   * Starts the audio, which needs no guitar for this; resolves to whether it runs then. Called
   * right in the click that asks for a sample, as the browser wants it.
   */
  start: () => Promise<boolean>;
}

/** Longer than a player's fade when it is stopped, in ms. */
const FADE_MS = 20;

export class Samples {
  private readonly files: Entry[] = [];
  /** What the engine has under each key. */
  private readonly sent = new Map<string, string>();
  private readonly listeners: (() => void)[] = [];

  constructor(private readonly opts: SamplesOptions) {}

  /** The riffs, then the user's files. */
  list(): readonly Sample[] {
    return [...RIFFS, ...this.files];
  }

  /** The sample a player with this setting plays: the first one if it says nothing. */
  find(key: string): Sample | undefined {
    return this.entry(key);
  }

  /** Calls `listener` when there is another sample to choose. */
  onChange(listener: () => void): void {
    this.listeners.push(listener);
  }

  /** Takes a sound file. Throws an error that says why it cannot be played. */
  async addFile(file: File): Promise<Sample> {
    const sound = await readSound(file);
    const key = `file-${await fingerprint(file)}`;
    const known = this.entry(key);
    if (known) return known;
    const entry: Entry = { key, name: file.name, load: () => sound };
    this.files.push(entry);
    for (const l of this.listeners) l();
    return entry;
  }

  /**
   * Has the engine ready to play the sample `key` in players whose setting is `setting` (the
   * same, unless the player's setting stays as it is). Resolves once it is.
   */
  async use(key: string, setting = key): Promise<void> {
    const entry = this.entry(key);
    if (!entry || this.sent.get(setting) === entry.key) return;
    this.sent.set(setting, entry.key);
    try {
      await this.opts.engine.loadRecording(setting, entry.load());
    } catch (err) {
      this.sent.delete(setting);
      throw err;
    }
  }

  /**
   * Has the sample player `node`, whose setting is `setting`, play the sample `key` from the
   * start. Starts the audio if it is off: call it from a click.
   */
  async play(node: string, key: string, setting = key): Promise<void> {
    const { engine, start } = this.opts;
    if (engine.running) {
      // What it plays now fades out before another recording takes its place.
      engine.nodeAction(node, 'stop');
      await new Promise((resolve) => setTimeout(resolve, FADE_MS));
    }
    const runs = engine.running || start();
    await this.use(key, setting);
    if (await runs) engine.nodeAction(node, 'play');
  }

  stop(node: string): void {
    this.opts.engine.nodeAction(node, 'stop');
  }

  private entry(key: string): Entry | undefined {
    if (key === '') return RIFFS[0];
    return RIFFS.find((e) => e.key === key) ?? this.files.find((e) => e.key === key);
  }
}
