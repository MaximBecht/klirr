// What is around the rig canvas: the line of hints, and the messages.

import type { Locator } from '@playwright/test';
import { dropFile, expect, node, openRig, test } from './app';

/** Where an element is, in the window. */
async function box(l: Locator) {
  const b = await l.boundingBox();
  if (!b) throw new Error('not on the page');
  return { ...b, right: b.x + b.width, bottom: b.y + b.height };
}

test('one line of hints and the messages are in view in a small window', async ({ app: page }) => {
  await page.setViewportSize({ width: 1024, height: 700 });
  await openRig(page);
  const hints = page.getByRole('list', { name: 'On the canvas' });
  const first = hints.getByRole('listitem').first();
  await expect(hints).toBeInViewport({ ratio: 0.95 });
  expect((await box(hints)).height).toBeLessThan(1.5 * (await box(first)).height);
  // They stay, whatever is selected.
  await node(page, 'Amp').locator('.rig-title').click();
  await expect(first).toContainText('Click a red light');
  await expect(first).toBeInViewport({ ratio: 0.95 });

  const status = page.getByRole('status').and(page.locator('#footer-status'));
  await dropFile(page, { name: 'Song.nam', buffer: Buffer.from('RIFF') });
  await expect(status).toContainText('Could not load Song.nam');
  await expect(status).toHaveClass(/is-error/);
  await expect(status).toBeInViewport({ ratio: 0.95 });
  const canvas = await box(page.locator('.rig-canvas'));
  const toast = await box(status);
  expect(toast.y).toBeGreaterThan(canvas.y + canvas.height / 2);
  expect(toast.bottom).toBeLessThan(canvas.bottom);
});
