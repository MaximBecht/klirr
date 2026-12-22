// What helps to find one's way on the rig canvas: icons with names, and what a node does.

import { expect, openRig, test } from './app';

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
