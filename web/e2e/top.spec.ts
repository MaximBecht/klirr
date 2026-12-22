// The two rows above the rig: the app, and what is used while playing.

import type { Locator } from '@playwright/test';
import { engage, expect, openPreset, openRig, presetCard, test } from './app';

const box = async (l: Locator) => {
  const b = await l.boundingBox();
  if (!b) throw new Error('not on the page');
  return { ...b, right: b.x + b.width, bottom: b.y + b.height };
};

for (const [width, height, room] of [
  [1440, 900, 90],
  [1100, 700, 90],
  [800, 700, 160],
  [375, 812, 200],
] as const)
  test(`the rows above the canvas are low, and hold everything, at ${width} px`, async ({
    app: page,
  }) => {
    await page.setViewportSize({ width, height });
    await openRig(page);
    const canvas = page.locator('.rig-canvas');
    const shell = await box(page.locator('.amp-shell'));
    expect((await box(canvas)).y - shell.y).toBeLessThan(room);
    // With all there can be: the amp muted, too.
    const y = (await box(canvas)).y;
    await page.getByRole('button', { name: 'TUNER', exact: true }).click();
    await expect(page.locator('#unmute')).toBeVisible();
    expect((await box(canvas)).y).toBe(y);
    const parts = page.locator(
      '.brand, .menu-item, #unmute, #status, .meter-track, .rig-toolbar button',
    );
    const boxes = [];
    for (const p of await parts.all()) {
      const b = await box(p);
      expect(b.x).toBeGreaterThanOrEqual(shell.x);
      expect(b.right).toBeLessThanOrEqual(shell.right);
      if (await p.evaluate((e) => !e.matches('.meter-track')))
        boxes.push({ ...b, name: (await p.getAttribute('id')) ?? (await p.innerText()) });
    }
    for (const [i, a] of boxes.entries())
      for (const b of boxes.slice(i + 1))
        expect(
          a.x < b.right && b.x < a.right && a.y < b.bottom && b.y < a.bottom,
          `${a.name} and ${b.name}`,
        ).toBe(false);
  });

test('the state says what the audio runs on, and what is wrong with it', async ({ app: page }) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await openRig(page);
  const status = page.locator('#status');
  const setup = page.locator('.driver-setup');
  await expect(status).toHaveAttribute('title', /^Audio settings: Browser audio/);
  await expect(setup).toBeHidden();
  await engage(page);
  await expect(status).toHaveAttribute('title', /kHz/);
  await page.setViewportSize({ width: 1440, height: 800 });
  await expect(setup).toBeVisible();
  await status.click();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
});

test('presets have one button, which is not lit', async ({ app: page }) => {
  await openRig(page);
  await expect(page.getByRole('button', { name: 'PRESETS' })).toHaveCount(1);
  const colour = (name: string) =>
    page
      .getByRole('button', { name, exact: true })
      .evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(await colour('PRESETS')).toBe(await colour('LIBRARY'));
  await openPreset(page, presetCard(page, 'Showcase: Nordlicht'));
  await expect(page.locator('#presets-panel')).toBeHidden();
});
