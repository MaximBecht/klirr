// What helps to find one's way on the rig canvas: icons with names, and what a node does.

import { cabinetMenu, dropFile, expect, openRig, test, toneFile } from './app';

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
