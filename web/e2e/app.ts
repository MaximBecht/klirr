// What the end-to-end tests share: the app with its sound tapped, and hands on the rig canvas.
// A topic gets a file of its own (`*.spec.ts`), which takes `test` and `expect` from here.

import { test as base, expect, type Locator, type Page } from '@playwright/test';

export { expect };

/** Level statistics of one probe (input or output) over a measuring period. */
export interface Levels {
  maxPeak: number;
  maxRms: number;
  minRms: number;
  nonFinite: number;
}

declare global {
  interface Window {
    __probes?: {
      input?: AnalyserNode;
      output?: AnalyserNode;
      /** The output's left and right. */
      sides?: AnalyserNode[];
      contexts: AudioContext[];
    };
  }
}

/**
 * Taps the app's audio graph without touching the app: any node connected to the
 * destination, and any microphone source, also feeds an AnalyserNode the test can read.
 */
export function installProbes(): void {
  const probes: NonNullable<Window['__probes']> = { contexts: [] };
  window.__probes = probes;
  // Kept unbound on purpose: it is always called with an explicit `this` below.
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const connect = AudioNode.prototype.connect as (
    this: AudioNode,
    ...args: unknown[]
  ) => AudioNode | undefined;
  const tap = (node: AudioNode): AnalyserNode => {
    const a = new AnalyserNode(node.context, { fftSize: 2048 });
    connect.call(node, a);
    return a;
  };
  AudioNode.prototype.connect = function (this: AudioNode, ...args: unknown[]) {
    if (args[0] instanceof AudioDestinationNode) {
      probes.output = tap(this);
      const sides = new ChannelSplitterNode(this.context, { numberOfOutputs: 2 });
      connect.call(this, sides);
      probes.sides = [0, 1].map((side) => {
        const a = new AnalyserNode(this.context, { fftSize: 2048 });
        connect.call(sides, a, side);
        return a;
      });
      probes.contexts.push(this.context as AudioContext);
    }
    if (this instanceof MediaStreamAudioSourceNode) probes.input = tap(this);
    return connect.apply(this, args);
  } as typeof AudioNode.prototype.connect;
}

/** Reads both probes every 20 ms for `ms` and returns their level statistics. */
export async function measure(page: Page, ms: number): Promise<{ input: Levels; output: Levels }> {
  return page.evaluate(async (duration) => {
    const probes = window.__probes;
    if (!probes?.input || !probes.output) throw new Error('audio graph not tapped');
    const read = (a: AnalyserNode, buf: Float32Array<ArrayBuffer>, s: Levels) => {
      a.getFloatTimeDomainData(buf);
      let peak = 0;
      let sum = 0;
      for (const v of buf) {
        if (!Number.isFinite(v)) s.nonFinite++;
        peak = Math.max(peak, Math.abs(v));
        sum += v * v;
      }
      const rms = Math.sqrt(sum / buf.length);
      s.maxPeak = Math.max(s.maxPeak, peak);
      s.maxRms = Math.max(s.maxRms, rms);
      s.minRms = Math.min(s.minRms, rms);
    };
    const fresh = (): Levels => ({ maxPeak: 0, maxRms: 0, minRms: Infinity, nonFinite: 0 });
    const input = fresh();
    const output = fresh();
    const inBuf = new Float32Array(probes.input.fftSize);
    const outBuf = new Float32Array(probes.output.fftSize);
    const end = performance.now() + duration;
    while (performance.now() < end) {
      read(probes.input, inBuf, input);
      read(probes.output, outBuf, output);
      await new Promise((r) => setTimeout(r, 20));
    }
    return { input, output };
  }, ms);
}

export const dbfs = (linear: number) => 20 * Math.log10(Math.max(linear, 1e-12));

/** −1 dBFS, the safety limiter's ceiling (klirr_dsp::limiter::CEILING_DB), plus a hair. */
export const CEILING = 10 ** (-1 / 20) + 1e-3;

/** One full loop of the test signal (2 s) plus margin. */
export const LOOP_MS = 2500;

export const test = base.extend<{ app: Page }>({
  // Opens the app with the probes installed, and fails the test on any console or page error.
  app: async ({ page }, use) => {
    const problems: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') problems.push(`console: ${msg.text()}`);
    });
    page.on('pageerror', (err) => {
      problems.push(`page error: ${err.message}`);
    });
    await page.addInitScript(installProbes);
    // The tour of a first visit would be in the way; its own test asks for it.
    await page.addInitScript(() => {
      if (sessionStorage.getItem('first-visit') === null) {
        localStorage.setItem('klirr.tour-seen', 'true');
      }
    });
    await page.goto('/');
    await expect(page.locator('#status-text')).toHaveText('OFFLINE');
    await use(page);
    expect(problems).toEqual([]);
  },
});

export async function engage(page: Page): Promise<void> {
  await page.locator('#start').click();
  await expect(page.locator('#status-text')).toHaveText('ACTIVE', { timeout: 15_000 });
  await expect(page.locator('#footer-status')).not.toHaveClass(/is-error/);
}

/** The window with the app's settings. */
export const settingsWindow = (page: Page) => page.getByRole('dialog', { name: 'Settings' });
export const helpWindow = (page: Page) => page.getByRole('dialog', { name: 'Help' });

/** Opens the settings at a page. */
export async function openSettings(page: Page, name: string): Promise<Locator> {
  await page.locator('#menu-settings').click();
  return goTo(settingsWindow(page), name);
}

/** Opens the help at a page. */
export async function openHelp(page: Page, name: string): Promise<Locator> {
  await page.locator('#menu-help').click();
  return goTo(helpWindow(page), name);
}

async function goTo(window: Locator, name: string): Promise<Locator> {
  await window.getByRole('button', { name, exact: true }).click();
  await expect(window.getByRole('region', { name, exact: true })).toBeVisible();
  return window;
}

/** Chooses something in one of the menus above the rig. */
export async function chooseIn(page: Page, menu: string, entry: string): Promise<void> {
  await page.locator('.menu-bar').getByRole('button', { name: menu.toUpperCase() }).click();
  await page
    .getByRole('menu', { name: menu, exact: true })
    .getByRole('menuitem', { name: entry, exact: true })
    .click();
}

export async function openRig(page: Page): Promise<void> {
  await page.goto('/?rig');
  await expect(page.locator('.rig-node')).toHaveCount(8);
}

/** Drags from the middle of one element to another's, or to a point below it. */
export async function drag(page: Page, from: Locator, to: Locator, below = 0): Promise<void> {
  const centre = async (l: Locator) => {
    const b = await l.boundingBox();
    if (!b) throw new Error('not on the page');
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const [a, b] = [await centre(from), await centre(to)];
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y + below, { steps: 8 });
  await page.mouse.up();
}

export const node = (page: Page, name: string) => page.locator(`.rig-node[aria-label="${name}"]`);

export const jackOf = (page: Page, name: string, dir: 'in' | 'out') =>
  node(page, name).locator(`.rig-jack--${dir}`);

/** The menu on the face of the (first) cabinet. */
export const cabinetMenu = (page: Page) =>
  node(page, 'Cabinet').first().getByLabel('Cabinet', { exact: true });

/** A preset's card in the gallery. */
export const presetCard = (page: Page, name: string) =>
  page.getByRole('article', { name, exact: true });

/** Opens a preset from the menu; that closes the gallery, unless the preset is broken. */
export async function openPreset(page: Page, card: Locator): Promise<void> {
  if (!(await page.locator('#presets-panel').isVisible())) {
    await page.locator(':is(#menu-presets, .rig-presets)').click();
  }
  await card.getByRole('button', { name: 'OPEN' }).click();
}

export const lane = (page: Page, name: string) =>
  page
    .locator('.rig-lane-front')
    .filter({ has: page.getByRole('group', { name: `Lane ${name}` }) });

/** Groups nodes into a lane with the keyboard. */
export async function group(page: Page, ...names: string[]): Promise<void> {
  for (const [i, name] of names.entries()) {
    const title = node(page, name).locator('.rig-title');
    await title.click(i === 0 ? {} : { modifiers: ['Shift'] });
  }
  await page.keyboard.press('Control+g');
}

/** A made-up NAM model (no capture of any gear) that plays its input `gain` times as loud. */
export function namFile(name: string, gain: number, metadata: object) {
  const layer = {
    input_size: 1,
    condition_size: 1,
    head_size: 1,
    channels: 1,
    kernel_size: 1,
    dilations: [1],
    activation: { type: 'LeakyReLU', negative_slope: 1 },
    gated: false,
    head_bias: false,
  };
  const model = {
    version: '0.5.4',
    architecture: 'WaveNet',
    config: { layers: [layer], head: null, head_scale: 1 },
    weights: [1, 1, 0, 0, 0, 0, 1, gain],
    sample_rate: 48000,
    metadata,
  };
  return {
    name,
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(JSON.stringify(model)),
  };
}

/** Counts how often the page asks for the microphone. */
export async function countMicrophone(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const devices = navigator.mediaDevices;
    const real = devices.getUserMedia.bind(devices);
    devices.getUserMedia = (constraints) => {
      document.body.dataset.asked = String(Number(document.body.dataset.asked ?? 0) + 1);
      return real(constraints);
    };
  });
  return () => page.evaluate(() => Number(document.body.dataset.asked ?? 0));
}

/** A sound file: a steady tone in a WAV file. */
export function toneFile(name: string, seconds: number, level = 0.5) {
  const rate = 8000;
  const n = seconds * rate;
  const buffer = Buffer.alloc(44 + 2 * n);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + 2 * n, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(2 * rate, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(2 * n, 40);
  for (let i = 0; i < n; i++) {
    const x = level * Math.sin((2 * Math.PI * 220 * i) / rate);
    buffer.writeInt16LE(Math.round(x * 32767), 44 + 2 * i);
  }
  return { name, mimeType: 'audio/wav', buffer };
}

export async function dropFile(page: Page, { name, buffer }: { name: string; buffer: Buffer }) {
  const data = await page.evaluateHandle(
    ([file, bytes]) => {
      const transfer = new DataTransfer();
      const raw = Uint8Array.from(atob(bytes ?? ''), (c) => c.charCodeAt(0));
      transfer.items.add(new File([raw], file ?? ''));
      return transfer;
    },
    [name, buffer.toString('base64')],
  );
  await page.dispatchEvent('body', 'drop', { dataTransfer: data });
}

/** The output's level over half a second; there may be no input to measure. */
export async function heard(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const output = window.__probes?.output;
    if (!output) throw new Error('audio graph not tapped');
    const buf = new Float32Array(output.fftSize);
    let loudest = 0;
    const end = performance.now() + 500;
    while (performance.now() < end) {
      output.getFloatTimeDomainData(buf);
      loudest = Math.max(loudest, Math.sqrt(buf.reduce((sum, v) => sum + v * v, 0) / buf.length));
      await new Promise((r) => setTimeout(r, 20));
    }
    return 20 * Math.log10(Math.max(loudest, 1e-12));
  });
}
