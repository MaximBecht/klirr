// A player for one recording at a time: play and pause, its picture to click and drag for the
// place, the time, and how loud. It plays the recording as it is, past the rig. It knows nothing
// of files: what it plays is a `Track`, whose sound it asks for when it needs it, and holds only
// while the track is shown.

import './audio-player.css';

import { ClipPlayer } from '../audio/clip-player';
import { icon, setIcon } from './icons';
import { el } from './knob';
import { audibleLength, clock, outline, peaksOf, POINTS } from './waveform';

export interface Track {
  /** The same recording has the same one. */
  key: string;
  name: string;
  /** Whether it is one to listen to; an impulse response is only shown. */
  isPlayable: boolean;
  /** Whether it takes long to load: then that waits until it is played. */
  isLarge: boolean;
  /** Gets the sound. An error says why there is none: "it is empty". */
  load: () => Promise<AudioBuffer>;
}

/** What may keep it from being heard. */
export interface Trouble {
  text: string;
  /** Whether it surely does, so that it does not even start. */
  isCertain: boolean;
}

export interface AudioPlayerOptions {
  /** The output to play on (see `ClipPlayer`). */
  device?: (() => string) | undefined;
  trouble?: (() => Trouble | null) | undefined;
  /** From 0 to 1. */
  volume: number;
  onVolume: (volume: number) => void;
}

/** What is known of a recording once it was loaded. */
interface Picture {
  path: string;
  /** How long the recording is, and how much of it the picture shows, in seconds. */
  length: number;
  visible: number;
}

/** A track is loaded for its picture when it has been shown for this long, in ms. */
const REST_MS = 250;
/** How many pictures are kept. They are small; the sounds are not. */
const MAX_PICTURES = 100;

const SVG = 'http://www.w3.org/2000/svg';

export class AudioPlayer {
  readonly element = el('div', 'audio-player');
  private readonly button = el('button', 'audio-player-play');
  private readonly wave = el('div', 'audio-player-wave');
  private readonly played = el('div', 'audio-player-played');
  private readonly head = el('div', 'audio-player-head');
  private readonly paths = [0, 1].map(() => document.createElementNS(SVG, 'path'));
  private readonly time = el('span', 'audio-player-time');
  private readonly volume = el('label', 'audio-player-volume');
  private readonly note = el('p', 'audio-player-note');
  private readonly clip: ClipPlayer;
  private readonly pictures = new Map<string, Picture>();

  private track: Track | null = null;
  private picture: Picture | null = null;
  /** The sound of the track, once asked for. */
  private sound: Promise<AudioBuffer> | null = null;
  private rest: ReturnType<typeof setTimeout> | undefined;
  /** `starting` while it waits for the sound. */
  private state: 'stopped' | 'starting' | 'playing' = 'stopped';
  /** Where it is, in seconds. */
  private position = 0;
  private isDragged = false;
  private error = '';

  constructor(private readonly options: AudioPlayerOptions) {
    this.clip = new ClipPlayer(options.device);
    const { element, button, wave, played, head, time, volume, note, clip } = this;
    clip.onEnd = () => {
      this.state = 'stopped';
      this.position = 0;
      this.render();
    };
    element.setAttribute('role', 'group');
    button.type = 'button';
    button.addEventListener('click', () => {
      this.toggle();
    });
    const [below, above] = this.paths.map((path) => {
      const svg = document.createElementNS(SVG, 'svg');
      svg.setAttribute('viewBox', `0 0 ${POINTS - 1} 2`);
      svg.setAttribute('preserveAspectRatio', 'none');
      svg.setAttribute('aria-hidden', 'true');
      svg.append(path);
      return svg;
    });
    if (below && above) {
      played.append(above);
      wave.append(below, played, head);
    }
    this.bindWave();

    const slider = el('input');
    Object.assign(slider, { type: 'range', min: '0', max: '100', step: '1' });
    slider.setAttribute('aria-label', 'Volume of the preview');
    slider.value = String(Math.round(options.volume * 100));
    clip.setVolume(options.volume);
    slider.addEventListener('input', () => {
      clip.setVolume(slider.valueAsNumber / 100);
    });
    slider.addEventListener('change', () => {
      options.onVolume(slider.valueAsNumber / 100);
    });
    volume.title = 'How loud this preview is; the rig has its own level';
    volume.append(icon('volume'), slider);
    note.setAttribute('role', 'status');
    const line = el('div', 'audio-player-line');
    line.append(time, volume);
    element.append(button, wave, line, note);
    this.show(null);
  }

  /** Shows a recording, or none; another one than before stops. */
  show(track: Track | null): void {
    if (track?.key === this.track?.key && (track !== null || this.element.hidden)) return;
    this.stop();
    clearTimeout(this.rest);
    this.track = track;
    this.sound = null;
    this.error = '';
    this.position = 0;
    this.element.hidden = track === null;
    this.setPicture(track ? (this.pictures.get(track.key) ?? null) : null);
    if (!track) return;
    this.element.setAttribute('aria-label', `Preview of ${track.name}`);
    this.element.dataset.playable = String(track.isPlayable);
    if (this.picture === null && !track.isLarge) {
      // Not of everything that the arrow keys go past.
      this.rest = setTimeout(() => {
        this.load().catch(() => undefined);
      }, REST_MS);
    }
    this.render();
  }

  /** Starts or pauses it, if there is something to play. */
  toggle(): void {
    if (this.state !== 'stopped') this.pause();
    else if (this.track?.isPlayable) void this.play();
  }

  /** Stops, and is at the start again. */
  stop(): void {
    this.pause();
    this.position = 0;
    this.render();
  }

  /** The window it is in, which says when to draw; without one it stops, and lets the sound go. */
  setView(view: Window | null): void {
    if (view) {
      this.draw();
      return;
    }
    this.show(null);
  }

  private pause(): void {
    this.position = this.clip.position ?? this.position;
    this.clip.stop();
    this.state = 'stopped';
    this.render();
  }

  private async play(): Promise<void> {
    const { track, clip } = this;
    if (!track) return;
    this.error = '';
    if (this.options.trouble?.()?.isCertain) {
      this.render(); // the note says why
      return;
    }
    clip.open();
    this.state = 'starting';
    this.render();
    const isMeant = () => this.track === track && this.state === 'starting';
    try {
      const sound = await this.load();
      if (!isMeant()) return;
      await clip.play(sound, this.position);
    } catch {
      if (isMeant()) this.pause(); // `load` has said why
      return;
    }
    if (!isMeant()) return;
    this.state = 'playing';
    this.draw();
  }

  /** Gets the sound, and draws it. */
  private load(): Promise<AudioBuffer> {
    const { track } = this;
    if (this.sound) return this.sound;
    if (!track) return Promise.reject(new Error('there is nothing to play'));
    const sound = track.load();
    this.sound = sound;
    sound.then(
      (buffer) => {
        const picture = pictureOf(buffer, track.isPlayable);
        const { pictures } = this;
        pictures.delete(track.key);
        pictures.set(track.key, picture);
        for (const key of [...pictures.keys()].slice(0, -MAX_PICTURES)) pictures.delete(key);
        if (this.sound === sound) this.setPicture(picture);
      },
      (err: unknown) => {
        if (this.sound !== sound) return;
        this.sound = null;
        this.error = `Could not load it: ${err instanceof Error ? err.message : String(err)}`;
        this.render();
      },
    );
    return sound;
  }

  private setPicture(picture: Picture | null): void {
    this.picture = picture;
    for (const p of this.paths) p.setAttribute('d', picture?.path ?? '');
    this.render();
  }

  private seek(seconds: number): void {
    const length = this.picture?.length ?? 0;
    this.position = Math.min(length, Math.max(0, seconds));
    if (this.state === 'playing') {
      void this.load().then((sound) => {
        if (this.state === 'playing') return this.clip.play(sound, this.position);
      });
    }
    this.render();
  }

  private bindWave(): void {
    const { wave } = this;
    const at = (e: PointerEvent) => {
      const r = wave.getBoundingClientRect();
      const part = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      return part * (this.picture?.length ?? 0);
    };
    wave.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this.track?.isPlayable) return;
      if (!this.picture) {
        this.toggle(); // nobody knows yet how long it is
        return;
      }
      this.isDragged = true;
      wave.setPointerCapture(e.pointerId);
      this.position = at(e);
      this.render();
    });
    wave.addEventListener('pointermove', (e) => {
      if (!this.isDragged) return;
      this.position = at(e);
      this.render();
    });
    // It goes on from there once it is let go.
    wave.addEventListener('lostpointercapture', () => {
      if (!this.isDragged) return;
      this.isDragged = false;
      this.seek(this.position);
    });
    wave.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || !this.track?.isPlayable) return;
      const length = this.picture?.length ?? 0;
      const step = length > 60 ? 5 : length > 10 ? 1 : length / 20;
      const now = this.position;
      const to = {
        ArrowLeft: now - step,
        ArrowDown: now - step,
        ArrowRight: now + step,
        ArrowUp: now + step,
        PageDown: now - length / 10,
        PageUp: now + length / 10,
        Home: 0,
        End: length,
      }[e.key];
      if (to !== undefined) this.seek(to);
      else if (e.key === ' ' || e.key === 'Enter') this.toggle();
      else return;
      e.preventDefault();
    });
  }

  /** Draws, and goes on with that while it plays. */
  private readonly draw = (): void => {
    if (this.state === 'playing') {
      // The sound device may have got lost to something else meanwhile.
      if (this.options.trouble?.()?.isCertain) {
        this.pause();
        return;
      }
      if (!this.isDragged) this.position = this.clip.position ?? this.position;
      // Of the window it is in: a hidden one draws nothing.
      this.element.ownerDocument.defaultView?.requestAnimationFrame(this.next);
    }
    this.render();
  };

  /** Not twice in a frame, however often it was asked for. */
  private frame = -1;
  private readonly next = (now: number): void => {
    if (now === this.frame) return;
    this.frame = now;
    this.draw();
  };

  private render(): void {
    const { track, picture, wave, element, state, position, error } = this;
    if (!track) return;
    const isOn = state !== 'stopped';
    setIcon(this.button, isOn ? 'pause' : 'play', isOn ? 'Pause' : 'Play');
    this.button.title = isOn
      ? 'Pause (Space in the list)'
      : 'Listen to it as it is, not through the rig (Space in the list)';
    element.classList.toggle('is-loading', state === 'starting');

    const length = picture?.length ?? 0;
    const part = length > 0 ? position / length : 0;
    this.played.style.clipPath = `inset(0 ${(100 * (1 - part)).toFixed(3)}% 0 0)`;
    this.head.style.left = `${(100 * part).toFixed(3)}%`;
    this.time.textContent = this.timeText();
    const trouble = this.options.trouble?.()?.text ?? '';
    const note = error || (track.isPlayable ? trouble : '');
    if (this.note.textContent !== note) this.note.textContent = note;
    this.note.classList.toggle('is-error', error !== '');
    this.note.hidden = note === '';

    if (!track.isPlayable) {
      wave.setAttribute('role', 'img');
      wave.setAttribute('aria-label', `Waveform of ${track.name}`);
      wave.removeAttribute('tabindex');
      return;
    }
    wave.tabIndex = 0;
    wave.setAttribute('role', 'slider');
    wave.setAttribute('aria-label', 'Position');
    wave.setAttribute('aria-valuemin', '0');
    wave.setAttribute('aria-valuemax', length.toFixed(1));
    const text = picture ? `${clock(position, length)} of ${clock(length, length)}` : 'Not loaded';
    // As often as the text changes: a screen reader is not to be told sixty times a second.
    if (wave.getAttribute('aria-valuetext') === text) return;
    wave.setAttribute('aria-valuetext', text);
    wave.setAttribute('aria-valuenow', position.toFixed(1));
  }

  private timeText(): string {
    const { track, picture, position } = this;
    if (!picture) return track?.isLarge && this.sound === null ? 'Large: play it to load it' : '–';
    const { length, visible } = picture;
    if (track?.isPlayable) {
      return `${clock(position, length)} / ${clock(length, length)}${length < 10 ? ' s' : ''}`;
    }
    const ms = (s: number) => `${Math.round(s * 1000)} ms`;
    return visible < length ? `The first ${ms(visible)} of ${ms(length)}` : ms(length);
  }
}

/** Of a recording all is shown; of an impulse response what there is to see. */
function pictureOf(buffer: AudioBuffer, isWhole: boolean): Picture {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) =>
    buffer.getChannelData(c),
  );
  const { length, sampleRate, duration } = buffer;
  const end = isWhole ? length : Math.max(...channels.map(audibleLength));
  return {
    path: outline(peaksOf(channels.map((c) => c.subarray(0, end)))),
    length: duration,
    visible: end / sampleRate,
  };
}
