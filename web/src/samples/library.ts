// The recordings to choose from for the sample players: the riffs that come with Klirr, and sound
// files. For the amp's player those are the files the user opens, until the page is closed; for
// the rig's players those in the library (see `assets/`).

import { soundId, soundKey } from '../assets/sounds';
import type { AmpEngine } from '../audio/types';
import {
  ARPEGGIO,
  BLUES,
  HEAVY,
  NORDLICHT_CLEAN,
  NORDLICHT_LEAD,
  NORDLICHT_RHYTHM,
  NORDLICHT_SECOND,
} from './riffs';
import { readSound, type Sound } from './sound';
import { render, type Riff } from './synth';

/** What a file picker offers for them. */
export const SOUND_FILES = 'audio/*,.wav,.mp3,.flac,.ogg,.opus,.m4a,.aac';

export interface Sample {
  /** What a player's `sample` setting has for it. */
  key: string;
  name: string;
  /**
   * The piece it is a part of, if it is one of several to play at once: they are equally long, and
   * the players that play them start and stop together.
   */
  piece?: string;
}

/** A sample, and what gets its sound. */
export interface SampleSource extends Sample {
  load: () => Sound | Promise<Sound>;
}

const riff = (key: string, name: string, notes: Riff): SampleSource => ({
  key,
  name,
  load: () => render(notes),
});

const nordlicht = (key: string, part: string, notes: Riff): SampleSource => ({
  ...riff(`riff-nordlicht-${key}`, `Nordlicht: ${part}`, notes),
  piece: 'nordlicht',
});

const RIFFS: readonly SampleSource[] = [
  riff('riff-arpeggio', 'Clean arpeggio', ARPEGGIO),
  riff('riff-blues', 'Blues riff', BLUES),
  riff('riff-heavy', 'Heavy riff', HEAVY),
  nordlicht('lead', 'lead', NORDLICHT_LEAD),
  nordlicht('second', 'second voice', NORDLICHT_SECOND),
  nordlicht('rhythm', 'rhythm', NORDLICHT_RHYTHM),
  nordlicht('clean', 'clean', NORDLICHT_CLEAN),
];

/** What a sample player is to play: its node, the sample's key, and the player's setting. */
export interface Playing {
  node: string;
  key: string;
  /** The same as `key`, unless the player's setting stays as it is. */
  setting?: string;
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
  private files: readonly SampleSource[] = [];
  /** What the engine has under each key, or gets: `done` says when. */
  private readonly sent = new Map<string, { key: string; done: Promise<void> }>();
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

  /** The riffs, which every Klirr has. */
  get riffs(): readonly Sample[] {
    return RIFFS;
  }

  /** The sound of a riff. */
  async riff(key: string): Promise<Sound> {
    const riff = RIFFS.find((r) => r.key === key);
    if (!riff) throw new Error('it is not here');
    return riff.load();
  }

  /** Has `files` to choose from, in place of the ones before. */
  setFiles(files: readonly SampleSource[]): void {
    this.files = files;
    for (const l of this.listeners) l();
  }

  /** Takes a sound file. Throws an error that says why it cannot be played. */
  async addFile(file: File): Promise<Sample> {
    const sound = await readSound(file);
    const key = soundKey({ id: await soundId(await file.arrayBuffer()) });
    const known = this.entry(key);
    if (known) return known;
    const entry: SampleSource = { key, name: file.name, load: () => sound };
    this.setFiles([...this.files, entry]);
    return entry;
  }

  /**
   * Has the engine ready to play the sample `key` in players whose setting is `setting` (the
   * same, unless the player's setting stays as it is). Resolves once it is.
   */
  async use(key: string, setting = key): Promise<void> {
    const entry = this.entry(key);
    if (!entry) throw new Error('its file is not here');
    const known = this.sent.get(setting);
    if (known?.key === entry.key) return known.done;
    const done = Promise.resolve(entry.load()).then((sound) =>
      this.opts.engine.loadRecording(setting, sound),
    );
    const sent = { key: entry.key, done };
    this.sent.set(setting, sent);
    try {
      await done;
    } catch (err) {
      if (this.sent.get(setting) === sent) this.sent.delete(setting);
      throw err;
    }
  }

  /**
   * Has sample players play their samples from the start, all at the same time. Starts the audio if
   * it is off: call it from a click.
   */
  async play(...players: readonly Playing[]): Promise<void> {
    const { engine, start } = this.opts;
    const nodes = players.map((p) => p.node);
    if (engine.running) {
      // What they play now fades out before another recording takes its place.
      engine.nodeAction(nodes, 'stop');
      await new Promise((resolve) => setTimeout(resolve, FADE_MS));
    }
    const runs = engine.running || start();
    for (const { key, setting } of players) await this.use(key, setting);
    if (await runs) engine.nodeAction(nodes, 'play');
  }

  stop(...nodes: readonly string[]): void {
    this.opts.engine.nodeAction(nodes, 'stop');
  }

  /** Whether two samples are parts of one piece, which play together. */
  areParts(a: string, b: string): boolean {
    const piece = this.entry(a)?.piece;
    return piece !== undefined && this.entry(b)?.piece === piece;
  }

  private entry(key: string): SampleSource | undefined {
    if (key === '') return RIFFS[0];
    return RIFFS.find((e) => e.key === key) ?? this.files.find((e) => e.key === key);
  }
}
