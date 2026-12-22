// The window with the app's settings: its pages, its search, and what the rig has there.

import { expect, openRig, openSettings, settingsWindow, test } from './app';

test('the settings have pages, and open where they were left', async ({ app: page }) => {
  await openRig(page);
  const settings = settingsWindow(page);
  const links = settings.locator('.window-link');
  const heading = settings.getByRole('heading', { level: 3 });
  await page.locator('#menu-settings').click();
  await expect(links).toHaveText(['Device', 'Latency', 'Workspace']);
  await expect(heading).toHaveText('Device');

  // Every page has an icon.
  await expect(settings.locator('.window-link > svg')).toHaveCount(3);
  await links.nth(1).click();
  await expect(heading).toHaveText('Latency');

  // It opens where it was left, with its shortcut too; the status line is about the devices.
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();
  await page.keyboard.press('Control+,');
  await expect(heading).toHaveText('Latency');
  await page.keyboard.press('Escape');
  await page.locator('#status').click();
  await expect(heading).toHaveText('Device');
});

test('the search lists settings below their pages, and goes to them', async ({ app: page }) => {
  await openRig(page);
  await page.locator('#menu-settings').click();
  const settings = settingsWindow(page);
  const heading = settings.getByRole('heading', { level: 3 });
  const search = settings.getByRole('combobox', { name: 'Search settings' });
  const groups = settings.locator('.window-result-group');
  const results = settings.locator('.window-result');
  const found = settings.locator('.is-found');

  // Several on a page: the page on top, with its icon, and they below it.
  await search.fill('input');
  const device = groups.filter({ hasText: 'Device' });
  await expect(device.locator('svg')).toHaveCount(1);
  await expect(device.getByRole('option').first()).toHaveText('Device');
  await expect(device.getByRole('option', { name: 'Input channel' })).toBeVisible();
  await expect(device.getByText('Output')).toHaveCount(0);
  await expect(device.locator('mark').first()).toHaveText('Input');
  // The list of pages stays as it is.
  await expect(settings.locator('.window-link')).toHaveCount(3);

  // A single one is one entry, with its page. A click goes there and shows which one it is.
  await search.fill('hints');
  await expect(results).toHaveCount(1);
  await expect(results).toContainText('Workspace');
  await expect(results).toContainText('Line of hints');
  await results.click();
  await expect(heading).toHaveText('Workspace');
  await expect(found).toContainText('Line of hints');
  await expect(results).toHaveCount(0);
  // The keyboard goes on at its control, and the highlight goes away.
  await page.keyboard.press('Tab');
  await expect(settings.getByRole('button', { name: 'Line of hints' })).toBeFocused();
  await expect(found).toHaveCount(0);

  // With the keyboard, and by a word that is not shown.
  await search.fill('loopback');
  await expect(results).toHaveCount(1);
  await search.press('Enter');
  await expect(heading).toHaveText('Latency');
  await expect(found).toContainText('From string to ear');
  await search.fill('input');
  await expect(results.first()).toHaveAttribute('aria-selected', 'true');
  await search.press('ArrowDown');
  await expect(results.nth(1)).toHaveAttribute('aria-selected', 'true');
  await search.press('Enter');
  await expect(heading).toHaveText('Device');
  await expect(found).toHaveCount(1);

  // The page itself. Nothing on it is highlighted then.
  await search.fill('workspace');
  await results.first().click();
  await expect(heading).toHaveText('Workspace');
  await expect(found).toHaveCount(0);

  await search.fill('zzz');
  await expect(settings.getByText('No matching settings')).toBeVisible();
  // Esc puts away the results first, then the window.
  await search.press('Escape');
  await expect(settings.getByText('No matching settings')).toBeHidden();
  await expect(settings).toBeVisible();
  await search.press('Escape');
  await expect(settings).toBeHidden();
  await page.locator('#menu-settings').click();
  await expect(search).toHaveValue('');
});

test('the search finds figures that only show while audio runs', async ({ app: page }) => {
  await page.locator('#menu-settings').click();
  const settings = settingsWindow(page);
  await settings.getByRole('combobox', { name: 'Search settings' }).fill('dropouts');
  await settings
    .getByRole('option', { name: /Dropouts/ })
    .last()
    .click();
  // What is there in their place until then.
  await expect(settings.locator('.is-found')).toContainText('Audio is off');
});

test('the explanation of the latency is in the help', async ({ app: page }) => {
  await openSettings(page, 'Latency');
  await page.getByRole('button', { name: 'Help: Latency' }).click();
  await expect(settingsWindow(page)).toBeHidden();
  await expect(page.locator('#latency-guide')).toContainText('What to expect');
  await expect(page.locator('#latency-guide .panel-text')).toBeInViewport();
});

test('the amp has no settings of the rig', async ({ app: page }) => {
  await page.locator('#menu-settings').click();
  await expect(settingsWindow(page).locator('.window-link')).toHaveText(['Device', 'Latency']);
  await expect(page.locator('#interface-level')).toHaveCount(0);
});

test('the workspace: hints that stay hidden, and panels back in their places', async ({
  app: page,
}) => {
  await openRig(page);
  const tools = page.getByRole('group', { name: 'Rig tools' });
  const library = page.getByRole('region', { name: 'Library', exact: true });
  const inspector = page.getByRole('region', { name: 'Inspector', exact: true });
  const hints = page.getByRole('list', { name: 'On the canvas' });
  await tools.getByRole('button', { name: 'LIBRARY' }).click();
  await tools.getByRole('button', { name: 'INSPECTOR' }).click();
  await expect(library).toBeVisible();
  await expect(inspector).toHaveCount(0);
  await expect(hints).toBeVisible();

  const settings = await openSettings(page, 'Workspace');
  await settings.getByRole('button', { name: 'Line of hints' }).click();
  await expect(hints).toBeHidden();
  await settings.getByRole('button', { name: 'RESET' }).click();
  await expect(library).toHaveCount(0);
  await expect(inspector).toBeVisible();
  // What the app says is seen in front of it, too.
  await expect(settings.locator('.window-status')).toHaveText(/panels are back/);

  await page.reload();
  await expect(page.locator('.rig-node')).toHaveCount(8);
  await expect(hints).toBeHidden();
  await expect(inspector).toBeVisible();
});

test('on a phone, the list of pages comes first', async ({ app: page }) => {
  await page.setViewportSize({ width: 375, height: 700 });
  const settings = settingsWindow(page);
  const device = settings.getByRole('region', { name: 'Device', exact: true });
  await page.locator('#menu-settings').click();
  const search = settings.getByRole('combobox', { name: 'Search settings' });
  await expect(search).toBeVisible();
  await expect(device).toBeHidden();
  await settings.getByRole('button', { name: 'Device', exact: true }).click();
  await expect(device).toBeVisible();
  await expect(search).toBeHidden();
  // Nothing is wider than the page.
  const over = await settings
    .locator('.window-pages')
    .evaluate((e) => e.scrollWidth - e.clientWidth);
  expect(over).toBe(0);
  await settings.getByRole('button', { name: 'All of settings' }).click();
  await expect(device).toBeHidden();
  // A result makes way for its page.
  await search.fill('tone');
  await settings.locator('.window-result', { hasText: 'Test tone' }).click();
  await expect(device).toBeVisible();
  await expect(settings.locator('.is-found')).toContainText('Test tone');
  await expect(settings.locator('.is-found')).toBeInViewport();
  // What is about one page goes right there.
  await page.keyboard.press('Escape');
  await page.locator('#status').click();
  await expect(device).toBeVisible();
});
