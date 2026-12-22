// The Rig, Edit and View menus in the row above the canvas.

import type { Page } from '@playwright/test';
import { chooseIn, expect, node, openRig, test } from './app';

const button = (page: Page, name: string) =>
  page.locator('.menu-bar').getByRole('button', { name, exact: true });
const menu = (page: Page, name: string) => page.getByRole('menu', { name, exact: true });
const entry = (page: Page, name: string) =>
  page.getByRole('menu').locator('.rig-context-entry', { hasText: name });

test('the Edit menu does what the keys do, when there is something to do', async ({
  app: page,
}) => {
  await openRig(page);
  const nodes = page.locator('.rig-node');
  await button(page, 'EDIT').click();
  await expect(button(page, 'EDIT')).toHaveAttribute('aria-expanded', 'true');
  for (const name of ['Undo', 'Redo', 'Duplicate', 'Delete', 'Group into a lane', 'Ungroup'])
    await expect(entry(page, name)).toHaveAttribute('aria-disabled', 'true');
  await expect(entry(page, 'Undo')).toContainText('Ctrl+Z');
  // A second click closes it.
  await button(page, 'EDIT').click();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(button(page, 'EDIT')).toHaveAttribute('aria-expanded', 'false');

  await node(page, 'Delay').locator('.rig-title').click();
  await chooseIn(page, 'Edit', 'Delete');
  await expect(nodes).toHaveCount(7);
  await chooseIn(page, 'Edit', 'Undo');
  await expect(nodes).toHaveCount(8);
  await chooseIn(page, 'Edit', 'Redo');
  await expect(nodes).toHaveCount(7);
  await chooseIn(page, 'Edit', 'Undo');

  // A cable can be deleted as well.
  await page.locator('.rig-cable').first().locator('.rig-cable-hit').click({ force: true });
  await chooseIn(page, 'Edit', 'Delete');
  await expect(page.locator('.rig-cable')).toHaveCount(6);
  await chooseIn(page, 'Edit', 'Undo');

  await node(page, 'Delay').locator('.rig-title').click();
  await chooseIn(page, 'Edit', 'Duplicate');
  await expect(nodes).toHaveCount(9);
  await chooseIn(page, 'Edit', 'Group into a lane');
  await expect(page.locator('.rig-lane-front')).toHaveCount(1);
  await chooseIn(page, 'Edit', 'Ungroup');
  await expect(page.locator('.rig-lane-front')).toHaveCount(0);
  await chooseIn(page, 'Edit', 'Select all');
  await expect(page.locator('.rig-node.is-selected')).toHaveCount(9);
});

test('the View menu shows the panels that are open, and zooms', async ({ app: page }) => {
  await openRig(page);
  const panel = (name: string) => page.getByRole('region', { name, exact: true });
  const check = (name: string) =>
    page.getByRole('menu').getByRole('menuitemcheckbox', { name, exact: true });
  await button(page, 'VIEW').click();
  await expect(check('Inspector')).toBeChecked();
  await expect(check('Tuner')).not.toBeChecked();
  await check('Tuner').click();
  await expect(panel('Tuner')).toBeVisible();
  await expect(page.locator('#unmute')).toBeVisible(); // as from the toolbar
  await button(page, 'VIEW').click();
  await expect(check('Tuner')).toBeChecked();
  await check('Tuner').click();
  await expect(panel('Tuner')).toHaveCount(0);

  const zoom = async () => parseInt(await page.locator('.rig-zoom').innerText());
  const fitted = await zoom();
  await chooseIn(page, 'View', 'Zoom in');
  expect(await zoom()).toBeGreaterThan(fitted);
  await chooseIn(page, 'View', 'Zoom out');
  await chooseIn(page, 'View', 'Zoom out');
  expect(await zoom()).toBeLessThan(fitted);
  await chooseIn(page, 'View', 'Fit the rig');
  expect(await zoom()).toBe(fitted);
});

test('the Rig menu opens the presets and the Add menu', async ({ app: page }) => {
  await openRig(page);
  await chooseIn(page, 'Rig', 'Presets…');
  await expect(page.locator('#presets-panel')).toBeVisible();
  await page.keyboard.press('Escape');
  await chooseIn(page, 'Rig', 'Add…');
  await expect(page.getByRole('combobox', { name: 'Search what to add' })).toBeFocused();
  await page.keyboard.press('Escape');
});

test('on a phone, each menu is below its name, and in view', async ({ app: page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await openRig(page);
  for (const name of ['Rig', 'Edit', 'View']) {
    const opener = button(page, name.toUpperCase());
    await opener.click();
    await expect(menu(page, name)).toBeInViewport({ ratio: 1 });
    const [b, m] = [await opener.boundingBox(), await menu(page, name).boundingBox()];
    if (!b || !m) throw new Error('not on the page');
    expect(m.x).toBeLessThanOrEqual(b.x);
    expect(m.x + m.width).toBeGreaterThanOrEqual(b.x + b.width);
    expect(Math.abs(m.y - b.y - b.height)).toBeLessThanOrEqual(1);
    await expect(opener).toHaveClass(/is-open/);
    await opener.click();
  }
});

test('the menus work with the keyboard, and follow the pointer', async ({ app: page }) => {
  await openRig(page);
  await button(page, 'RIG').focus();
  await page.keyboard.press('ArrowDown');
  await expect(entry(page, 'Presets…')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(menu(page, 'Edit')).toBeVisible();
  await expect(entry(page, 'Select all')).toBeFocused(); // there is nothing to undo
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(menu(page, 'View')).toBeVisible();
  await expect(page.getByRole('menu')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(button(page, 'VIEW')).toBeFocused();

  // The pointer opens none by itself, but with one open, the next.
  await button(page, 'RIG').hover();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await button(page, 'RIG').click();
  await button(page, 'VIEW').hover();
  await expect(menu(page, 'View')).toBeVisible();
  await expect(button(page, 'RIG')).toHaveAttribute('aria-expanded', 'false');
  await page.locator('.rig-canvas').click({ position: { x: 5, y: 200 } });
  await expect(page.getByRole('menu')).toHaveCount(0);

  await page.goto('/');
  await expect(page.locator('.menu-item')).toHaveText([
    'PRESETS',
    'CABINET',
    'TUNER',
    'SETTINGS',
    'HELP',
  ]);
});
