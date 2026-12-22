// The menu of a right click on nodes and lanes.

import type { Page } from '@playwright/test';
import { expect, group, lane, node, openRig, test } from './app';

const menuOf = (page: Page, name: string) => page.getByRole('menu', { name, exact: true });
const title = (page: Page, name: string) => node(page, name).locator('.rig-title');
const item = (page: Page, name: string) =>
  page.getByRole('menu').getByRole('menuitem', { name, exact: true });
const addMenu = (page: Page) => page.getByRole('group', { name: 'Add a node' });

/** Chooses something in the menu of a node. */
async function choose(page: Page, on: string, name: string): Promise<void> {
  await title(page, on).click({ button: 'right' });
  await item(page, name).click();
  await expect(page.getByRole('menu')).toHaveCount(0);
}

/** Undoes the one step there is. */
async function undo(page: Page): Promise<void> {
  const button = page.getByRole('button', { name: 'UNDO' });
  await button.click();
  await expect(button).toBeDisabled();
}

test('a node has a menu, and each entry is one step', async ({ app: page }) => {
  await openRig(page);
  const delay = node(page, 'Delay');
  const cables = page.locator('.rig-cable');
  const nodes = page.locator('.rig-node');

  await title(page, 'Delay').click({ button: 'right' });
  await expect(menuOf(page, 'Delay')).toBeVisible();
  await expect(delay).toHaveClass(/is-selected/);
  await expect(addMenu(page)).toBeHidden();
  await expect(item(page, 'Delete')).toHaveAttribute('aria-keyshortcuts', 'Delete');
  // A click beside it closes it.
  await page.mouse.click(5, 5);
  await expect(page.getByRole('menu')).toHaveCount(0);

  await choose(page, 'Delay', 'Bypass');
  await expect(delay).toHaveClass(/is-bypassed/);
  await title(page, 'Delay').click({ button: 'right' });
  await expect(item(page, 'Switch on')).toBeVisible();
  await page.keyboard.press('Escape');
  await undo(page);
  await expect(delay).not.toHaveClass(/is-bypassed/);

  await choose(page, 'Delay', 'Duplicate');
  await expect(delay).toHaveCount(2);
  await undo(page);

  await choose(page, 'Delay', 'Unplug');
  await expect(cables).toHaveCount(5);
  await title(page, 'Delay').click({ button: 'right' });
  await expect(item(page, 'Unplug')).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
  await undo(page);
  await expect(cables).toHaveCount(7);

  await choose(page, 'Delay', 'Group into a lane');
  await expect(page.locator('.rig-lane-front')).toHaveCount(1);
  await undo(page);

  await choose(page, 'Delay', 'Delete');
  await expect(nodes).toHaveCount(7);
  await undo(page);
  await expect(nodes).toHaveCount(8);

  // Two knobs were turned; they go back in one step.
  const mix = delay.getByRole('slider', { name: 'Mix' });
  const feedback = delay.getByRole('slider', { name: 'Feedback' });
  const before = [
    await mix.getAttribute('aria-valuenow'),
    await feedback.getAttribute('aria-valuenow'),
  ];
  await mix.press('PageUp');
  await feedback.press('PageUp');
  const turned = (await mix.getAttribute('aria-valuenow')) ?? '';
  expect(turned).not.toBe(before[0]);
  await choose(page, 'Delay', 'Reset knobs');
  await expect(feedback).toHaveAttribute('aria-valuenow', before[1] ?? '');
  await page.getByRole('button', { name: 'UNDO' }).click();
  await expect(mix).toHaveAttribute('aria-valuenow', turned);
});

test('the menu offers what fits: no switch on an input, Freeze on an analyzer', async ({
  app: page,
}) => {
  await openRig(page);
  await title(page, 'Input').click({ button: 'right' });
  await expect(item(page, 'Unplug')).toBeVisible();
  await expect(item(page, 'Bypass')).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: '+ ADD' }).click();
  await page.keyboard.type('spectrum');
  await page.keyboard.press('Enter');
  await choose(page, 'Spectrum', 'Freeze');
  await title(page, 'Spectrum').click({ button: 'right' });
  await expect(item(page, 'Unfreeze')).toBeVisible();
  await page.keyboard.press('Escape');

  // A field in a node keeps the browser's own menu; a knob has the node's.
  await node(page, 'Cabinet').getByRole('combobox').click({ button: 'right' });
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await node(page, 'Amp').getByRole('slider', { name: 'Gain' }).click({ button: 'right' });
  await expect(menuOf(page, 'Amp')).toBeVisible();
  // They are all where they were.
  await expect(item(page, 'Reset knobs')).toHaveAttribute('aria-disabled', 'true');
});

test('the menu of several is for all of them', async ({ app: page }) => {
  await openRig(page);
  await title(page, 'Delay').click();
  await title(page, 'Reverb').click({ modifiers: ['Shift'] });
  await title(page, 'Reverb').click({ button: 'right' });
  await expect(menuOf(page, '2 selected')).toBeVisible();
  await item(page, 'Bypass all').click();
  await expect(page.locator('.rig-node.is-bypassed')).toHaveCount(2);
  // The keyboard went back to one of them, and both are still selected.
  await expect(node(page, 'Reverb')).toBeFocused();
  await expect(page.locator('.rig-node.is-selected')).toHaveCount(2);
  await undo(page);
  await expect(page.locator('.rig-node.is-bypassed')).toHaveCount(0);

  await title(page, 'Reverb').click({ button: 'right' });
  await item(page, 'Delete').click();
  await expect(page.locator('.rig-node')).toHaveCount(6);
  await undo(page);

  // Another one is selected alone.
  await title(page, 'Delay').click();
  await title(page, 'Reverb').click({ modifiers: ['Shift'] });
  await title(page, 'Amp').click({ button: 'right' });
  await expect(menuOf(page, 'Amp')).toBeVisible();
  await expect(page.locator('.rig-node.is-selected')).toHaveCount(1);
});

test('a lane has a menu: folded, named, saved and dissolved', async ({ app: page }) => {
  await openRig(page);
  await group(page, 'Delay', 'Reverb');
  const lanes = page.locator('.rig-lane-front');
  const open = async (name: string) => {
    await lane(page, name).locator('.rig-lane-head .rig-title').click({ button: 'right' });
    await expect(menuOf(page, `Lane ${name}`)).toBeVisible();
  };

  await open('Lane');
  await item(page, 'Rename…').click();
  const field = page.getByRole('textbox', { name: 'Lane name' });
  await expect(field).toBeFocused();
  await expect(page.getByRole('button', { name: 'REMOVE JACK', exact: true })).toBeHidden();
  await field.fill('Ambience');
  await field.press('Enter');
  await expect(lane(page, 'Ambience').locator('.rig-lane-head')).toBeFocused();

  await open('Ambience');
  await item(page, 'Save lane').click();
  await expect(page.locator('#footer-status')).toHaveText('Lane saved: Ambience');
  await open('Ambience');
  await expect(item(page, 'Update saved lane')).toBeVisible();
  await item(page, 'Fold up').click();
  await expect(lanes).toHaveClass(/is-closed/);

  // Closed, it has the menu anywhere on it.
  await lanes.click({ button: 'right', position: { x: 40, y: 28 } });
  await item(page, 'Bypass').click();
  await expect(lanes).toHaveClass(/is-off/);
  await open('Ambience');
  await item(page, 'Unfold').click();
  await expect(lanes).not.toHaveClass(/is-closed/);

  await open('Ambience');
  await item(page, 'Duplicate').click();
  await expect(lanes).toHaveCount(2);
  await page.keyboard.press('Control+z');

  await open('Ambience');
  await item(page, 'Ungroup').click();
  await expect(lanes).toHaveCount(0);
  await expect(page.locator('.rig-node')).toHaveCount(8);
  await page.keyboard.press('Control+z');
  await open('Ambience');
  await item(page, 'Delete').click();
  await expect(page.locator('.rig-node')).toHaveCount(6);

  // The jacks of a lane keep theirs.
  await page.keyboard.press('Control+z');
  await lanes.locator('.rig-jack--in').first().click({ button: 'right' });
  await expect(page.getByRole('textbox', { name: 'Jack name' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'REMOVE JACK', exact: true })).toBeVisible();
  await expect(page.getByRole('menu')).toHaveCount(0);
});

test('the menu opens and works with the keyboard', async ({ app: page }) => {
  await openRig(page);
  await node(page, 'Amp').focus();
  await page.keyboard.press('Shift+F10');
  await expect(menuOf(page, 'Amp')).toBeVisible();
  await expect(item(page, 'Bypass')).toBeFocused();
  await page.keyboard.press('ArrowDown'); // past what has nothing to do
  await expect(item(page, 'Unplug')).toBeFocused();
  await page.keyboard.press('End');
  await expect(item(page, 'Delete')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(item(page, 'Bypass')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(item(page, 'Delete')).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('g');
  await expect(item(page, 'Group into a lane')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(node(page, 'Amp')).toBeFocused();

  // The menu key, on a knob: the node's.
  await node(page, 'Amp').getByRole('slider', { name: 'Gain' }).focus();
  await page.keyboard.press('ContextMenu');
  await expect(menuOf(page, 'Amp')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(node(page, 'Amp')).toHaveClass(/is-bypassed/);
  await expect(node(page, 'Amp')).toBeFocused();
});

test('the menu stays in the window, and goes when it changes or is scrolled', async ({
  app: page,
}) => {
  await openRig(page);
  await title(page, 'Output').click();
  // With the canvas moved so that a node is in the corner.
  const canvas = await page.locator('.rig-canvas').boundingBox();
  const at = await node(page, 'Output').boundingBox();
  if (!canvas || !at) throw new Error('not on the page');
  const dx = canvas.x + canvas.width - at.x - 40;
  const dy = canvas.y + canvas.height - at.y - 20;
  await page.mouse.move(canvas.x + 5, canvas.y + 5);
  await page.mouse.down();
  await page.mouse.move(canvas.x + 5 + dx, canvas.y + 5 + dy, { steps: 4 });
  await page.mouse.up();
  await page.mouse.click(canvas.x + canvas.width - 10, canvas.y + canvas.height - 8, {
    button: 'right',
  });
  const box = await menuOf(page, 'Output').boundingBox();
  const size = page.viewportSize();
  if (!box || !size) throw new Error('not on the page');
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(size.width);
  expect(box.y + box.height).toBeLessThanOrEqual(size.height);

  await page.mouse.move(canvas.x + 20, canvas.y + 20);
  await page.mouse.wheel(0, 100);
  await expect(page.getByRole('menu')).toHaveCount(0);
  await title(page, 'Delay').click({ button: 'right' });
  await expect(menuOf(page, 'Delay')).toBeVisible();
  await page.setViewportSize({ width: 1100, height: 700 });
  await expect(page.getByRole('menu')).toHaveCount(0);
});

test('what was copied or cut in the menu is pasted from the Add menu', async ({
  app: page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write', 'microphone']);
  await openRig(page);
  const box = await node(page, 'Output').boundingBox();
  if (!box) throw new Error('not on the page');
  const empty = { x: box.x + box.width + 80, y: box.y + 40 };
  const paste = addMenu(page).getByRole('row', { name: 'Paste' });
  await page.mouse.click(empty.x, empty.y, { button: 'right' });
  await expect(paste).toHaveCount(0);
  await page.keyboard.press('Escape');

  await choose(page, 'Reverb', 'Cut');
  await expect(node(page, 'Reverb')).toHaveCount(0);
  await page.mouse.click(empty.x, empty.y, { button: 'right' });
  await paste.click();
  await expect(node(page, 'Reverb')).toHaveCount(1);

  // It is on the clipboard as well.
  await choose(page, 'Delay', 'Copy');
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toContain('"type":"delay"');
  await page.keyboard.press('Control+v');
  await expect(node(page, 'Delay')).toHaveCount(2);
});

test('Ctrl and a click is a right click on a Mac', async ({ app: page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', {
      get: () => 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    });
  });
  await openRig(page);
  await title(page, 'Delay').click();
  // As a Mac sends it: the left button goes down with Ctrl, and then comes the right click.
  await page.keyboard.down('Control');
  await title(page, 'Reverb').click();
  await title(page, 'Reverb').dispatchEvent('contextmenu', { ctrlKey: true, clientX: 300 });
  await page.keyboard.up('Control');
  await expect(menuOf(page, 'Reverb')).toBeVisible();
  await expect(menuOf(page, 'Reverb')).toContainText('⌘C');
  await expect(page.locator('.rig-node.is-selected')).toHaveCount(1);
});
