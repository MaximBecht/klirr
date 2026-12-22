// Smoke test: the built app starts, sound flows from the (fake) microphone through the
// engine to the output, and stopping works. It does not judge how the amp sounds; the DSP
// tests in klirr-dsp do that.

import { test as base, expect, type Locator, type Page } from '@playwright/test';
import { NOTE_PEAK } from './signal';

/** Level statistics of one probe (input or output) over a measuring period. */
interface Levels {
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
function installProbes(): void {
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
async function measure(page: Page, ms: number): Promise<{ input: Levels; output: Levels }> {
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

const dbfs = (linear: number) => 20 * Math.log10(Math.max(linear, 1e-12));
/** −1 dBFS, the safety limiter's ceiling (klirr_dsp::limiter::CEILING_DB), plus a hair. */
const CEILING = 10 ** (-1 / 20) + 1e-3;
/** One full loop of the test signal (2 s) plus margin. */
const LOOP_MS = 2500;

const test = base.extend<{ app: Page }>({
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

async function engage(page: Page): Promise<void> {
  await page.locator('#start').click();
  await expect(page.locator('#status-text')).toHaveText('ACTIVE', { timeout: 15_000 });
  await expect(page.locator('#footer-status')).not.toHaveClass(/is-error/);
}

test('engages, processes the microphone and stops', async ({ app: page }) => {
  await engage(page);
  await expect(page.locator('#tube')).toHaveClass(/is-on/);
  await expect(page.locator('#stop')).toBeEnabled();
  // The driver line under the meters shows the sample rate; latency only in the panel.
  await expect(page.locator('#driver-line')).toHaveText(/^Browser audio · \d+(\.\d+)? kHz$/);
  // The panel shows the browser's breakdown, and measuring is possible while engaged.
  await page.locator('#latency').click();
  await expect(page.locator('#latency-info')).toBeVisible();
  await expect(page.locator('#lat-output')).toHaveText(/\d+\.\d ms/);
  await expect(page.locator('#lat-measure')).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('#latency-info')).toBeHidden();
  // With access granted, the fake device shows up by name.
  await expect(page.locator('#input-device option')).not.toHaveCount(1);

  const { input, output } = await measure(page, LOOP_MS);
  // The fake microphone delivers our note…
  expect(input.nonFinite).toBe(0);
  expect(dbfs(input.maxPeak)).toBeGreaterThan(dbfs(NOTE_PEAK) - 3);
  // …and the amp turns it into clearly audible, finite output under the limiter ceiling.
  expect(output.nonFinite).toBe(0);
  expect(dbfs(output.maxRms)).toBeGreaterThan(-30);
  expect(output.maxPeak).toBeLessThanOrEqual(CEILING);
  // During the silent half of the loop the output is silent too: the sound comes from the
  // input, not from the engine itself.
  expect(dbfs(output.minRms)).toBeLessThan(-60);

  await page.locator('#stop').click();
  await expect(page.locator('#status-text')).toHaveText('OFFLINE');
  await expect(page.locator('#start')).toBeEnabled();
  const states = await page.evaluate(() => window.__probes?.contexts.map((c) => c.state));
  expect(states).toEqual(['closed']);
});

test('a latency measurement reports back and the amp plays on', async ({ app: page }) => {
  await engage(page);
  await page.locator('#latency').click();
  await page.locator('#lat-measure').click();
  // The fake microphone is not a loopback, so this ends in an explanation rather than a figure;
  // what matters is that the worklet answers and hands the output back to the amp.
  const detail = page.locator('#lat-measured-detail');
  await expect(detail).not.toHaveText(/Measuring/, { timeout: 15_000 });
  await expect(detail).not.toHaveText('');
  await expect(page.locator('#lat-measure')).toBeEnabled();
  await page.keyboard.press('Escape');
  const { output } = await measure(page, LOOP_MS);
  expect(dbfs(output.maxRms)).toBeGreaterThan(-30);
});

test('a stall the browser catches up on is not counted as a dropout', async ({ app: page }) => {
  await engage(page);
  // A second processor on the same audio thread blocks it once for 150 ms. Chrome's fake
  // output device then renders faster until it has caught up, so no latency is added: the
  // dropout counter must stay at zero. (A real device that falls behind for good is covered
  // by the unit tests.)
  await page.evaluate(async () => {
    const ctx = window.__probes?.contexts[0];
    if (!ctx) throw new Error('no audio context');
    // Past the counter's warm-up, so the stall is not simply ignored.
    while (ctx.currentTime < 3) await new Promise((r) => setTimeout(r, 100));
    const code = `registerProcessor('stall', class extends AudioWorkletProcessor {
      process() {
        if (!this.done) { const end = Date.now() + 150; while (Date.now() < end); this.done = true; }
        return true;
      }
    });`;
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    await ctx.audioWorklet.addModule(url);
    // No outputs: the browser runs it without it being connected to anything.
    new AudioWorkletNode(ctx, 'stall', { numberOfInputs: 1, numberOfOutputs: 0 });
    // Long enough for the counter to settle on a verdict (two windows of a second each).
    await new Promise((r) => setTimeout(r, 3500));
  });
  await expect(page.locator('#driver-line')).not.toHaveText(/dropout/);
  await expect(page.locator('#driver-line')).not.toHaveClass(/is-warning/);
  await page.locator('#latency').click();
  await expect(page.locator('#lat-dropouts')).toHaveText('No dropouts since Engage.');
});

test('with audio off, the latency section offers to engage', async ({ app: page }) => {
  await page.locator('#menu-audio').click();
  const engageHere = page.locator('#audio-lat-engage');
  await expect(engageHere).toBeVisible();
  await engageHere.click();
  await expect(page.locator('#status-text')).toHaveText('ACTIVE', { timeout: 15_000 });
  await expect(engageHere).toBeHidden();
  // The latency rows fill in while audio runs.
  await expect(page.locator('#audio-lat-output')).toHaveText(/\d+\.\d ms/);
});

test('the test tone starts the audio if needed and stops when the settings close', async ({
  app: page,
}) => {
  const tone = page.locator('#test-tone');
  await page.locator('#menu-audio').click();
  // Audio is off: the tone engages first, then plays.
  await expect(tone).toBeEnabled();
  await tone.click();
  await expect(page.locator('#status-text')).toHaveText('ACTIVE', { timeout: 15_000 });
  await expect(tone).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(200); // past the fade in
  // The tone's own node is the last one connected to the output, so the probe hears it alone:
  // a steady sine at −20 dBFS.
  const { output } = await measure(page, 500);
  expect(output.nonFinite).toBe(0);
  expect(Math.abs(dbfs(output.maxPeak) - -20)).toBeLessThan(1);
  expect(dbfs(output.minRms)).toBeGreaterThan(-25);
  await page.keyboard.press('Escape');
  await expect(page.locator('#audio-panel')).toBeHidden();
  await expect(tone).toHaveAttribute('aria-pressed', 'false');
  // The audio it started keeps running.
  await expect(page.locator('#status-text')).toHaveText('ACTIVE');
});

test('bypass passes the dry signal through', async ({ app: page }) => {
  await engage(page);
  await page.locator('#bypass').click();
  await expect(page.locator('#bypass')).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(200); // let the bypass crossfade finish

  const { input, output } = await measure(page, LOOP_MS);
  expect(output.nonFinite).toBe(0);
  // Dry means the output peaks where the input does (within 1 dB).
  expect(Math.abs(dbfs(output.maxPeak) - dbfs(input.maxPeak))).toBeLessThan(1);
});

test('every amp channel produces sound', async ({ app: page }) => {
  await engage(page);
  const buttons = page.locator('#channel button');
  const count = await buttons.count();
  expect(count).toBeGreaterThan(1);
  for (let i = 0; i < count; i++) {
    await buttons.nth(i).click();
    const { output } = await measure(page, LOOP_MS);
    expect(output.nonFinite, `channel ${i}`).toBe(0);
    expect(dbfs(output.maxRms), `channel ${i}`).toBeGreaterThan(-30);
    expect(output.maxPeak, `channel ${i}`).toBeLessThanOrEqual(CEILING);
  }
});

test('the tuner names the note and mutes the amp while it is open', async ({ app: page }) => {
  await page.locator('#menu-tuner').click();
  // Audio is off: the tuner offers to engage.
  await page.locator('#tuner-engage').click();
  await expect(page.locator('#status-text')).toHaveText('ACTIVE', { timeout: 15_000 });
  await expect(page.locator('#tuner-off')).toBeHidden();
  // The fake microphone plucks an A2 (110 Hz) every two seconds: the A string, in tune.
  await expect(page.locator('#tuner-note-name')).toHaveText('A', { timeout: LOOP_MS });
  await expect(page.locator('#tuner-octave')).toHaveText('2');
  await expect(page.locator('#tuner-strings .is-active')).toHaveText('A');
  await expect(page.locator('#tuner-display')).toHaveClass(/is-in-tune/);
  // Mute amp is on by default: nothing reaches the output.
  const muted = await measure(page, LOOP_MS);
  expect(dbfs(muted.input.maxPeak)).toBeGreaterThan(-12);
  expect(dbfs(muted.output.maxPeak)).toBeLessThan(-60);

  // A higher reference makes the same string read flat.
  for (let i = 0; i < 4; i++) await page.locator('#tuner-ref-up').click();
  await expect(page.locator('#tuner-ref')).toHaveText('A4 = 444 Hz');
  await expect(page.locator('#tuner-flat')).toHaveClass(/is-on/, { timeout: LOOP_MS });
  await expect(page.locator('#tuner-cents')).toHaveText(/^−1[56]\.\d ¢$/);

  // Closed, the tuner lets the amp play again.
  await page.keyboard.press('Escape');
  await expect(page.locator('#tuner-panel')).toBeHidden();
  const playing = await measure(page, LOOP_MS);
  expect(dbfs(playing.output.maxRms)).toBeGreaterThan(-30);
});

// ── The rig canvas (behind its flag) ───────────────────────

async function openRig(page: Page): Promise<void> {
  await page.goto('/?rig');
  await expect(page.locator('.rig-node')).toHaveCount(8);
}

/** Drags from the middle of one element to another's, or to a point below it. */
async function drag(page: Page, from: Locator, to: Locator, below = 0): Promise<void> {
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

const node = (page: Page, name: string) => page.locator(`.rig-node[aria-label="${name}"]`);
const jackOf = (page: Page, name: string, dir: 'in' | 'out') =>
  node(page, name).locator(`.rig-jack--${dir}`);

test('the rig plays, and what is patched is what is heard', async ({ app: page }) => {
  await openRig(page);
  await engage(page);
  const playing = await measure(page, LOOP_MS);
  expect(dbfs(playing.output.maxRms)).toBeGreaterThan(-30);

  // Unplugged, the guitar is not heard.
  const gateIn = jackOf(page, 'Noise Gate', 'in');
  await drag(page, gateIn, node(page, 'Noise Gate'), 120);
  await expect(page.locator('.rig-cable')).toHaveCount(6);
  await page.waitForTimeout(300);
  const unplugged = await measure(page, LOOP_MS);
  expect(dbfs(unplugged.output.maxPeak)).toBeLessThan(-60);

  // Past the gate, straight into the amp. The cable that was there makes way.
  await drag(page, jackOf(page, 'Sample Player', 'out'), jackOf(page, 'Amp', 'in'));
  await expect(page.locator('.rig-cable')).toHaveCount(6);
  await expect(node(page, 'Noise Gate')).toHaveClass(/is-unplugged/);
  const past = await measure(page, LOOP_MS);
  expect(past.output.nonFinite).toBe(0);
  expect(dbfs(past.output.maxRms)).toBeGreaterThan(-30);
  expect(past.output.maxPeak).toBeLessThanOrEqual(CEILING);

  // Back to silence, and back to the start.
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(300);
  expect(dbfs((await measure(page, LOOP_MS)).output.maxPeak)).toBeLessThan(-60);
  await page.keyboard.press('Control+z');
  await expect(page.locator('.rig-cable')).toHaveCount(7);
  await expect(page.getByRole('button', { name: 'UNDO' })).toBeDisabled();
  expect(dbfs((await measure(page, LOOP_MS)).output.maxRms)).toBeGreaterThan(-30);
});

test("a node's settings reach the sound", async ({ app: page }) => {
  await openRig(page);
  await engage(page);
  await node(page, 'Output').locator('.rig-title').click();
  const level = page.getByRole('group', { name: 'Selection' }).getByLabel('Level (dB)');
  const before = await measure(page, LOOP_MS);
  await level.fill('-30');
  await level.press('Enter');
  await expect(node(page, 'Output').locator('.knob-value')).toHaveText(/30/);
  await page.waitForTimeout(300);
  const after = await measure(page, LOOP_MS);
  const drop = dbfs(before.output.maxRms) - dbfs(after.output.maxRms);
  expect(drop).toBeGreaterThan(15);
});

/** The highest peak on the left and on the right over a loop of the test signal. */
async function sidePeaks(page: Page): Promise<number[]> {
  return page.evaluate(async (duration) => {
    const sides = window.__probes?.sides ?? [];
    const peaks = sides.map(() => 0);
    const buf = new Float32Array(2048);
    const end = performance.now() + duration;
    while (performance.now() < end) {
      sides.forEach((a, i) => {
        a.getFloatTimeDomainData(buf);
        for (const v of buf) peaks[i] = Math.max(peaks[i] ?? 0, Math.abs(v));
      });
      await new Promise((r) => setTimeout(r, 20));
    }
    return peaks;
  }, LOOP_MS);
}

test('the rig plays in stereo', async ({ app: page }) => {
  await openRig(page);
  await engage(page);
  // A mono rig is heard on both sides.
  for (const peak of await sidePeaks(page)) expect(dbfs(peak)).toBeGreaterThan(-30);

  // A mixer right before the output, turned all the way to the left.
  await page.locator('.rig-cable').nth(5).locator('.rig-cable-hit').click({ force: true });
  const inspector = page.getByRole('group', { name: 'Selection' });
  await expect(inspector).toContainText('Reverb Out → Output In');
  await expect(inspector).toContainText('Mono.');
  await page.getByRole('button', { name: '+ ADD' }).click();
  await page.getByRole('group', { name: 'Add a node' }).getByText('Mixer').click();
  await expect(inspector.getByLabel('Channels')).toHaveValue('stereo');
  await expect(page.locator('.rig-cable.is-stereo')).toHaveCount(1);
  await expect(page.locator('.rig-jack.is-twin')).toHaveCount(2); // both ends of that cable
  await inspector.getByLabel('Pan 1').fill('-100');
  await inspector.getByLabel('Pan 1').press('Enter');
  await page.waitForTimeout(300);
  const [left, right] = await sidePeaks(page);
  expect(dbfs(left ?? 0)).toBeGreaterThan(-30);
  expect(dbfs(right ?? 1)).toBeLessThan(-100);

  // In mono there is nothing to pan.
  await inspector.getByLabel('Channels').selectOption('mono');
  await expect(inspector.getByLabel('Pan 1')).toHaveCount(0);
  await page.waitForTimeout(300);
  for (const peak of await sidePeaks(page)) expect(dbfs(peak)).toBeGreaterThan(-30);
});

/** Furthest the left and right come apart in level while the test signal plays, in dB. */
async function sideDifference(page: Page): Promise<number> {
  return page.evaluate(async (duration) => {
    const sides = window.__probes?.sides ?? [];
    const buf = new Float32Array(2048);
    let furthest = 0;
    const end = performance.now() + duration;
    while (performance.now() < end) {
      const [l = 0, r = 0] = sides.map((a) => {
        a.getFloatTimeDomainData(buf);
        return Math.sqrt(buf.reduce((sum, v) => sum + v * v, 0) / buf.length);
      });
      if (Math.max(l, r) > 0.01) {
        const db = 20 * Math.log10(Math.max(l, 1e-6) / Math.max(r, 1e-6));
        furthest = Math.max(furthest, Math.abs(db));
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return furthest;
  }, LOOP_MS);
}

/** Puts a node into the cable that goes by the name `cable`, and tidies up. */
async function addTo(page: Page, cable: string, name: string): Promise<void> {
  const inspector = page.getByRole('group', { name: 'Selection' });
  for (const c of await page.locator('.rig-cable-hit').all()) {
    await c.click({ force: true });
    if ((await inspector.textContent())?.includes(cable)) break;
  }
  await expect(inspector).toContainText(cable);
  await page.getByRole('button', { name: '+ ADD' }).click();
  await page.getByRole('group', { name: 'Add a node' }).getByText(name, { exact: true }).click();
  await page.getByRole('button', { name: 'TIDY UP' }).click();
  await expect(node(page, name)).not.toHaveClass(/is-unplugged/);
}

test('the pedals play', async ({ app: page }) => {
  test.slow(); // many cables to look through
  await openRig(page);
  const inspector = page.getByRole('group', { name: 'Selection' });
  await addTo(page, 'Noise Gate Out → Amp In', 'Compressor');
  await addTo(page, 'Compressor Out → Amp In', 'Overdrive');
  await addTo(page, 'Overdrive Out → Amp In', 'Fuzz');
  await addTo(page, 'Reverb Out → Output In', 'Chorus');
  await addTo(page, 'Chorus Out → Output In', 'Phaser');
  await addTo(page, 'Phaser Out → Output In', 'Tremolo');

  await engage(page);
  const playing = await measure(page, LOOP_MS);
  expect(playing.output.nonFinite).toBe(0);
  expect(dbfs(playing.output.maxRms)).toBeGreaterThan(-30);
  expect(playing.output.maxPeak).toBeLessThanOrEqual(CEILING);

  // After a stereo chorus the tremolo is in stereo too, so it can take turns between the sides.
  await expect(inspector.getByLabel('Channels')).toHaveValue('stereo');
  for (const [name, value] of [
    ['Rate (Hz)', '2'],
    ['Depth', '10'],
  ] as const) {
    await inspector.getByLabel(name).fill(value);
    await inspector.getByLabel(name).press('Enter');
  }
  await page.waitForTimeout(300);
  const together = await sideDifference(page);
  await node(page, 'Tremolo').getByText('Auto-pan').click();
  await page.waitForTimeout(300);
  const inTurns = await sideDifference(page);
  expect(inTurns).toBeGreaterThan(together + 6);
});

test('the looper records, plays on its own, and does not lose the loop', async ({ app: page }) => {
  test.slow(); // it has to listen to the loop again and again
  await openRig(page);
  await addTo(page, 'Noise Gate Out → Amp In', 'Looper');
  const looper = node(page, 'Looper');
  const says = looper.locator('.rig-readout');
  const press = (name: string) => looper.getByRole('button', { name }).click();
  const rms = async () => dbfs((await measure(page, LOOP_MS)).output.maxRms);
  await expect(says).toHaveText('AUDIO IS OFF');
  await expect(looper.getByRole('button', { name: 'Looper: Record' })).toBeDisabled();

  await engage(page);
  await expect(says).toHaveText('NO LOOP YET');
  await press('Looper: Record');
  await expect(says).toHaveText(/^REC 2\.\d s$/); // long enough to have a note in it
  await press('Looper: Play');
  await expect(says).toHaveText(/^PLAY \d\.\d \/ [23]\.\d s$/);

  // Without the guitar, the loop plays on.
  await drag(page, jackOf(page, 'Looper', 'in'), looper, 160);
  await expect(page.locator('.rig-cable')).toHaveCount(7);
  await expect(says).toHaveText(/^PLAY/);
  expect(await rms()).toBeGreaterThan(-30);

  // A loop cannot change its channels.
  await looper.locator('.rig-title').click();
  const channels = page.getByRole('group', { name: 'Selection' }).getByLabel('Channels');
  await channels.selectOption('stereo');
  await expect(channels).toHaveValue('mono');
  await expect(says).toHaveText(/^PLAY/);

  // Out altogether, it goes on unheard, and is there again when it is plugged in.
  await drag(page, jackOf(page, 'Looper', 'out'), looper, 160);
  await expect(page.locator('.rig-cable')).toHaveCount(6);
  await page.waitForTimeout(300);
  expect(await rms()).toBeLessThan(-60);
  await page.keyboard.press('Control+z');
  await expect(page.locator('.rig-cable')).toHaveCount(7);
  expect(await rms()).toBeGreaterThan(-30);

  // Overdubs, with undo and redo.
  await expect(looper.getByRole('button', { name: 'Undo' })).toBeDisabled();
  await press('Looper: Overdub');
  await expect(says).toHaveText(/^DUB/);
  await press('Looper: Play');
  await press('Undo');
  await press('Redo');
  await expect(looper.getByRole('button', { name: 'Undo' })).toBeEnabled();

  await press('Stop');
  await expect(says).toHaveText(/^STOP/);
  await page.waitForTimeout(1000);
  expect(await rms()).toBeLessThan(-60);
  // Bypassed, it keeps the loop.
  const led = looper.getByRole('button', { name: 'Looper: on or bypassed' });
  await led.click();
  await expect(looper.getByRole('button', { name: 'Looper: Play' })).toBeDisabled();
  await led.click();
  await press('Looper: Play');
  expect(await rms()).toBeGreaterThan(-30);
  await press('Clear');
  await expect(says).toHaveText('NO LOOP YET');

  await page.locator('#stop').click();
  await expect(says).toHaveText('AUDIO IS OFF');
});

/** Puts a node into the cable `index`. */
async function addInto(page: Page, index: number, name: string): Promise<void> {
  // In its middle, which is not the middle of its bounding box when it goes to another row.
  const { x, y } = await page
    .locator('.rig-cable-hit')
    .nth(index)
    .evaluate((e) => {
      const path = e as unknown as SVGPathElement;
      const middle = path.getPointAtLength(path.getTotalLength() / 2);
      const { x, y } = middle.matrixTransform(path.getScreenCTM() ?? undefined);
      return { x, y };
    });
  await page.mouse.click(x, y);
  await page.getByRole('button', { name: '+ ADD' }).click();
  await page.getByRole('group', { name: 'Add a node' }).getByText(name, { exact: true }).click();
  await expect(node(page, name)).toHaveCount(1);
}

test('analyzers show the signal, freeze, and leave the sound alone', async ({ app: page }) => {
  await openRig(page);
  await addInto(page, 0, 'Level'); // after the input
  await addInto(page, 5, 'Spectrum'); // further on
  await expect(page.locator('.rig-node.is-unplugged')).toHaveCount(0);
  const level = node(page, 'Level');
  const spectrum = node(page, 'Spectrum');
  const picture = (l: Locator) =>
    l.locator('canvas').evaluate((c) => (c as HTMLCanvasElement).toDataURL());

  await engage(page);
  // The input's peak, to the dB: the note is at -6 dB.
  await expect(level.locator('.rig-readout')).toHaveText(/^PEAK −6\.\d {2}AVG −\d+\.\d$/);
  // The note is an A, and so are its first harmonics but one.
  await expect(spectrum.locator('.rig-readout')).toHaveText(/(110|220|330|440) Hz {2}[AE]\d/);
  for (const n of [level, spectrum]) {
    const before = await picture(n);
    await expect.poll(() => picture(n)).not.toBe(before);
  }

  // Frozen, the picture stays, and the sound goes on.
  await spectrum.getByRole('button', { name: 'Freeze' }).click();
  await page.waitForTimeout(300);
  const frozen = await picture(spectrum);
  expect(dbfs((await measure(page, LOOP_MS)).output.maxRms)).toBeGreaterThan(-30);
  expect(await picture(spectrum)).toBe(frozen);
  // Pointing at it reads a frequency.
  await spectrum.locator('canvas').hover();
  await expect(spectrum.locator('.rig-readout')).toHaveText(/^7\d\d Hz/);
  await page.mouse.move(0, 0);

  // Without a signal, a picture goes blank, but not the frozen one.
  await page.locator('#stop').click();
  await expect(level.locator('.rig-readout')).toHaveText('PEAK –  AVG –');
  expect(await picture(spectrum)).toBe(frozen);
});

test('the stereo analyzer finds the louder side', async ({ app: page }) => {
  await openRig(page);
  await addTo(page, 'Reverb Out → Output In', 'Mixer');
  await addTo(page, 'Mixer Out → Output In', 'Stereo');
  const readout = node(page, 'Stereo').locator('.rig-readout');
  await engage(page);
  await expect(readout).toHaveText('CENTERED0.0 dB IN MONO');
  await node(page, 'Mixer').locator('.rig-title').click();
  const pan = page.getByRole('group', { name: 'Selection' }).getByLabel('Pan 1');
  await pan.fill('-50');
  await pan.press('Enter');
  await expect(readout).toHaveText(/^LEFT 6\.\d dB LOUDER−0\.\d dB IN MONO$/);
  await pan.fill('-100');
  await pan.press('Enter');
  await expect(readout).toHaveText('LEFT ONLY−3.0 dB IN MONO', { timeout: 15_000 });
});

test('compare shows what is different', async ({ app: page }) => {
  test.slow(); // many cables to look through
  await openRig(page);
  await addTo(page, 'Sample Player Out → Noise Gate In', 'A/B-Y');
  await addTo(page, 'A/B-Y A → Noise Gate In', 'Compare');
  const compare = node(page, 'Compare');
  const readout = compare.locator('.rig-readout');
  await engage(page);
  await expect(readout).toHaveText('NO SIGNAL AT B');
  const b = compare.locator('[data-port="in2"]');
  const boxB = node(page, 'A/B-Y').locator('[data-port="out_b"]');
  await drag(page, boxB, b);
  await expect(readout).toHaveText('SAME LEVELIN TIME', { timeout: 15_000 });

  // Behind the amp and the cabinet, what they do.
  await node(page, 'Amp').getByText('Crunch').click();
  await compare.locator('.rig-title').click();
  await page.keyboard.press('Delete');
  const boxA = node(page, 'A/B-Y').locator('[data-port="out_a"]');
  await drag(page, boxA, jackOf(page, 'Noise Gate', 'in'));
  await addTo(page, 'Cabinet Out → Delay In', 'Compare');
  await drag(page, boxB, b);
  await expect(readout).toHaveText(/^A \d+\.\d dB (LOUDER|QUIETER)/, { timeout: 15_000 });
  expect(dbfs((await measure(page, LOOP_MS)).output.maxRms)).toBeGreaterThan(-30);
  await compare.locator('canvas').hover();
  await expect(readout).toHaveText(/^7\d\d Hz {2}A \d+\.\d dB (LOUDER|QUIETER)$/);
});

test('the oscilloscope shows the wave', async ({ app: page }) => {
  await openRig(page);
  await addTo(page, 'Amp Out → Cabinet In', 'Oscilloscope');
  const scope = node(page, 'Oscilloscope');
  await engage(page);
  // Two waves of the note, an A with 110 Hz, take 18 ms.
  await expect(scope.locator('.rig-readout')).toHaveText(/^PEAK −?\d+\.\d20 ms$/);

  // Switched for another analyzer, it stays in its cable.
  await scope.locator('.rig-title').click();
  await page.getByRole('group', { name: 'Selection' }).getByLabel('Model').selectOption('Level');
  await expect(scope).toHaveCount(0);
  await expect(node(page, 'Level').locator('.rig-readout')).toHaveText(/^PEAK −?\d+\.\d/);
});

test('nodes can be added, copied, moved and kept', async ({ app: page }) => {
  await openRig(page);
  // Into a cable: the node is plugged in on both sides.
  await page.locator('.rig-cable').first().locator('.rig-cable-hit').click({ force: true });
  const inspector = page.getByRole('group', { name: 'Selection' });
  await expect(inspector).toContainText('→');
  await page.getByRole('button', { name: '+ ADD' }).click();
  await page.getByRole('group', { name: 'Add a node' }).getByText('EQ').click();
  await expect(page.locator('.rig-node')).toHaveCount(9);
  await expect(page.locator('.rig-cable')).toHaveCount(8);
  await expect(node(page, 'EQ')).not.toHaveClass(/is-unplugged/);

  // Copied with the keyboard; the copy is selected and goes away with Delete.
  await page.getByRole('button', { name: 'TIDY UP' }).click();
  await node(page, 'EQ').locator('.rig-title').click();
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Control+v');
  await expect(node(page, 'EQ')).toHaveCount(2);
  await page.keyboard.press('Delete');
  await expect(node(page, 'EQ')).toHaveCount(1);

  // Moved and back.
  const place = () => node(page, 'Output').evaluate((e) => e.style.transform);
  const start = await place();
  await drag(page, node(page, 'Output').locator('.rig-title'), node(page, 'Output'), 120);
  expect(await place()).not.toBe(start);
  await page.keyboard.press('Control+z');
  expect(await place()).toBe(start);

  // The rig is still there after a reload; without the flag, so is the amp.
  await page.waitForTimeout(500);
  await page.reload();
  await expect(page.locator('.rig-node')).toHaveCount(9);
  await page.goto('/');
  await expect(page.locator('#knobs')).toBeVisible();
  await expect(page.locator('.rig-node')).toHaveCount(0);
});

/** The menu on the face of the (first) cabinet. */
const cabinetMenu = (page: Page) =>
  node(page, 'Cabinet').first().getByLabel('Cabinet', { exact: true });

/** A preset's card in the gallery. */
const presetCard = (page: Page, name: string) => page.getByRole('article', { name, exact: true });

/** Opens a preset from the menu; that closes the gallery, unless the preset is broken. */
async function openPreset(page: Page, card: Locator): Promise<void> {
  if (!(await page.locator('#presets-panel').isVisible())) {
    await page.locator('#menu-presets').click();
  }
  await card.getByRole('button', { name: 'OPEN' }).click();
}

test('rig presets that cannot open in full say so', async ({ app: page }) => {
  await page.evaluate(() => {
    const cab = { id: 'cab', type: 'cab', x: 0, y: 0, params: { cabinet: 3 } };
    localStorage.setItem(
      'klirr.rig-presets.v1',
      JSON.stringify([
        { name: 'Broken', rig: { nodes: 'none' } },
        { name: 'My IR', rig: { nodes: [cab] } },
        {
          name: 'My model',
          rig: { nodes: [{ id: 'amp', type: 'nam:0', x: 0, y: 0, config: { name: 'Plexi' } }] },
        },
      ]),
    );
  });
  await openRig(page);
  const panel = page.locator('#presets-panel');
  const status = page.locator('#footer-status');
  await openPreset(page, presetCard(page, 'Broken'));
  await expect(status).toHaveText('Could not load Broken: there is no usable rig in it.');
  await expect(panel).toBeVisible();
  await expect(presetCard(page, 'Broken')).not.toHaveClass(/is-current/);
  await expect(page.locator('.rig-node')).toHaveCount(8);
  // From before impulse responses were kept: the cabinet goes back to the default.
  await openPreset(page, presetCard(page, 'My IR'));
  await expect(panel).toBeHidden();
  await expect(status).toContainText('It uses a cabinet IR that is not here');
  await expect(page.locator('.rig-node')).toHaveCount(1);
  await expect(cabinetMenu(page).locator('option:checked')).toHaveText('1×12 combo');
  // Without the model, its node stays, and says so.
  await openPreset(page, presetCard(page, 'My model'));
  await expect(status).toContainText('It uses a NAM model that is not here');
  await expect(node(page, 'Plexi')).toHaveClass(/is-missing/);
});

test('presets keep rigs, and the amp leaves them alone', async ({ app: page }) => {
  const menu = page.locator('#menu-presets');
  const select = page.locator('#preset-select');
  const name = page.locator('#preset-name');
  const save = page.locator('#preset-save');
  const status = page.locator('#footer-status');

  // An amp preset, saved at the amp.
  await menu.click();
  await name.fill('Lead');
  await save.click();
  await expect(status).toHaveText('Preset saved: Lead');

  // On the canvas it opens as the default rig. A rig of the same name is another preset.
  await openRig(page);
  await page.locator('.rig-cable').first().locator('.rig-cable-hit').click({ force: true });
  await page.getByRole('button', { name: '+ ADD' }).click();
  await page.getByRole('group', { name: 'Add a node' }).getByText('EQ').click();
  await expect(page.locator('.rig-node')).toHaveCount(9);
  await menu.click();
  await name.fill('Lead');
  await expect(save).toHaveText('SAVE');
  await save.click();
  await expect(status).toHaveText('Preset saved: Lead');
  const lead = presetCard(page, 'Lead');
  const ampLead = lead.filter({ hasText: 'Amp preset' });
  const rigLead = lead.filter({ hasNotText: 'Amp preset' });
  await expect(lead).toHaveCount(2);
  await expect(select).toBeHidden(); // the cards are in its place
  await openPreset(page, ampLead);
  await expect(page.locator('.rig-node')).toHaveCount(8);
  await openPreset(page, rigLead);
  await expect(page.locator('.rig-node')).toHaveCount(9);
  await expect(page.locator('.rig-cable')).toHaveCount(8);

  // Loading is one step to undo.
  await page.getByRole('button', { name: 'UNDO' }).click();
  await expect(page.locator('.rig-node')).toHaveCount(8);

  // The amp shows its own presets only; saving and deleting there leaves the rig.
  await page.goto('/');
  await menu.click();
  await expect(select.locator('option')).toHaveText(['Choose a preset…', 'Lead']);
  await select.selectOption('amp:Lead');
  await name.fill('Other');
  await save.click();
  await select.selectOption('amp:Lead');
  await page.locator('#preset-delete').click();
  await page.locator('#preset-delete').click();
  await expect(status).toHaveText('Preset deleted: Lead');
  await page.goto('/?rig');
  await menu.click();
  await expect(lead).toHaveCount(1);
  await expect(presetCard(page, 'Other')).toHaveCount(1);
  await openPreset(page, rigLead);
  await expect(page.locator('.rig-node')).toHaveCount(9);

  // A card is deleted at the second click; what comes with Klirr cannot be.
  await menu.click();
  await rigLead.getByRole('button', { name: 'DELETE' }).click();
  await rigLead.getByRole('button', { name: 'SURE?' }).click();
  await expect(status).toHaveText('Preset deleted: Lead');
  await expect(lead).toHaveCount(0);
  await expect(page.locator('.gallery-delete')).toHaveCount(1);
});

test('presets can be heard one after the other, and undo brings the rig back', async ({
  app: page,
}) => {
  await openRig(page);
  const asked = await countMicrophone(page);
  await page.locator('.rig-presets').click();
  const listenTo = async (name: string) => {
    const card = presetCard(page, name);
    await card.getByRole('button', { name: 'LISTEN' }).click();
    await expect(card.getByRole('button', { name: 'STOP' })).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(300);
    expect(await heard(page), name).toBeGreaterThan(-40);
  };
  await listenTo('Crystal Clean');
  await listenTo('Heavy Riffs');
  await expect(page.locator('.gallery-card.is-playing')).toHaveCount(1);
  expect(await asked()).toBe(0);
  await presetCard(page, 'Heavy Riffs').getByRole('button', { name: 'STOP' }).click();
  await expect(page.locator('.gallery-card.is-playing')).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(page.locator('.rig-lane')).toHaveCount(1);
  await page.getByRole('button', { name: 'UNDO' }).click();
  await expect(page.locator('.rig-lane')).toHaveCount(0);
  await expect(page.locator('.rig-node')).toHaveCount(8);
  await expect(page.getByRole('button', { name: 'UNDO' })).toBeDisabled();
});

test('the first visit gets a tour, once, and Help has it again', async ({ app: page }) => {
  await page.evaluate(() => {
    sessionStorage.setItem('first-visit', '');
    localStorage.clear();
  });
  await openRig(page);
  const tour = page.locator('.tour-card');
  const title = tour.getByRole('heading');
  const next = tour.getByRole('button', { name: 'NEXT' });
  await expect(title).toHaveText('This is your rig');
  await tour.getByRole('button', { name: 'SHOW ME' }).click();
  await expect(title).toHaveText('Hear it first');
  await next.click();

  // What it is about can be tried right there.
  await expect(title).toHaveText('The red light is a switch');
  await page.getByRole('button', { name: 'Amp: on or bypassed' }).first().click();
  await expect(tour.locator('.tour-done')).toHaveText('✓ That’s it');
  await next.click();
  await next.click();
  await expect(title).toHaveText('Start from a great sound');
  await page.locator('.rig-presets').click();
  await expect(tour).toBeHidden(); // the gallery comes first
  await page.keyboard.press('Escape');
  await expect(tour.locator('.tour-done')).toHaveText('✓ That’s it');
  await tour.getByRole('button', { name: 'SKIP TOUR' }).click();
  await expect(tour).toHaveCount(0);

  await openRig(page);
  await expect(tour).toHaveCount(0);
  await page.locator('#menu-help').click();
  await page.getByRole('button', { name: 'TAKE THE TOUR' }).click();
  await expect(title).toHaveText('This is your rig');
  await tour.getByRole('button', { name: 'SHOW ME' }).press('Escape');
  await expect(tour).toHaveCount(0);
});

const lane = (page: Page, name: string) =>
  page
    .locator('.rig-lane-front')
    .filter({ has: page.getByRole('group', { name: `Lane ${name}` }) });

/** Groups nodes into a lane with the keyboard. */
async function group(page: Page, ...names: string[]): Promise<void> {
  for (const [i, name] of names.entries()) {
    const title = node(page, name).locator('.rig-title');
    await title.click(i === 0 ? {} : { modifiers: ['Shift'] });
  }
  await page.keyboard.press('Control+g');
}

test('a lane holds part of the rig, closes and opens, and the sound goes through it', async ({
  app: page,
}) => {
  await openRig(page);
  await engage(page);
  await group(page, 'Noise Gate', 'Amp');
  const front = lane(page, 'Lane');
  await expect(front).toHaveCount(1);
  await expect(page.locator('.rig-cable')).toHaveCount(9);
  expect(dbfs((await measure(page, LOOP_MS)).output.maxRms)).toBeGreaterThan(-30);

  // Closed: its contents are out of sight, but still heard.
  await page.getByRole('button', { name: 'Close lane Lane' }).click();
  await expect(page.locator('.rig-node')).toHaveCount(6);
  await expect(page.locator('.rig-cable')).toHaveCount(6);
  expect(dbfs((await measure(page, LOOP_MS)).output.maxRms)).toBeGreaterThan(-30);

  // Unplugged at its own jack, it is not.
  await drag(page, front.locator('.rig-jack--in:not(.rig-jack--inner)'), front, 150);
  await expect(page.locator('.rig-cable')).toHaveCount(5);
  await page.waitForTimeout(300);
  expect(dbfs((await measure(page, LOOP_MS)).output.maxPeak)).toBeLessThan(-60);

  // Plugged in again. Opened with a double click, its inner jacks unplug too.
  await drag(
    page,
    jackOf(page, 'Sample Player', 'out'),
    front.locator('.rig-jack--in:not(.rig-jack--inner)'),
  );
  await expect(page.locator('.rig-cable')).toHaveCount(6);
  await front.locator('.rig-title').dblclick();
  await expect(page.locator('.rig-node')).toHaveCount(8);
  await drag(page, front.locator('.rig-jack--in.rig-jack--inner'), node(page, 'Noise Gate'), 110);
  await expect(page.locator('.rig-cable')).toHaveCount(8);
  await page.waitForTimeout(300);
  expect(dbfs((await measure(page, LOOP_MS)).output.maxPeak)).toBeLessThan(-60);
  await drag(
    page,
    jackOf(page, 'Noise Gate', 'in'),
    front.locator('.rig-jack--in.rig-jack--inner'),
  );
  await expect(page.locator('.rig-cable')).toHaveCount(9);
  expect(dbfs((await measure(page, LOOP_MS)).output.maxRms)).toBeGreaterThan(-30);

  // It is still there after a reload.
  await page.waitForTimeout(500);
  await page.reload();
  await expect(front).toHaveCount(1);
  await front.locator('.rig-lane-head').click();
  await page.getByRole('button', { name: 'UNGROUP' }).click();
  await expect(front).toHaveCount(0);
  await expect(page.locator('.rig-cable')).toHaveCount(7);
});

test('a lane can be bypassed', async ({ app: page }) => {
  await openRig(page);
  await engage(page);
  const front = lane(page, 'Lane');
  const inspector = page.getByRole('group', { name: 'Selection' });
  const led = front.getByRole('button', { name: 'Lane: on or bypassed' });
  const footswitch = front.getByRole('button', { name: 'Lane: footswitch' });
  const level = async () => {
    await page.waitForTimeout(300);
    return dbfs((await measure(page, LOOP_MS)).output.maxRms);
  };
  const close = (a: number, b: number) => {
    expect(Math.abs(a - b)).toBeLessThan(1.5);
  };
  // What it should sound like bypassed: as if every node in it were.
  const lights = ['Noise Gate', 'Amp'].map((name) => node(page, name).locator('.rig-led'));
  for (const light of lights) await light.click();
  const past = await level();
  for (const light of lights) await light.click();
  await group(page, 'Noise Gate', 'Amp');
  await expect(led).toHaveAttribute('aria-pressed', 'true');
  await expect(footswitch).toBeHidden();
  await inspector.getByRole('button', { name: 'CLOSE' }).click();
  await expect(footswitch).toBeVisible();
  const on = await level();
  await footswitch.click();
  await expect(led).toHaveAttribute('aria-pressed', 'false');
  await expect(inspector.getByRole('button', { name: 'BYPASS' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(Math.abs(on - past)).toBeGreaterThan(3);
  close(await level(), past);
  await inspector.getByLabel('When bypassed').selectOption('Cut off');
  close(await level(), past);
  await led.click();
  close(await level(), on);

  // The light is where it is on a node: in the corner of the title bar.
  const corner = async (item: Locator, light: Locator) => {
    const a = await item.boundingBox();
    const b = await light.boundingBox();
    if (!a || !b) throw new Error('not shown');
    return [a.x + a.width - b.x - b.width, b.y - a.y].map(Math.round);
  };
  const cab = node(page, 'Cabinet');
  expect(await corner(front, led)).toEqual(await corner(cab, cab.locator('.rig-led')));

  // Only with one way in and one way out.
  await inspector.getByRole('button', { name: '+ OUT' }).click();
  await expect(led).toBeHidden();
  await expect(footswitch).toBeHidden();
});

test('lanes nest, by dragging, and get jacks and names', async ({ app: page }) => {
  await openRig(page);
  await group(page, 'Noise Gate', 'Amp');
  const inspector = page.getByRole('group', { name: 'Selection' });
  await inspector.getByLabel('Name').fill('Front');
  await inspector.getByLabel('Name').press('Enter');
  await expect(lane(page, 'Front')).toHaveCount(1);
  await inspector.getByRole('button', { name: '+ OUT' }).click();
  const outs = lane(page, 'Front').locator('.rig-jack--out:not(.rig-jack--inner)');
  await expect(outs).toHaveCount(2);
  await inspector.getByRole('button', { name: 'Remove jack Out 2' }).click();
  await expect(outs).toHaveCount(1);

  // A lane dragged into another by its title bar; the lane it would go into is marked.
  await group(page, 'Reverb');
  const inner = lane(page, 'Lane');
  await inner.getByRole('button', { name: 'Close lane' }).click();
  const grip = await inner.locator('.rig-lane-count').boundingBox();
  const target = await lane(page, 'Front').boundingBox();
  if (!grip || !target) throw new Error('not on the page');
  await page.mouse.move(grip.x + 4, grip.y + 4);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2, target.y + target.height - 12, { steps: 8 });
  await expect(page.locator('.rig-lane.is-entered')).toHaveCount(1);
  await page.mouse.up();
  await expect(page.locator('.rig-lane.is-entered')).toHaveCount(0);
  // Connected as it was, through jacks of the lane it is in now.
  await expect(page.locator('.rig-node.is-unplugged')).toHaveCount(0);
  await expect(outs).toHaveCount(2);
  // Closing the outer lane hides the inner one.
  await page.getByRole('button', { name: 'Close lane Front' }).click();
  await expect(page.locator('.rig-lane-front')).toHaveCount(1);
  await expect(lane(page, 'Front').locator('.rig-lane-count')).toHaveText('3');
  for (let i = 0; i < 2; i++) await page.keyboard.press('Control+z');
  await expect(page.locator('.rig-lane-front')).toHaveCount(2);
  await expect(page.locator('.rig-node')).toHaveCount(7);
});

test('a lane gets the jacks it needs, and loses them again', async ({ app: page }) => {
  await openRig(page);
  await group(page, 'Noise Gate', 'Amp', 'Cabinet');
  const front = lane(page, 'Lane');
  const jacks = front.locator('.rig-jack-label');
  const unplugged = page.locator('.rig-node.is-unplugged');
  await expect(jacks).toHaveText(['In', 'Out']);

  // The amp goes out of the middle of the lane, and back.
  const title = node(page, 'Amp').locator('.rig-title');
  const bar = front.locator('.rig-lane-head');
  const size = await front.boundingBox();
  if (!size) throw new Error('not on the page');
  await drag(page, title, bar, size.height + 10);
  await expect(jacks).toHaveText(['In', 'In 2', 'Out', 'Out 2']);
  await expect(unplugged).toHaveCount(0);
  await drag(page, title, bar, 90);
  await expect(jacks).toHaveText(['In', 'Out']);
  await expect(unplugged).toHaveCount(0);

  // A cable from in the lane, whose jack is shown before it is there.
  const out = jackOf(page, 'Cabinet', 'out');
  await drag(page, out, node(page, 'Cabinet'), 100);
  const ghosts = page.locator('.rig-ghosts');
  const from = await out.boundingBox();
  const to = await jackOf(page, 'Reverb', 'in').boundingBox();
  if (!from || !to) throw new Error('not on the page');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await expect(ghosts).toBeVisible();
  await expect(jacks).toHaveText(['In', 'Out']);
  await page.mouse.up();
  await expect(ghosts).toBeHidden();
  await expect(jacks).toHaveText(['In', 'Out', 'Out 2']);
  await expect(node(page, 'Delay')).toHaveClass(/is-unplugged/);
  await expect(unplugged).toHaveCount(1);

  // Unplugged on both sides, the jack goes.
  await drag(page, jackOf(page, 'Reverb', 'in'), node(page, 'Reverb'), 110);
  await expect(jacks).toHaveText(['In', 'Out', 'Out 2']);
  await drag(page, out, node(page, 'Cabinet'), 100);
  await expect(jacks).toHaveText(['In', 'Out']);

  // A jack's own menu names and removes it.
  const jack = front.locator('.rig-jack--out.rig-jack--inner');
  await jack.click({ button: 'right' });
  const name = page.getByLabel('Jack name');
  await expect(name).toHaveValue('Out');
  await name.fill('Wet');
  await name.press('Enter');
  await expect(jacks).toHaveText(['In', 'Wet']);
  await jack.click({ button: 'right' });
  await page.getByRole('button', { name: 'REMOVE JACK', exact: true }).click();
  await expect(jacks).toHaveText(['In']);
});

test('lanes go from rig to rig: saved, or copied', async ({ app: page, context }) => {
  await openRig(page);
  await group(page, 'Noise Gate', 'Amp');
  const inspector = page.getByRole('group', { name: 'Selection' });
  await inspector.getByLabel('Name').fill('Front');
  await inspector.getByLabel('Name').press('Enter');
  await inspector.getByRole('button', { name: 'SAVE LANE' }).click();
  await expect(page.locator('#footer-status')).toHaveText('Lane saved: Front');
  await expect(inspector.getByRole('button', { name: 'UPDATE SAVED LANE' })).toBeVisible();
  await lane(page, 'Front').locator('.rig-title').click();
  await page.keyboard.press('Control+c');

  // Into another rig, in another tab. The tabs share their storage: the first one, which saves
  // its rig a little later, must be done before the second one starts by clearing it.
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('klirr.rig.v1')))
    .toContain('"Front"');
  const other = await context.newPage();
  await other.addInitScript(() => {
    localStorage.removeItem('klirr.rig.v1');
  });
  await openRig(other);
  await other.keyboard.press('Control+v');
  await expect(lane(other, 'Front')).toHaveCount(1);
  await expect(other.locator('.rig-node')).toHaveCount(10);
  await other.keyboard.press('Control+z');
  await expect(lane(other, 'Front')).toHaveCount(0);

  // The saved one, into a cable.
  await other.locator('.rig-cable').first().locator('.rig-cable-hit').click({ force: true });
  await other.getByRole('button', { name: '+ ADD' }).click();
  const menu = other.getByRole('group', { name: 'Add a node' });
  await menu.getByRole('row', { name: 'Lane Front' }).click();
  await expect(lane(other, 'Front')).toHaveCount(1);
  await expect(other.locator('.rig-node.is-unplugged')).toHaveCount(0);
  await expect(other.locator('.rig-cable')).toHaveCount(11);

  // Deleted from the library, it stays in the rig.
  await other.getByRole('button', { name: '+ ADD' }).click();
  await menu.getByRole('row', { name: 'Lane Front' }).hover();
  await menu.getByRole('button', { name: 'Delete saved lane Front' }).click();
  await menu.getByRole('button', { name: 'Really delete saved lane Front' }).click();
  await expect(menu.getByText('Front')).toHaveCount(0);
  await expect(lane(other, 'Front')).toHaveCount(1);
});

test('the browser never gets Ctrl+G, which would open its search', async ({ app: page }) => {
  await openRig(page);
  await page.evaluate(() => {
    const w = window as unknown as { leaked: number };
    w.leaked = 0;
    window.addEventListener('keydown', (e) => {
      if (e.key.toLowerCase() === 'g' && !e.defaultPrevented) w.leaked++;
    });
  });
  const leaked = () => page.evaluate(() => (window as unknown as { leaked: number }).leaked);
  const lanes = page.locator('.rig-lane-front');
  const inspector = page.getByRole('group', { name: 'Selection' });

  // From a menu on a node.
  await node(page, 'Cabinet').locator('.rig-title').click();
  await node(page, 'Cabinet').locator('select').focus();
  await page.keyboard.press('Control+g');
  await expect(lanes).toHaveCount(1);

  // From a field, whose text is kept; and back.
  await inspector.getByLabel('Name').fill('Speaker');
  await page.keyboard.press('Control+g');
  await expect(lane(page, 'Speaker')).toHaveCount(1);
  await expect(lanes).toHaveCount(2);
  await inspector.getByLabel('Name').focus();
  await page.keyboard.press('Control+Shift+g');
  await expect(lanes).toHaveCount(1);

  // With nothing selected, and behind an open panel, it does nothing.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+g');
  await page.getByRole('button', { name: 'HELP' }).click();
  await page.keyboard.press('Control+g');
  await expect(lanes).toHaveCount(1);
  expect(await leaked()).toBe(0);
});

test('the Add menu opens on the canvas, on a cable and where a cable is let go', async ({
  app: page,
}) => {
  await openRig(page);
  const menu = page.getByRole('group', { name: 'Add a node' });
  const field = menu.getByRole('combobox');
  const rows = menu.getByRole('row');
  const on = menu.locator('.rig-menu-row.is-on');
  const cables = page.locator('.rig-cable');
  const plus = page.locator('.rig-plus');
  const output = node(page, 'Output');
  const box = await output.boundingBox();
  const canvas = await page.locator('.rig-canvas').boundingBox();
  if (!box || !canvas) throw new Error('not on the page');
  const empty = { x: box.x + box.width + 80, y: box.y + 40 };

  // A double click unplugs a cable; a plug dragged out of its jack does too, with no menu.
  await cables.nth(5).locator('.rig-cable-hit').dblclick({ force: true });
  await expect(cables).toHaveCount(6);
  await expect(output).toHaveClass(/is-unplugged/);
  await page.keyboard.press('Control+z');
  await drag(page, jackOf(page, 'Output', 'in'), output, 120);
  await expect(cables).toHaveCount(6);
  await expect(menu).toBeHidden();

  // A new cable has a plus where letting go of it opens the menu. A click beside the menu
  // drops the cable.
  const out = await jackOf(page, 'Reverb', 'out').boundingBox();
  if (!out) throw new Error('not on the page');
  const pull = async () => {
    await page.mouse.move(out.x + out.width / 2, out.y + out.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
    await expect(plus).toBeHidden(); // on a node
    await page.mouse.move(empty.x, empty.y, { steps: 4 });
    await expect(plus).toBeVisible();
    await page.mouse.up();
    await expect(field).toBeFocused();
    await expect(plus).toBeVisible();
  };
  await pull();
  await expect(rows.filter({ hasText: 'Output' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'Input' })).toHaveCount(0); // nothing to plug into
  await page.mouse.click(canvas.x + 20, canvas.y + canvas.height - 20);
  await expect(menu).toBeHidden();
  await expect(plus).toBeHidden();
  await expect(cables).toHaveCount(6);

  // Chosen with the keyboard, the node is plugged in, in one step.
  await pull();
  await field.fill('ped eq');
  await expect(rows).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(menu).toBeHidden();
  await expect(node(page, 'EQ')).toBeVisible();
  await expect(cables).toHaveCount(7);
  await page.keyboard.press('Control+z');
  await expect(node(page, 'EQ')).toHaveCount(0);
  await expect(cables).toHaveCount(6);

  // On the empty canvas, with the right button: everything is there.
  await page.mouse.click(empty.x, empty.y, { button: 'right' });
  await expect(rows.filter({ hasText: 'Input' })).toHaveCount(1);
  await field.fill('zzz');
  await expect(rows).toHaveCount(0);
  await expect(menu.getByRole('status')).toHaveText('Nothing found');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  // On a cable: into it. The highlight moves with the arrow keys and the wheel.
  await cables.first().locator('.rig-cable-hit').click({ button: 'right', force: true });
  await expect(rows.filter({ hasText: 'Output' })).toHaveCount(0);
  await expect(on).toContainText('Noise Gate');
  await page.keyboard.press('ArrowDown');
  await expect(on).toContainText('Compressor');
  await page.mouse.wheel(0, 100);
  await expect(on).toContainText('Overdrive');
  await page.mouse.wheel(0, 100);
  await expect(on).toContainText('Fuzz');
  await page.mouse.wheel(0, 100);
  await expect(on).toContainText('Chorus');
  await page.keyboard.press('Enter');
  await expect(node(page, 'Chorus')).toBeVisible();
  await expect(cables).toHaveCount(7);
});

test('the Add menu stays inside a low window, and scrolls', async ({ app: page }) => {
  await page.setViewportSize({ width: 1280, height: 320 });
  await openRig(page);
  await page.getByRole('button', { name: '+ ADD' }).click();
  const menu = page.getByRole('group', { name: 'Add a node' });
  const frame = menu.locator('.rig-menu-frame');
  const box = await menu.boundingBox();
  if (!box) throw new Error('not on the page');
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(320);
  await expect(frame).toHaveClass(/has-below/);
  await expect(frame).not.toHaveClass(/has-above/);
  const rows = menu.getByRole('row');
  const last = rows.last();
  await expect(last).not.toBeInViewport();
  const presses = (await rows.count()) - 1;
  for (let i = 0; i < presses; i++) await page.keyboard.press('ArrowDown');
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(last).toHaveClass(/is-on/);
  await expect(frame).toHaveClass(/has-above/);
  await expect(frame).not.toHaveClass(/has-below/);
});

/** A made-up NAM model (no capture of any gear) that plays its input `gain` times as loud. */
function namFile(name: string, gain: number, metadata: object) {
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

test('NAM models are loaded, played and kept', async ({ app: page }) => {
  test.slow(); // it listens often
  const picker = page.getByLabel('NAM model files');
  const status = page.locator('#footer-status');
  const inspector = page.getByRole('group', { name: 'Selection' });
  const menu = page.getByRole('group', { name: 'Add a node' });
  const add = page.getByRole('button', { name: '+ ADD' });
  const loud = namFile('Loud Amp.nam', 4, { gear_type: 'amp', input_level_dbu: 12 });
  await openRig(page);
  await engage(page);

  // In place of the selected amp. This one is silent.
  await node(page, 'Amp').locator('.rig-title').click();
  await picker.setInputFiles(namFile('Silent Amp.nam', 0, { gear_type: 'amp_cab' }));
  await expect(status).toContainText('NAM model loaded: Silent Amp. It has its cabinet in it');
  await expect(node(page, 'Silent Amp')).toBeVisible();
  await expect(node(page, 'Amp')).toHaveCount(0);
  await expect(page.locator('.rig-node.is-unplugged')).toHaveCount(0);
  await page.waitForTimeout(1000); // the delay and the reverb of the amp before it
  expect(dbfs((await measure(page, LOOP_MS)).output.maxPeak)).toBeLessThan(-50);

  // This one is not.
  await picker.setInputFiles(loud);
  await expect(node(page, 'Loud Amp')).toBeVisible();
  const playing = await measure(page, LOOP_MS);
  expect(playing.output.nonFinite).toBe(0);
  expect(dbfs(playing.output.maxRms)).toBeGreaterThan(-30);

  // Its input level, from the interface's.
  await inspector.getByLabel('Interface (dBu)').fill('15.5');
  await inspector.getByLabel('Interface (dBu)').press('Enter');
  await inspector.getByRole('button', { name: 'CALIBRATE' }).click();
  await expect(inspector.getByLabel('Input (dB)', { exact: true })).toHaveValue('3.5');

  // A model is just another amp.
  const model = inspector.getByLabel('Model');
  await expect(model.locator('option')).toHaveText(['Amp', 'Loud Amp', 'Silent Amp']);
  await model.selectOption('Amp');
  await expect(node(page, 'Amp')).toBeVisible();
  await page.keyboard.press('Control+z');
  await expect(node(page, 'Loud Amp')).toBeVisible();

  // A pedal goes into the selected cable.
  await page.locator('.rig-cable').first().locator('.rig-cable-hit').click({ force: true });
  await picker.setInputFiles(namFile('Boost.nam', 1.5, { gear_type: 'pedal' }));
  await expect(node(page, 'Boost')).toBeVisible();
  await expect(node(page, 'Boost')).toHaveClass(/rig-node--pedal/);
  await expect(page.locator('.rig-node.is-unplugged')).toHaveCount(0);

  // Other files are refused.
  await picker.setInputFiles({ ...loud, name: 'Song.nam', buffer: Buffer.from('RIFF') });
  await expect(status).toContainText('Could not load Song.nam: not a valid .nam file');

  // It is all still there after a reload, and still plays.
  await page.waitForTimeout(500);
  await page.reload();
  await expect(node(page, 'Loud Amp')).toBeVisible();
  await expect(page.locator('.rig-node.is-missing')).toHaveCount(0);
  await engage(page);
  expect(dbfs((await measure(page, LOOP_MS)).output.maxRms)).toBeGreaterThan(-30);

  // Deleted, it leaves a gap in the rig, which says what was there.
  await add.click();
  await menu.getByRole('combobox').fill('nam loud');
  await menu.getByRole('button', { name: 'Delete NAM model Loud Amp' }).click();
  await menu.getByRole('button', { name: 'Really delete NAM model Loud Amp' }).click();
  await expect(status).toHaveText('NAM model deleted: Loud Amp');
  await page.keyboard.press('Escape');
  await expect(node(page, 'Loud Amp')).toHaveClass(/is-missing/);
  await expect(node(page, 'Loud Amp')).toContainText('This NAM model is not here');
  await expect(page.locator('.rig-cable')).toHaveCount(8);
  await page.waitForTimeout(2500); // the delay and the reverb
  expect(dbfs((await measure(page, LOOP_MS)).output.maxPeak)).toBeLessThan(-50);

  // Loaded again, it takes its place.
  await picker.setInputFiles(loud);
  await expect(node(page, 'Loud Amp')).not.toHaveClass(/is-missing/);
  await expect(page.locator('.rig-node')).toHaveCount(9);
  expect(dbfs((await measure(page, LOOP_MS)).output.maxRms)).toBeGreaterThan(-30);
});

test('a dropped NAM model goes into the rig, and only there', async ({ app: page }) => {
  const drop = async (name: string) => {
    const { buffer } = namFile(name, 2, { gear_type: 'amp' });
    const data = await page.evaluateHandle(
      ([file, text]) => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([text ?? ''], file ?? ''));
        return transfer;
      },
      [name, buffer.toString()],
    );
    await page.dispatchEvent('body', 'drop', { dataTransfer: data });
  };
  // The amp takes impulse responses.
  await drop('Plexi.nam');
  await expect(page.locator('#footer-status')).toContainText('Could not load Plexi.nam');

  await openRig(page);
  await drop('Plexi.nam');
  await expect(page.locator('#footer-status')).toHaveText('NAM model loaded: Plexi');
  await expect(node(page, 'Plexi')).toHaveClass(/rig-node--amp/);
  await expect(page.locator('.rig-node')).toHaveCount(9);
});

/** Counts how often the page asks for the microphone. */
async function countMicrophone(page: Page): Promise<() => Promise<number>> {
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
function toneFile(name: string, seconds: number, level = 0.5) {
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

async function dropFile(page: Page, { name, buffer }: { name: string; buffer: Buffer }) {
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
async function heard(page: Page): Promise<number> {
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

test('a sample plays through the amp without a microphone, until the guitar is connected', async ({
  app: page,
}) => {
  const asked = await countMicrophone(page);
  const play = page.locator('#sample-play');
  const driver = page.locator('#driver-line');
  await play.click();
  await expect(page.locator('#status-text')).toHaveText('ACTIVE', { timeout: 15_000 });
  await expect(play).toHaveText('■ STOP SAMPLE');
  await expect(page.locator('#sample-time')).toHaveText(/^0:\d\d \/ 0:10$/);
  await expect(driver).toHaveText(/ kHz · no input$/);
  expect(await heard(page)).toBeGreaterThan(-40);
  // Bypassed, the sample is heard as it is.
  await page.locator('#bypass').click();
  await page.waitForTimeout(200);
  expect(await heard(page)).toBeGreaterThan(-40);
  await page.locator('#bypass').click();

  // Another one goes on in its place; the tuner waits for a guitar.
  await page.locator('#sample-select').selectOption('Heavy riff');
  await expect(page.locator('#sample-time')).toHaveText(/^0:\d\d \/ 0:07$/);
  await expect(play).toHaveText('■ STOP SAMPLE');
  await page.locator('#menu-tuner').click();
  await expect(page.locator('#tuner-off')).toContainText('No guitar is connected');
  await page.keyboard.press('Escape');
  expect(await asked()).toBe(0);

  // The guitar joins in, and the sample goes on.
  await expect(page.locator('#start')).toBeEnabled();
  await page.locator('#start').click();
  await expect(driver).toHaveText(/ kHz$/);
  await expect(page.locator('#start')).toBeDisabled();
  expect(await asked()).toBe(1);
  await expect(play).toHaveText('■ STOP SAMPLE');

  // Without the sample, what is heard is the guitar.
  await play.click();
  await expect(play).toHaveText('▶ PLAY SAMPLE');
  await page.waitForTimeout(300);
  const { input, output } = await measure(page, LOOP_MS);
  expect(dbfs(input.maxPeak)).toBeGreaterThan(dbfs(NOTE_PEAK) - 3);
  expect(dbfs(output.maxRms)).toBeGreaterThan(-30);
  expect(dbfs(output.minRms)).toBeLessThan(-60);

  // Audio that is off starts with the sample again.
  await page.locator('#stop').click();
  await expect(page.locator('#sample-time')).toHaveText('');
  await play.click();
  await expect(page.locator('#sample-time')).toHaveText(/0:07$/, { timeout: 15_000 });
  expect(await asked()).toBe(1);
});

test('sound files play through the amp, and short ones are cabinets', async ({ app: page }) => {
  const says = page.locator('#footer-status');
  const menu = page.locator('#sample-select');
  const time = page.locator('#sample-time');
  await page.locator('#sample-file').setInputFiles(toneFile('My riff.wav', 1));
  await expect(says).toHaveText('Sample loaded: My riff.wav');
  await expect(menu.locator('option:checked')).toHaveText('My riff.wav');
  await page.locator('#sample-play').click();
  await expect(time).toHaveText(/0:01$/, { timeout: 15_000 });
  expect(await heard(page)).toBeGreaterThan(-30);

  // Dropped while audio runs, a longer one plays at once.
  await dropFile(page, toneFile('Long.wav', 4));
  await expect(time).toHaveText(/0:04$/);
  await expect(page.locator('#sample-play')).toHaveText('■ STOP SAMPLE');
  await dropFile(page, toneFile('Cab.wav', 0.1));
  await expect(says).toHaveText('Cabinet IR loaded: Cab.wav');
  await expect(menu.locator('option')).toHaveCount(9);

  await dropFile(page, { name: 'notes.mp3', buffer: Buffer.from('no sound at all') });
  await expect(says).toHaveText(/^Could not load notes\.mp3: this is no sound file/);
  await expect(menu.locator('option')).toHaveCount(9);
});

test('the sample player in the rig', async ({ app: page }) => {
  await openRig(page);
  const asked = await countMicrophone(page);
  const player = node(page, 'Sample Player');
  const press = (name: string) =>
    player.getByRole('button', { name: `Sample player: ${name}` }).click();
  const time = player.locator('.rig-readout');
  await expect(page.locator('#sample-section')).toHaveCount(0); // it is in the rig
  await press('Play');
  await expect(time).toHaveText(/^0:\d\d \/ 0:10$/, { timeout: 15_000 });
  expect(await heard(page)).toBeGreaterThan(-40);
  expect(await asked()).toBe(0);

  await player.getByLabel('Sample', { exact: true }).selectOption('Blues riff');
  await expect(time).toHaveText(/^0:\d\d \/ 0:08$/);
  expect(await heard(page)).toBeGreaterThan(-40);
  await press('Stop');
  await page.waitForTimeout(500);
  expect(await heard(page)).toBeLessThan(-60);

  // Once, a short file is soon over.
  await page.getByLabel('Sound file').setInputFiles(toneFile('Short.wav', 1));
  await expect(time).toHaveText(/ \/ 0:01$/);
  await player.getByRole('radio', { name: 'Once' }).click();
  await expect(player.getByRole('button', { name: 'Sample player: Play' })).toBeVisible();

  // The file is still there on the next visit, and plays.
  await page.waitForTimeout(500); // until it is saved
  await openRig(page);
  await expect(player.getByLabel('Sample', { exact: true }).locator('option:checked')).toHaveText(
    'Short.wav',
  );
  await expect(player.getByRole('radio', { name: 'Once' })).toHaveAttribute('aria-checked', 'true');
  await press('Play');
  await expect(time).toHaveText(/ \/ 0:01$/, { timeout: 15_000 });
});

test('the showcase plays four voices at once, in stereo', async ({ app: page }) => {
  await openRig(page);
  await openPreset(page, page.locator('.gallery-cards--built-in .gallery-card').last());
  await expect(page.locator('.rig-lane')).toHaveCount(6);
  await expect(page.locator('.rig-node.is-unplugged')).toHaveCount(0);
  const players = node(page, 'Sample Player');
  await expect(players).toHaveCount(4);
  const all = (name: string) => page.getByRole('button', { name: `Sample player: ${name}` });

  // Each starts and stops all of them.
  await all('Play').nth(2).click();
  await expect(all('Stop')).toHaveCount(4, { timeout: 15_000 });
  expect(await heard(page)).toBeGreaterThan(-40);
  const times = await players.locator('.rig-readout').allTextContents();
  expect(new Set(times).size, times.join()).toBe(1);
  await all('Stop').first().click();
  await expect(all('Play')).toHaveCount(4);

  // The lanes are there for other rigs as well.
  await openPreset(page, presetCard(page, 'Default Rig'));
  await expect(page.locator('.rig-lane')).toHaveCount(0);
  await page.getByRole('button', { name: 'LIBRARY' }).click();
  const library = page.getByRole('region', { name: 'Library' });
  await library.getByLabel('Search the library').fill('wide rhythm');
  await library.getByRole('listbox').getByRole('option').dblclick();
  await expect(lane(page, 'Wide Rhythm')).toHaveCount(1);
  await expect(library.getByRole('button', { name: 'DELETE' })).toHaveCount(0);
});

test('the library keeps files, and puts them into the rig', async ({ app: page }) => {
  test.slow(); // it starts the audio twice
  await openRig(page);
  const says = page.locator('#footer-status');
  const library = page.getByRole('region', { name: 'Library' });
  const list = library.getByRole('listbox');
  const row = (name: string) => list.getByRole('option').filter({ hasText: name });
  const details = library.getByRole('group', { name: 'Chosen asset' });
  const picker = page.getByLabel('Files for the library');
  const cabFile = toneFile('Cab.wav', 0.1);
  await expect(library).toHaveCount(0);
  await page.getByRole('button', { name: 'LIBRARY' }).click();
  // What comes with Klirr: two cabinets, seven riffs, six rigs and six lanes.
  await expect(list.getByRole('option')).toHaveCount(21);

  // Added, files do not change the rig.
  await picker.setInputFiles([
    cabFile,
    toneFile('Take.wav', 4),
    namFile('Loud Amp.nam', 4, { gear_type: 'amp' }),
  ]);
  await expect(says).toHaveText('Added to the library: 3 files.');
  await expect(list.getByRole('option')).toHaveCount(24);
  await expect(page.locator('.rig-node')).toHaveCount(8);
  await expect(node(page, 'Amp')).toBeVisible();

  // Searched for, and used where it fits.
  await library.getByLabel('Search the library').fill('cab wav');
  await expect(list.getByRole('option')).toHaveCount(1);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(says).toHaveText('Cabinet IR loaded: Cab.wav');
  await expect(cabinetMenu(page).locator('option:checked')).toHaveText('Cab.wav');
  await expect(details).toContainText('This rig');
  // Keys pressed in the library do nothing to the rig, but undo does.
  await node(page, 'Delay').locator('.rig-title').click();
  await row('Cab.wav').click();
  await page.keyboard.press('Delete');
  await expect(node(page, 'Delay')).toBeVisible();
  await page.keyboard.press('Control+z');
  await expect(cabinetMenu(page).locator('option:checked')).toHaveText('1×12 combo');
  await page.keyboard.press('Control+y');
  await expect(cabinetMenu(page).locator('option:checked')).toHaveText('Cab.wav');

  // Dragged onto a node, or an empty place.
  await library.getByLabel('Search the library').fill('');
  await row('Loud Amp').dragTo(node(page, 'Amp').locator('.rig-title'));
  await expect(node(page, 'Loud Amp')).toBeVisible();
  await expect(page.locator('.rig-node')).toHaveCount(8);
  await row('Take.wav').dragTo(page.locator('.rig-canvas'), { targetPosition: { x: 40, y: 40 } });
  await expect(node(page, 'Sample Player')).toHaveCount(2);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect(node(page, 'Sample Player')).toHaveCount(1);
  await engage(page);
  expect(dbfs((await measure(page, LOOP_MS)).output.maxRms)).toBeGreaterThan(-60);

  // It is all still there on the next visit, and plays.
  await page.waitForTimeout(500);
  await openRig(page);
  await expect(list.getByRole('option')).toHaveCount(24);
  await expect(cabinetMenu(page).locator('option:checked')).toHaveText('Cab.wav');
  await expect(cabinetMenu(page)).not.toHaveClass(/is-lost/);
  await engage(page);
  const kept = await measure(page, LOOP_MS);
  expect(kept.output.nonFinite).toBe(0);
  expect(dbfs(kept.output.maxRms)).toBeGreaterThan(-60);

  // Deleted, it is missed: by the cabinet, and in the library.
  await row('Cab.wav').click();
  await details.getByRole('button', { name: 'DELETE' }).click();
  await details.getByRole('button', { name: 'SURE?' }).click();
  await expect(says).toHaveText('Cabinet IR deleted: Cab.wav');
  await expect(cabinetMenu(page).locator('option:checked')).toHaveText('Cab.wav (not here)');
  await library.getByLabel('Where it is').selectOption('Not here');
  await expect(list.getByRole('option')).toHaveCount(1);
  await row('Cab.wav').click();
  await expect(details.getByRole('button', { name: 'ADD ITS FILE…' })).toBeVisible();

  // Another name, but the same file: it is back in its place.
  await picker.setInputFiles({ ...cabFile, name: 'Renamed.wav' });
  await expect(says).toHaveText('Added to the library: Renamed.wav');
  await expect(cabinetMenu(page).locator('option:checked')).toHaveText('Renamed.wav');
  await expect(cabinetMenu(page)).not.toHaveClass(/is-lost/);
});
