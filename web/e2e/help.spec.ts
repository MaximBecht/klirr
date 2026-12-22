// The window with the help: its pages, its search, and bug reports.

import { readFile } from 'node:fs/promises';
import { expect, helpWindow, openHelp, openRig, openSettings, settingsWindow, test } from './app';

test('the help has pages, and a search that finds its topics', async ({ app: page }) => {
  await openRig(page);
  await page.locator('#menu-help').click();
  const help = helpWindow(page);
  const heading = help.getByRole('heading', { level: 3 });
  await expect(help.locator('.window-link')).toHaveText([
    'Using the rig',
    'Latency',
    'Report a bug',
    'About',
  ]);
  await expect(heading).toHaveText('Using the rig');
  await expect(help.getByText('Double-click a cable')).toBeVisible();

  const search = help.getByRole('combobox', { name: 'Search help' });
  const found = help.locator('.is-found');
  await search.fill('bluetooth');
  await search.press('Enter');
  await expect(heading).toHaveText('Latency');
  await expect(found).toContainText('Use wired headphones');
  // By a word that is not in the text.
  await search.fill('disconnect');
  await search.press('Enter');
  await expect(heading).toHaveText('Using the rig');
  await expect(found).toContainText('Unplug it.');
  await search.fill('zzz');
  await expect(help.getByText('No matching help topics')).toBeVisible();
});

test('the amp has no help for the rig', async ({ app: page }) => {
  await page.locator('#menu-help').click();
  const help = helpWindow(page);
  await expect(help.locator('.window-link')).toHaveText(['Latency', 'Report a bug', 'About']);
  await expect(page.locator('#guide-list')).toHaveCount(0);
});

test('the latency in the settings and in the help lead to each other', async ({ app: page }) => {
  const settings = await openSettings(page, 'Latency');
  await settings.getByRole('button', { name: 'Help: Latency' }).click();
  const help = helpWindow(page);
  await expect(settingsWindow(page)).toBeHidden();
  await expect(help.getByText('What to expect')).toBeVisible();
  await help.getByRole('button', { name: 'Settings: Latency' }).click();
  await expect(help).toBeHidden();
  await expect(settings.getByRole('region', { name: 'Latency', exact: true })).toBeVisible();
});

test('a bug report holds the setup only if that is switched on', async ({ app: page }) => {
  const help = await openHelp(page, 'Report a bug');
  const setup = help.getByRole('button', { name: 'My system and audio setup' });
  const save = help.getByRole('button', { name: 'SAVE FILE' });
  const copy = help.getByRole('button', { name: 'COPY' });
  await expect(setup).toHaveAttribute('aria-pressed', 'false');
  await expect(save).toBeDisabled();
  await expect(copy).toBeDisabled();
  // What it would be can be seen before.
  await help.getByText('What is included').click();
  const preview = help.locator('#report-preview');
  await expect(preview).toContainText('Browser audio');

  await setup.click();
  await expect(setup).toHaveText('ON');
  const download = page.waitForEvent('download');
  await save.click();
  const text = await readFile(await (await download).path(), 'utf8');
  expect(text).toBe(await preview.textContent());
  await expect(help.locator('#report-status')).toContainText('Saved the report');

  await setup.click();
  await expect(save).toBeDisabled();
});

test('about says which Klirr this is, and where to find more', async ({ app: page }) => {
  const help = await openHelp(page, 'About');
  await expect(help.locator('#about-logo')).toContainText('Klirr');
  await expect(help.locator('#about-logo svg')).toBeVisible();
  await expect(help.locator('#about-version')).toHaveText(/\d+\.\d+/);
  await expect(help.locator('#about-license')).toHaveText('MIT');
  await expect(
    help.getByRole('link', { name: 'github.com/MaximBecht/klirr', exact: true }),
  ).toHaveAttribute('href', 'https://github.com/MaximBecht/klirr');
  await expect(help.getByRole('link', { name: 'klirr.bechtstudio.com' })).toHaveCount(0);
});

test('on a phone, the help fits', async ({ app: page }) => {
  await page.setViewportSize({ width: 375, height: 700 });
  await openRig(page);
  await page.locator('#menu-help').click();
  const help = helpWindow(page);
  for (const name of ['Using the rig', 'Latency', 'Report a bug', 'About']) {
    await help.getByRole('button', { name, exact: true }).click();
    await expect(help.getByRole('region', { name, exact: true })).toBeVisible();
    const over = await help.locator('.window-pages').evaluate((e) => e.scrollWidth - e.clientWidth);
    expect(over, name).toBe(0);
    await help.getByRole('button', { name: 'All of help' }).click();
  }
  // The rig's header leaves out the line below the name; the logo has it.
  await help.getByRole('button', { name: 'About', exact: true }).click();
  await expect(help.locator('#about-logo').getByText('open-source guitar amp')).toBeVisible();
});
