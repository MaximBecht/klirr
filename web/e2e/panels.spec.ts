// What is around the rig canvas: the panels beside it, the line of hints, and the messages.

import type { Locator, Page } from '@playwright/test';
import { dropFile, expect, node, openRig, test } from './app';

/** Where an element is, in the window. */
async function box(l: Locator) {
  const b = await l.boundingBox();
  if (!b) throw new Error('not on the page');
  return { ...b, right: b.x + b.width, bottom: b.y + b.height };
}

const panel = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const toggle = (page: Page, name: string) =>
  page.getByRole('group', { name: 'Rig tools' }).getByRole('button', { name });

/** Drags from an element to a point of the canvas with its panels, given in parts of its size. */
async function dragTo(page: Page, from: Locator, x: number, y: number, drop = true) {
  const a = await box(from);
  const stage = await box(page.locator('.rig-stage'));
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(stage.x + x * stage.width, stage.y + y * stage.height, { steps: 8 });
  if (drop) await page.mouse.up();
}

test('panels are moved and sized, and stay as they were left', async ({ app: page }) => {
  await openRig(page);
  const library = panel(page, 'Library');
  const inspector = panel(page, 'Inspector');
  const canvas = page.locator('.rig-canvas');
  const title = (p: Locator) => p.getByRole('heading').first();
  await expect(library).toHaveCount(0);
  await expect(inspector).toBeVisible();
  await expect(toggle(page, 'INSPECTOR')).toHaveAttribute('aria-pressed', 'true');
  await toggle(page, 'LIBRARY').click();
  await expect(toggle(page, 'LIBRARY')).toHaveAttribute('aria-pressed', 'true');
  expect((await box(library)).right).toBeLessThanOrEqual((await box(canvas)).x);

  // Dragged by its title bar, with a mark where it would go; Escape leaves it where it is.
  const mark = page.locator('.rig-drop');
  await dragTo(page, title(library), 0.95, 0.9, false);
  await expect(mark).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(mark).toBeHidden();
  await page.mouse.up();
  expect((await box(library)).right).toBeLessThanOrEqual((await box(canvas)).x);
  await dragTo(page, title(library), 0.5, 0.5); // over the canvas: nowhere
  expect((await box(library)).right).toBeLessThanOrEqual((await box(canvas)).x);
  await dragTo(page, title(library), 0.95, 0.9);
  await expect(mark).toBeHidden();
  expect((await box(library)).y).toBeGreaterThanOrEqual((await box(inspector)).bottom);
  expect((await box(library)).x).toBe((await box(inspector)).x);
  await dragTo(page, title(library), 0.95, 0.1);
  expect((await box(library)).bottom).toBeLessThanOrEqual((await box(inspector)).y);

  // The two are sized with the keyboard, and so is the side, which can also be dragged.
  const split = page.getByRole('separator', { name: 'Height of Library and Inspector' });
  await expect(split).toHaveAttribute('aria-valuenow', '50');
  const height = (await box(library)).height;
  await split.press('ArrowDown');
  await split.press('ArrowDown');
  expect((await box(library)).height).toBeGreaterThan(height + 20);
  const edge = page.getByRole('separator', { name: 'Width of the panels on the right' });
  const { width } = await box(library);
  await edge.press('ArrowLeft');
  expect((await box(library)).width).toBe(width + 16);
  await edge.dblclick();
  expect((await box(library)).width).toBe(width);
  await dragTo(page, edge, 0.65, 0.5);
  const wider = (await box(library)).width;
  expect(wider).toBeGreaterThan(width + 30);
  await expect(edge).toHaveAttribute('aria-valuenow', String(wider));

  // On the next visit, all is as it was.
  const places = async () => [await box(library), await box(inspector)];
  const left = await places();
  await openRig(page);
  await expect(library).toBeVisible();
  expect(await places()).toEqual(left);

  // Without dragging: a button moves a panel, and keeps the focus.
  const move = inspector.getByRole('button', { name: 'Move panel to the left' });
  await move.press('Enter');
  expect((await box(inspector)).right).toBeLessThanOrEqual((await box(canvas)).x);
  await expect(inspector.getByRole('button', { name: 'Move panel to the right' })).toBeFocused();
  await inspector.getByRole('button', { name: 'Close panel' }).press('Enter');
  await expect(inspector).toHaveCount(0);
  await expect(toggle(page, 'INSPECTOR')).toBeFocused();
  await expect(toggle(page, 'INSPECTOR')).toHaveAttribute('aria-pressed', 'false');
  await openRig(page);
  await expect(inspector).toHaveCount(0);
});

test('a library left open by an older version is open', async ({ app: page }) => {
  await page.evaluate(() => {
    localStorage.setItem('klirr.library-open', 'true');
  });
  await openRig(page);
  await expect(panel(page, 'Library')).toBeVisible();
  await expect(page.locator('.assets-row').first()).toBeVisible();
});

test('on a phone, one panel at a time lies over the canvas', async ({ app: page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await openRig(page);
  const canvas = await box(page.locator('.rig-canvas'));
  expect(canvas.width).toBeGreaterThan(340);
  expect(canvas.height).toBeGreaterThanOrEqual(418);
  await expect(panel(page, 'Inspector')).toHaveCount(0);
  await toggle(page, 'INSPECTOR').click();
  await expect(panel(page, 'Inspector')).toBeInViewport({ ratio: 0.95 });
  await toggle(page, 'LIBRARY').click();
  await expect(panel(page, 'Library')).toBeInViewport({ ratio: 0.95 });
  await expect(panel(page, 'Inspector')).toHaveCount(0);
  await expect(toggle(page, 'INSPECTOR')).toHaveAttribute('aria-pressed', 'false');
  expect(await box(page.locator('.rig-canvas'))).toEqual(canvas);

  // In a wide window it is as it was there.
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(panel(page, 'Inspector')).toBeVisible();
  await expect(panel(page, 'Library')).toHaveCount(0);
});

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
