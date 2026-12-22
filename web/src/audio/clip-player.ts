// Plays a recording as it is, past the rig and the engine: for listening to files. It has a sound
// output of its own, and that only while it plays, so nothing else has to wait for the device.

/** Fades that keep it from clicking, in seconds. */
const FADE_S = 0.008;

/** Whether pages can choose the output (Chrome, Edge). */
type WithSink = AudioContext & { setSinkId?: (id: string) => Promise<void> };

interface Output {
  ctx: AudioContext;
  volume: GainNode;
  /** When it plays on the chosen device. */
  ready: Promise<unknown>;
}

interface Voice {
  source: AudioBufferSourceNode;
  gain: GainNode;
  /** Where it started in the recording, and when, in seconds. */
  from: number;
  at: number;
  length: number;
}

export class ClipPlayer {
  /** Called when a recording has played to its end. */
  onEnd: () => void = () => undefined;

  private output: Output | null = null;
  private voice: Voice | null = null;
  private gain = 1;

  /** `device` is the id of the output to play on, as the browser has it; empty for the default. */
  constructor(private readonly device: () => string = () => '') {}

  /** Opens the output. Call it in a click: a page may make no sound before one. */
  open(): void {
    if (this.output) return;
    const ctx: WithSink = new AudioContext({ latencyHint: 'playback' });
    const volume = new GainNode(ctx, { gain: this.gain });
    volume.connect(ctx.destination);
    const id = this.device();
    // One that is gone, or not allowed, is no reason to be silent: then it is the default.
    const chosen = id === '' ? undefined : ctx.setSinkId?.(id).catch(() => undefined);
    this.output = { ctx, volume, ready: Promise.resolve(chosen) };
  }

  /** Plays from `from` seconds on, in place of what plays now. */
  async play(buffer: AudioBuffer, from: number): Promise<void> {
    this.open();
    const { output } = this;
    if (!output) return;
    await output.ready;
    if (this.output !== output) return; // stopped meanwhile
    const { ctx, volume } = output;
    this.hush();
    const at = ctx.currentTime;
    // From the start there is no fade: it would take the attack away.
    const gain = new GainNode(ctx, { gain: from > 0 ? 0 : 1 });
    if (from > 0) gain.gain.linearRampToValueAtTime(1, at + FADE_S);
    const source = new AudioBufferSourceNode(ctx, { buffer });
    source.connect(gain).connect(volume);
    source.onended = () => {
      if (this.voice?.source !== source) return;
      this.stop();
      this.onEnd();
    };
    source.start(at, from);
    this.voice = { source, gain, from, at, length: buffer.duration };
  }

  /** Where it plays, in seconds; null while it does not. */
  get position(): number | null {
    const { voice, output } = this;
    if (!voice || !output) return null;
    return Math.min(voice.length, voice.from + Math.max(0, output.ctx.currentTime - voice.at));
  }

  stop(): void {
    this.hush();
    const { output } = this;
    this.output = null;
    // After the fade.
    if (output) setTimeout(() => void output.ctx.close(), 5 * FADE_S * 1000);
  }

  /** From 0 to 1, where 1 plays a recording as loud as it is. */
  setVolume(volume: number): void {
    // As loudness is heard.
    this.gain = volume ** 2;
    if (!this.output) return;
    const { ctx, volume: node } = this.output;
    node.gain.setTargetAtTime(this.gain, ctx.currentTime, FADE_S);
  }

  /** Fades out what plays. */
  private hush(): void {
    const { voice, output } = this;
    this.voice = null;
    if (!voice || !output) return;
    const now = output.ctx.currentTime;
    voice.gain.gain.cancelScheduledValues(now);
    voice.gain.gain.setTargetAtTime(0, now, FADE_S / 3);
    voice.source.stop(now + 2 * FADE_S);
  }
}
