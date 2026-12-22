// Scrolling zooms the canvas and moves the page. It turns a knob only where that is meant.

import type { Page } from '@playwright/test';
import { expect, node, openRig, test } from './app';

const gain = (page: Page) => node(page, 'Amp').getByRole('slider', { name: 'Gain' });
const zoom = async (page: Page) => parseInt(await page.locator('.rig-zoom').innerText());
/** Long enough for scrolling on to count as something new. */
const pause = (page: Page) => page.waitForTimeout(500);

test('scrolling over a knob zooms, unless the knob was chosen', async ({ app: page }) => {
  await openRig(page);
  const knob = gain(page);
  const value = await knob.getAttribute('aria-valuenow');
  const undo = page.getByRole('button', { name: 'UNDO' });
  const start = await zoom(page);

  await knob.hover();
  await page.mouse.wheel(0, -100);
  await expect.poll(() => zoom(page)).toBeGreaterThan(start);
  await expect(knob).toHaveAttribute('aria-valuenow', value ?? '');

  // Chosen, it still does not turn while the same zoom goes on.
  await knob.focus();
  await knob.hover();
  await page.mouse.wheel(0, 100);
  await expect(knob).toHaveAttribute('aria-valuenow', value ?? '');
  await expect(undo).toBeDisabled();
  await pause(page);

  // After a pause, it does, and the canvas stays.
  const before = await zoom(page);
  await page.mouse.wheel(0, -100);
  await expect(knob).not.toHaveAttribute('aria-valuenow', value ?? '');
  expect(await zoom(page)).toBe(before);

  // The pointer somewhere else, the canvas zooms.
  await node(page, 'Amp').locator('.rig-title').hover();
  await page.mouse.wheel(0, -100);
  await expect.poll(() => zoom(page)).toBeGreaterThan(before);
});

test("the amp's knobs turn without a click, but not as the page scrolls", async ({ app: page }) => {
  await page.setViewportSize({ width: 1280, height: 420 });
  const knob = page.getByRole('slider', { name: 'Gain' });
  const value = (await knob.getAttribute('aria-valuenow')) ?? '';
  await page.mouse.move(5, 5);
  await page.mouse.wheel(0, 10);
  await knob.hover();
  await page.mouse.wheel(0, 10);
  await page.waitForTimeout(50);
  await expect(knob).toHaveAttribute('aria-valuenow', value);
  await pause(page);
  await knob.hover();
  await page.mouse.wheel(0, 10);
  await expect(knob).not.toHaveAttribute('aria-valuenow', value);
});
