// The zoom and "Fit" on the canvas, and what else is there.

import type { Locator, Page } from '@playwright/test';
import { expect, node, openRig, test } from './app';

const tools = (page: Page) => page.getByRole('group', { name: 'Zoom', exact: true });
const level = async (page: Page) => parseInt(await tools(page).locator('.rig-zoom').innerText());

const box = async (l: Locator) => {
  const b = await l.boundingBox();
  if (!b) throw new Error('not on the page');
  return { ...b, right: b.x + b.width, bottom: b.y + b.height };
};

const meet = async (a: Locator, b: Locator) => {
  const [p, q] = [await box(a), await box(b)];
  return p.x < q.right && q.x < p.right && p.y < q.bottom && q.y < p.bottom;
};

test('zoom and fit are in the corner of the canvas, also beside a panel', async ({ app: page }) => {
  await openRig(page);
  const canvas = page.locator('.rig-canvas');
  const inCorner = async () => {
    const [c, t] = [await box(canvas), await box(tools(page))];
    return [c.right - t.right, c.bottom - t.bottom];
  };
  await expect(page.locator('.rig-toolbar .rig-zoom')).toHaveCount(0);
  expect(await inCorner()).toEqual([14, 14]);
  const inspector = page.getByRole('button', { name: 'INSPECTOR' });
  const before = await box(tools(page));
  await inspector.click();
  expect((await box(tools(page))).x).not.toBe(before.x);
  expect(await inCorner()).toEqual([14, 14]);

  const fitted = await level(page);
  await tools(page).getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(() => level(page)).toBeGreaterThan(fitted);
  await tools(page).getByRole('button', { name: 'Zoom out' }).click();
  await tools(page).getByRole('button', { name: 'Zoom out' }).click();
  await expect.poll(() => level(page)).toBeLessThan(fitted);
  await tools(page).getByRole('button', { name: 'FIT' }).click();
  await expect.poll(() => level(page)).toBe(fitted);
  // Scrolling over them zooms the canvas, as beside them.
  await tools(page).locator('.rig-zoom').hover();
  await page.mouse.wheel(0, -200);
  await expect.poll(() => level(page)).toBeGreaterThan(fitted);
});

for (const [width, height] of [
  [1280, 800],
  [1100, 700],
  [800, 760],
  [620, 760],
  [375, 812],
] as const)
  test(`messages, panels and the framed rig leave the zoom free at ${width} px`, async ({
    app: page,
  }) => {
    await page.setViewportSize({ width, height });
    await openRig(page);
    const status = page.locator('#footer-status');
    await status.evaluate((e) => {
      e.textContent = 'Could not load this file: it is not a NAM model, or a newer one. '.repeat(3);
    });
    for (const panel of ['INSPECTOR', 'TUNER', null]) {
      expect(await meet(status, tools(page))).toBe(false);
      const [t, c, says] = [tools(page), page.locator('.rig-canvas'), status];
      expect((await box(c)).bottom - (await box(t)).bottom).toBe(14);
      // Not so near that they look like one.
      const [a, b] = [await box(says), await box(t)];
      expect(Math.max(b.x - a.right, a.x - b.right, b.y - a.bottom)).toBeGreaterThanOrEqual(8);
      for (const name of ['Zoom out', 'Zoom in', 'FIT'])
        await tools(page).getByRole('button', { name }).click({ trial: true });
      if (panel) await page.getByRole('button', { name: panel, exact: true }).click();
    }
  });

test('fit keeps a node in the corner clear of the zoom', async ({ app: page }) => {
  await openRig(page);
  // Output goes far below the Cabinet: a rig with something in its lower right corner, and high
  // enough to reach down to the zoom.
  const [from, to] = [await box(node(page, 'Output')), await box(node(page, 'Cabinet'))];
  await page.mouse.move(from.x + 12, from.y + 8);
  await page.mouse.down();
  await page.mouse.move(to.right - from.width + 12, from.y + 128, { steps: 5 });
  await page.mouse.up();
  // In a lower window the page scrolls, and the zoom with it.
  for (const height of [640, 680, 720, 800]) {
    await page.setViewportSize({ width: 1000, height });
    await tools(page).getByRole('button', { name: 'FIT' }).click();
    for (const n of await page.locator('.rig-node').all())
      expect(await meet(n, tools(page)), `${height} px high`).toBe(false);
  }
});
