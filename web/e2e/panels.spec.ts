// What is around the rig canvas: the panels beside it, the line of hints, and the messages.

import type { Locator, Page } from '@playwright/test';
import { dropFile, expect, group, node, openRig, test } from './app';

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
  expect((await box(page.locator('.rig-canvas'))).bottom).toBeLessThanOrEqual(
    (await box(panel(page, 'Inspector'))).y,
  );
  await toggle(page, 'LIBRARY').click();
  await expect(panel(page, 'Library')).toBeInViewport({ ratio: 0.95 });
  await expect(panel(page, 'Inspector')).toHaveCount(0);
  await expect(toggle(page, 'INSPECTOR')).toHaveAttribute('aria-pressed', 'false');
  expect(await box(page.locator('.rig-canvas'))).toEqual(canvas);
  await panel(page, 'Library').getByRole('button', { name: 'Close panel' }).click();
  await expect(panel(page, 'Library')).toHaveCount(0);

  // In a wide window it is as it was there.
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(panel(page, 'Inspector')).toBeVisible();
  await expect(panel(page, 'Library')).toHaveCount(0);
});

test('the inspector shows what is selected, and changes it in single steps', async ({
  app: page,
}) => {
  await openRig(page);
  const inspector = page.getByRole('group', { name: 'Selection' });
  await expect(inspector).toHaveText('Select a node, a lane or a cable to see its settings.');

  // Typed in.
  const amp = node(page, 'Amp');
  const readout = (param: string) => amp.locator(`[data-param="${param}"] .knob-value`);
  await amp.locator('.rig-title').click();
  await expect(inspector.getByRole('heading')).toHaveText(['Amp', 'Parameters', 'About']);
  const bass = inspector.getByLabel('Bass (dB)');
  await bass.fill('4.5');
  await bass.press('Enter');
  await expect(readout('bass_db')).toHaveText('+4.5 dB');
  await bass.fill('');
  await bass.press('Enter');
  await expect(bass).toHaveValue('4.5');
  await inspector.getByLabel('Channel').selectOption('Crunch');
  await expect(amp.getByRole('radio', { name: 'Crunch' })).toHaveAttribute('aria-checked', 'true');

  // Dragged, which is one step to undo, and put back with a double click.
  const treble = inspector.getByLabel('Treble (dB)');
  const bar = inspector.locator('[data-param="treble_db"] .inspector-bar');
  const { x, y, width, height } = await box(bar);
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width + 20, y + height / 2, { steps: 5 });
  await page.mouse.up();
  const most = await treble.getAttribute('max');
  await expect(treble).toHaveValue(most ?? '');
  await page.keyboard.press('Control+z');
  await expect(treble).toHaveValue('0');
  await page.keyboard.press('Control+y');
  await expect(treble).toHaveValue(most ?? '');
  await bar.dblclick();
  await expect(treble).toHaveValue('0');

  // All knobs at once.
  const reset = inspector.getByRole('button', { name: 'Reset knobs' });
  await reset.click();
  await expect(bass).toHaveValue('0');
  await expect(reset).toBeDisabled();

  // The switch is the red light on the node.
  const power = inspector.getByRole('button', { name: 'On or bypassed' });
  await expect(power).toHaveText('On');
  await power.click();
  await expect(power).toHaveText('Bypassed');
  await expect(amp).toHaveClass(/is-bypassed/);

  // Several together, and the lane they become.
  await node(page, 'Cabinet')
    .locator('.rig-title')
    .click({ modifiers: ['Shift'] });
  await expect(inspector).toContainText('2 nodes');
  await inspector.getByRole('button', { name: 'GROUP' }).click();
  await expect(page.locator('.rig-lane-front')).toHaveCount(1);
  await expect(inspector.getByRole('button', { name: 'SAVE LANE' })).toBeInViewport();
});

test('the inspector scrolls where a node has many settings', async ({ app: page }) => {
  await page.setViewportSize({ width: 1024, height: 700 });
  await openRig(page);
  await toggle(page, 'LIBRARY').click();
  await panel(page, 'Library').getByRole('button', { name: 'Move panel to the right' }).click();
  await group(page, 'Noise Gate', 'Amp');
  const inspector = page.getByRole('group', { name: 'Selection' });
  const add = inspector.getByRole('button', { name: 'Add output' });
  for (let i = 0; i < 4; i++) await add.click();
  const last = inspector.getByRole('button', { name: 'Remove jack Out 5' });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 0.95 });
  await expect(inspector.getByRole('heading').first()).not.toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(700);

  // What is selected next is shown from its top.
  await node(page, 'Delay').locator('.rig-title').click();
  await expect(inspector.getByRole('heading', { name: 'Delay' })).toBeInViewport({ ratio: 0.95 });
});

test('selecting something never moves or resizes the canvas', async ({ app: page }) => {
  for (const size of [
    { width: 1280, height: 800 },
    { width: 375, height: 812 },
  ]) {
    await page.setViewportSize(size);
    await openRig(page);
    if (size.width < 900) await toggle(page, 'INSPECTOR').click();
    const inspector = page.getByRole('group', { name: 'Selection' });
    const places = async () => [
      await box(page.locator('.rig-canvas')),
      await box(node(page, 'Output')),
    ];
    const title = (name: string) => node(page, name).locator('.rig-title');
    const before = await places();
    await title('Sample Player').click(); // the longest there is to say
    await expect(inspector).toContainText('Sample Player');
    expect(await places()).toEqual(before);
    await title('Amp').click({ modifiers: ['Shift'] });
    await expect(inspector).toContainText('2 nodes');
    expect(await places()).toEqual(before);
    await page.locator('.rig-cable-hit').first().click({ force: true });
    await expect(inspector).toContainText('→');
    expect(await places()).toEqual(before);
    await page.keyboard.press('Escape');
    await expect(inspector).toContainText('Select a node');
    expect(await places()).toEqual(before);
  }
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

test('a double-click in the library uses what was clicked, wherever it is in the list', async ({
  app: page,
}) => {
  await openRig(page);
  await toggle(page, 'LIBRARY').click();
  const library = panel(page, 'Library');
  const list = library.getByRole('listbox');
  // The last one in view, near the details: nothing may open or scroll under the pointer.
  const name = 'Nordlicht: rhythm';
  const row = list.getByRole('option').filter({ hasText: name });
  await row.scrollIntoViewIfNeeded();
  const before = await box(row);
  await row.click();
  expect(await box(row)).toEqual(before);
  await page.reload();
  await row.scrollIntoViewIfNeeded();
  await row.dblclick();
  await expect(page.locator('#footer-status')).toHaveText(`Sample loaded: ${name}`);
});

test('the library works in a low panel, too', async ({ app: page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openRig(page);
  await toggle(page, 'LIBRARY').click();
  const library = panel(page, 'Library');
  await library.getByRole('button', { name: 'Move panel to the right' }).click();
  const options = library.getByRole('listbox').getByRole('option');
  await options.nth(1).click();
  const { bottom } = await box(library);
  for (const name of ['USE', 'ADD FILES…']) {
    expect((await box(library.getByRole('button', { name }))).bottom).toBeLessThan(bottom);
  }
  // Two in full, at least.
  const list = await box(library.getByRole('listbox'));
  expect(list.height).toBeGreaterThan(2 * (await box(options.first())).height);
});
