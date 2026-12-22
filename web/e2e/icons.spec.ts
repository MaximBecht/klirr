// What helps to find one's way on the rig canvas: icons with names, and what a node does.

import type { Locator, Page } from '@playwright/test';
import { cabinetMenu, dropFile, expect, openRig, test, toneFile } from './app';

test('every button of the rig view has a name, and one with only an icon says more', async ({
  app: page,
}) => {
  await openRig(page);
  const add = page.getByRole('button', { name: '+ ADD' });
  for (const what of ['Looper', 'Wide Rhythm']) {
    await add.click();
    await page.getByRole('combobox', { name: 'Search what to add' }).fill(what);
    await page.keyboard.press('Enter');
  }
  await page.getByRole('button', { name: 'LIBRARY' }).click();
  await page.locator('.assets-row').first().click();

  const nameAll = async (root: Page | Locator) => {
    const buttons = await root.getByRole('button').all();
    for (const b of buttons) await expect(b).toHaveAccessibleName(/\w/);
    return buttons.length;
  };
  expect(await nameAll(page)).toBeGreaterThan(80);
  for (const menu of ['PRESETS', 'SETTINGS', 'HELP']) {
    await page.locator('.menu-bar').getByRole('button', { name: menu }).click();
    const panel = page.getByRole('dialog');
    await expect(panel.getByRole('button', { name: 'Close' })).toBeVisible();
    await nameAll(panel);
    await page.keyboard.press('Escape');
  }
  // What the icons stand for, with the keys that do the same.
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await expect(button('UNDO')).toHaveAttribute('title', 'Undo (Ctrl+Z)');
  await expect(button('REDO')).toHaveAttribute('title', 'Redo (Ctrl+Y)');
  const icons = page.locator(':is(.rig-toolbar, .rig-view-tools) .btn--icon');
  await expect(icons).toHaveCount(5);
  for (const b of await icons.all()) await expect(b).toHaveAttribute('title', /\w/);
  // No icon of the page's HTML was forgotten, or misspelled.
  await expect(page.locator('[data-icon]')).toHaveCount(0);
});

test('the Add menu says what an entry does, and finds it by that', async ({ app: page }) => {
  await openRig(page);
  await page.getByRole('button', { name: '+ ADD' }).click();
  const menu = page.getByRole('group', { name: 'Add a node' });
  const about = menu.locator('.rig-menu-about');
  const rows = menu.getByRole('row');
  const field = menu.getByRole('combobox');
  await expect(about).toContainText('Silences hum');
  await expect(rows.first()).toHaveAccessibleDescription(/^Silences hum/);
  await page.keyboard.press('ArrowDown');
  await expect(about).toContainText('Evens out');

  await field.fill('echoes');
  await expect(rows.first()).toContainText('Delay');
  await expect(about).toContainText('Echoes');
  // What is called that comes first.
  await field.fill('split');
  await expect(rows.first()).toContainText('Left/Right Split');
  await field.fill('two amps');
  await expect(rows).toHaveText(/Wide Rhythm/);
  await field.fill('zzz');
  await expect(about).toHaveText('');
});

test('the Cabinet menu is on the amp page only, as the rig has it on the node', async ({
  app: page,
}) => {
  await page.getByRole('button', { name: 'CABINET', exact: true }).click();
  await expect(page.locator('#cabinet-panel')).toBeVisible();

  await openRig(page);
  await expect(page.getByRole('button', { name: 'TUNER', exact: true })).toBeVisible();
  await expect(page.locator('#menu-cabinet, #cabinet-panel')).toHaveCount(0);
  const chosen = cabinetMenu(page).locator('option:checked');
  await dropFile(page, toneFile('Dropped.wav', 0.1));
  await expect(chosen).toHaveText('Dropped.wav');
  const picker = page.waitForEvent('filechooser');
  await cabinetMenu(page).selectOption('Add a file…');
  await (await picker).setFiles(toneFile('Chosen.wav', 0.2));
  await expect(chosen).toHaveText('Chosen.wav');
});
