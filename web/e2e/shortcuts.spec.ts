// The keyboard shortcuts: their page in the settings, and what the keys then do.

import type { Locator, Page } from '@playwright/test';
import {
  chooseIn,
  engage,
  expect,
  group,
  helpWindow,
  lane,
  node,
  openHelp,
  openRig,
  openSettings,
  settingsWindow,
  test,
} from './app';

/** The row of a command. */
const command = (page: Page, name: string) =>
  settingsWindow(page).getByRole('group', { name, exact: true });
const keysOf = (row: Locator) => row.locator('.shortcut-key');
const status = (page: Page) => settingsWindow(page).locator('.window-status');

/** Gives a command one more combination, or tries to. */
async function add(page: Page, name: string, keys: string): Promise<void> {
  await command(page, name).getByRole('button', { name: 'Add keys' }).click();
  await page.keyboard.press(keys);
}

async function closeSettings(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(settingsWindow(page)).toBeHidden();
}

/** Selects a node by its title. */
const select = (page: Page, name: string) => node(page, name).locator('.rig-title').click();

test('new keys count at once, are written everywhere, and stay', async ({ app: page }) => {
  await openRig(page);
  await openSettings(page, 'Shortcuts');
  const undo = command(page, 'Undo');
  await expect(keysOf(undo)).toHaveText(['Ctrl+Z']);

  // A click, the new keys, done.
  await keysOf(undo).click();
  await expect(keysOf(undo)).toHaveText(['Press keys…']);
  await page.keyboard.press('Control+u');
  await expect(keysOf(undo)).toHaveText(['Ctrl+U']);
  await expect(keysOf(undo)).toBeFocused();
  await expect(status(page)).toHaveText('Undo: Ctrl+U.');
  await closeSettings(page);

  const tools = page.getByRole('group', { name: 'Rig tools' });
  const button = tools.getByRole('button', { name: 'UNDO' });
  await expect(button).toHaveAttribute('title', 'Undo (Ctrl+U)');
  await expect(button).toHaveAttribute('aria-keyshortcuts', 'Control+U');
  const works = async () => {
    await select(page, 'Amp');
    await page.keyboard.press('Delete');
    await expect(node(page, 'Amp')).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect(node(page, 'Amp')).toHaveCount(0);
    await page.keyboard.press('Control+u');
    await expect(node(page, 'Amp')).toHaveCount(1);
  };
  await works();
  await page.locator('.menu-bar').getByRole('button', { name: 'EDIT' }).click();
  await expect(page.getByRole('menuitem', { name: 'Undo' })).toContainText('Ctrl+U');
  await page.keyboard.press('Escape');
  await openHelp(page, 'Using the rig');
  await expect(helpWindow(page).locator('#guide-list')).toContainText('Ctrl+U');
  await expect(helpWindow(page).locator('#guide-list')).not.toContainText('Ctrl+Z');
  await page.keyboard.press('Escape');

  // Only what differs is kept.
  const stored = await page.evaluate(() => localStorage.getItem('klirr.shortcuts'));
  expect(stored).toBe('{"undo":["Mod+U"]}');
  await page.reload();
  await expect(page.locator('.rig-node')).toHaveCount(8);
  await expect(button).toHaveAttribute('title', 'Undo (Ctrl+U)');
  await works();
});

test('keys that are taken: replace them or leave them', async ({ app: page }) => {
  await openRig(page);
  await openSettings(page, 'Shortcuts');
  const [fit, lanes] = [command(page, 'Fit the rig'), command(page, 'Group into a lane')];
  await add(page, 'Fit the rig', 'Control+g');
  await expect(fit.getByRole('alert')).toContainText('Ctrl+G is used by “Group into a lane”.');
  await expect(keysOf(lanes)).toHaveText(['Ctrl+G']);

  // Esc is for the question, and not for the window.
  await page.keyboard.press('Escape');
  await expect(fit.getByRole('alert')).toHaveCount(0);
  await expect(settingsWindow(page)).toBeVisible();
  await expect(keysOf(fit)).toHaveCount(0);

  await add(page, 'Fit the rig', 'Control+g');
  await fit.getByRole('button', { name: 'REPLACE' }).click();
  await expect(keysOf(fit)).toHaveText(['Ctrl+G']);
  await expect(keysOf(lanes)).toHaveCount(0);
  await expect(status(page)).toContainText('no longer for Group into a lane');

  // To reset the one asks for what the other has by now.
  await lanes.getByRole('button', { name: 'RESET' }).click();
  await expect(lanes.getByRole('alert')).toContainText('Ctrl+G is used by “Fit the rig”.');
  await lanes.getByRole('button', { name: 'CANCEL' }).click();
  await expect(keysOf(fit)).toHaveText(['Ctrl+G']);

  // The keys do what they are for now.
  await closeSettings(page);
  await group(page, 'Amp', 'Cabinet');
  await expect(page.locator('.rig-lane-front')).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'On the canvas' })).not.toContainText('Ctrl+G');
});

test('some keys stay what they are, and Esc cancels', async ({ app: page }) => {
  await openRig(page);
  await openSettings(page, 'Shortcuts');
  const tuner = command(page, 'Tuner');
  await add(page, 'Tuner', 'Control+c');
  await expect(tuner.getByRole('alert')).toContainText('Ctrl+C always means');
  // It still waits for others.
  await page.keyboard.press('ArrowUp');
  await expect(tuner.getByRole('alert')).toContainText('↑ always means');
  await page.keyboard.press('Escape');
  await expect(tuner.getByRole('button', { name: 'Add keys' })).toBeFocused();
  await expect(tuner.getByRole('alert')).toHaveCount(0);
  await expect(settingsWindow(page)).toBeVisible();

  // The browser's own, in one that lets the page have a go at them.
  await tuner.getByRole('button', { name: 'Add keys' }).click();
  await page.evaluate(() => {
    const init = { key: 't', ctrlKey: true, bubbles: true, cancelable: true };
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', init));
  });
  await expect(tuner.getByRole('alert')).toContainText('The browser keeps Ctrl+T for itself');
  await page.keyboard.press('t');
  await expect(keysOf(tuner)).toHaveText(['T']);

  // Tab goes on, as always, and nothing is waiting any more.
  await tuner.getByRole('button', { name: 'Add keys' }).click();
  await page.keyboard.press('Tab');
  await expect(tuner.getByRole('button', { name: 'RESET' })).toBeFocused();
  await expect(tuner.locator('.is-waiting')).toHaveCount(0);
});

test('keys are removed, and reset one by one or all at once', async ({ app: page }) => {
  await openRig(page);
  const settings = await openSettings(page, 'Shortcuts');
  const resetAll = settings.getByRole('button', { name: 'RESET ALL' });
  await expect(resetAll).toBeDisabled();
  const redo = command(page, 'Redo');
  await expect(redo.getByRole('button', { name: 'RESET' })).toBeHidden();
  await redo.getByRole('button', { name: 'Remove Ctrl+Y' }).click();
  await expect(keysOf(redo)).toHaveText(['Ctrl+Shift+Z']);
  await redo.getByRole('button', { name: 'RESET' }).click();
  await expect(keysOf(redo)).toHaveText(['Ctrl+Y', 'Ctrl+Shift+Z']);
  await expect(resetAll).toBeDisabled();

  await redo.getByRole('button', { name: 'Remove Ctrl+Y' }).click();
  await add(page, 'Library', 'l');
  await resetAll.click();
  // It asks once more.
  await expect(keysOf(redo)).toHaveText(['Ctrl+Shift+Z']);
  await settings.getByRole('button', { name: 'SURE?' }).click();
  await expect(keysOf(redo)).toHaveText(['Ctrl+Y', 'Ctrl+Shift+Z']);
  await expect(keysOf(command(page, 'Library'))).toHaveCount(0);
  await expect(resetAll).toBeDisabled();
  expect(await page.evaluate(() => localStorage.getItem('klirr.shortcuts'))).toBe('{}');
});

test('the search finds a command by its name and its keys', async ({ app: page }) => {
  await openRig(page);
  await page.locator('#menu-settings').click();
  const settings = settingsWindow(page);
  const search = settings.getByRole('combobox', { name: 'Search settings' });
  await search.fill('ctrl+shift+g');
  await expect(settings.locator('.window-result')).toContainText(['Ungroup']);
  await search.fill('duplicate');
  await search.press('Enter');
  await expect(settings.getByRole('heading', { level: 3 })).toHaveText('Shortcuts');
  await expect(settings.locator('.is-found')).toContainText('Duplicate');
});

test('a single key is not for a field, a button that uses it, or what is open', async ({
  app: page,
}) => {
  await openRig(page);
  await openSettings(page, 'Shortcuts');
  await add(page, 'Library', 'l');
  await add(page, 'Tuner', 'Space');
  await add(page, 'Fit the rig', 'Control+f');
  // Not while the settings are open.
  await page.keyboard.press('l');
  await closeSettings(page);
  const library = page.getByRole('region', { name: 'Library', exact: true });
  const tuner = page.getByRole('region', { name: 'Tuner', exact: true });
  await expect(library).toHaveCount(0);

  await select(page, 'Amp');
  await page.keyboard.press('l');
  await expect(library).toBeVisible();
  // It has the keyboard in its search, where an l is an l.
  await page.keyboard.press('l');
  await expect(library.getByRole('searchbox')).toHaveValue('l');
  await expect(library).toBeVisible();
  // Its list goes by keys of its own.
  await library.getByRole('listbox').focus();
  await page.keyboard.press('l');
  await expect(library).toBeVisible();

  // The space bar presses the button that has the keyboard, and only that.
  await select(page, 'Amp');
  const button = page.getByRole('button', { name: 'LIBRARY' });
  await button.focus();
  await page.keyboard.press('Space');
  await expect(library).toHaveCount(0);
  await expect(tuner).toHaveCount(0);
  await select(page, 'Amp');
  await page.keyboard.press('Space');
  await expect(tuner).toBeVisible();
});

test('the sound starts, is bypassed and stops with keys', async ({ app: page }) => {
  await openRig(page);
  await openSettings(page, 'Shortcuts');
  await add(page, 'Engage / Stop', 'F2');
  await add(page, 'Bypass all', 'b');
  await closeSettings(page);
  await expect(page.locator('#start')).toHaveAttribute('title', /\(F2\)$/);
  await page.keyboard.press('F2');
  await expect(page.locator('#status-text')).toHaveText('ACTIVE', { timeout: 15_000 });
  await page.keyboard.press('b');
  await expect(page.locator('#bypass')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('F2');
  await expect(page.locator('#status-text')).toHaveText('OFFLINE');
  await engage(page);
});

test('the window of a panel hears the keys too', async ({ app: page }) => {
  await openRig(page);
  await openSettings(page, 'Shortcuts');
  await add(page, 'Metronome', 'Control+m');
  await closeSettings(page);
  const popup = page.waitForEvent('popup');
  await page
    .getByRole('region', { name: 'Inspector', exact: true })
    .getByRole('button', { name: 'window' })
    .click();
  const view = await popup;
  await view.keyboard.press('Control+m');
  await expect(page.getByRole('region', { name: 'Metronome', exact: true })).toBeVisible();
  await view.keyboard.press('Control+,');
  await expect(settingsWindow(page)).toBeVisible();
});

test('another tab takes over new keys', async ({ app: page, context }) => {
  await openRig(page);
  const other = await context.newPage();
  await other.goto('/?rig');
  await expect(other.locator('.rig-node')).toHaveCount(8);
  // With a menu open, which shows them at once.
  await other.locator('.menu-bar').getByRole('button', { name: 'EDIT' }).click();
  const entry = other.getByRole('menuitem', { name: 'Undo' });
  await expect(entry).toContainText('Ctrl+Z');
  await openSettings(page, 'Shortcuts');
  await keysOf(command(page, 'Undo')).click();
  await page.keyboard.press('Control+u');
  await expect(entry).toContainText('Ctrl+U');
});

test('without the rig, there is only what the amp has', async ({ app: page }) => {
  await openSettings(page, 'Shortcuts');
  await expect(settingsWindow(page).locator('.shortcut .setting-name')).toHaveText([
    'Engage / Stop',
    'Bypass',
    'Presets',
    'Cabinet',
    'Tuner',
    'Settings',
    'Help',
  ]);
  await add(page, 'Tuner', 't');
  // Never two commands on one combination, also if the other one is not here.
  await add(page, 'Presets', 'Control+z');
  await expect(command(page, 'Presets').getByRole('alert')).toContainText(
    'Ctrl+Z is used by “Undo”, which is not on this page.',
  );
  await page.keyboard.press('Escape');
  await closeSettings(page);
  await expect(page.locator('#menu-tuner')).toHaveAttribute('title', 'Tuner (T)');
  // The key that opens it closes it again.
  await page.keyboard.press('t');
  await expect(page.locator('#tuner-panel')).toBeVisible();
  await page.keyboard.press('t');
  await expect(page.locator('#tuner-panel')).toBeHidden();
});

test('on a phone, a row with a question is no wider than the page', async ({ app: page }) => {
  await openRig(page);
  await openSettings(page, 'Shortcuts');
  await page.setViewportSize({ width: 375, height: 700 });
  await add(page, 'Redo', 'Control+Shift+g');
  await expect(command(page, 'Redo').getByRole('alert')).toContainText('Ungroup');
  const over = await settingsWindow(page)
    .locator('.window-pages')
    .evaluate((e) => e.scrollWidth - e.clientWidth);
  expect(over).toBe(0);
});

test('broken shortcuts in the storage are the defaults', async ({ app: page }) => {
  await page.evaluate(() => {
    localStorage.setItem('klirr.shortcuts', '{"undo":"Mod+U","redo":[7],"group":');
  });
  await openRig(page);
  await group(page, 'Amp', 'Cabinet');
  await expect(lane(page, 'Lane 1').or(page.locator('.rig-lane-front')).first()).toBeVisible();
  await chooseIn(page, 'Edit', 'Undo');
  await expect(page.locator('.rig-lane-front')).toHaveCount(0);
});
