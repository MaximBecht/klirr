// The window of the presets, above the rig: finding one among many, and keeping them in order.

import type { Page } from '@playwright/test';
import { expect, openPreset, openRig, presetCard, test } from './app';

const panel = (page: Page) => page.locator('#presets-panel');
const cards = (page: Page) => page.locator('.gallery-card');
const search = (page: Page) => page.getByRole('searchbox', { name: 'Search presets' });
const status = (page: Page) => page.locator('.gallery-status');
const filter = (page: Page, name: string) =>
  page.getByRole('toolbar', { name: 'Filters' }).getByRole('button', { name });
const tagsOf = (page: Page, name: string) => presetCard(page, name).locator('.gallery-tag');

interface Stored {
  name: string;
  tags?: string[];
  favourite?: boolean;
  saved?: number;
}

const stored = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('klirr.rig-presets.v1') ?? '[]') as Stored[]);

/** Puts presets into the storage, each with a small rig, and opens the window. */
async function openWith(page: Page, presets: readonly Stored[]): Promise<void> {
  await page.evaluate((list) => {
    const rig = {
      nodes: [
        { id: 'in', type: 'input', x: 0, y: 0 },
        { id: 'od', type: 'overdrive', x: 200, y: 0 },
      ],
    };
    localStorage.setItem('klirr.rig-presets.v1', JSON.stringify(list.map((p) => ({ ...p, rig }))));
  }, presets);
  await openRig(page);
  await page.locator('.rig-presets').click();
  await expect(panel(page)).toBeVisible();
}

const SOME: readonly Stored[] = [
  { name: 'Verse', tags: ['Live', 'Clean'], saved: 1 },
  { name: 'Chorus', tags: ['live'], saved: 3 },
  { name: 'Sketch', saved: 2 },
];

test('presets are found by a search and by filters', async ({ app: page }) => {
  await openWith(page, SOME);
  await expect(cards(page)).toHaveCount(10);
  await expect(search(page)).toBeFocused();

  // By name, by kind of sound, by tag, and by what is in it.
  await page.keyboard.type('solo');
  await expect(page.locator('.gallery-name')).toHaveText(['Soaring Solo', 'Showcase: Nordlicht']);
  await search(page).fill('live');
  await expect(cards(page)).toHaveCount(2);
  await search(page).fill('nothing like it');
  await expect(cards(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'SHOW ALL PRESETS' }).click();
  await expect(cards(page)).toHaveCount(10);

  // Filters count together. A tag that is a kind of sound is among those.
  await filter(page, 'Clean').click();
  await expect(cards(page)).toHaveCount(2);
  await expect(presetCard(page, 'Crystal Clean')).toBeVisible();
  await filter(page, 'Live').click();
  await expect(cards(page)).toHaveCount(1);
  await expect(presetCard(page, 'Verse')).toBeVisible();
  await expect(filter(page, 'Live')).toHaveAttribute('aria-pressed', 'true');
  await filter(page, 'Clean').click();
  await expect(cards(page)).toHaveCount(2);
  await page.getByRole('button', { name: 'CLEAR' }).click();
  await filter(page, 'Comes with Klirr').click();
  await expect(cards(page)).toHaveCount(7);
  await filter(page, 'Your presets').click();
  await page.getByLabel('Order').selectOption('saved');
  await expect(page.locator('.gallery-name')).toHaveText(['Chorus', 'Sketch', 'Verse']);

  // The order and the layout are kept, and the search is not.
  await page.getByRole('radio', { name: 'List' }).click();
  await openRig(page);
  await page.locator('.rig-presets').click();
  await expect(page.getByRole('radio', { name: 'List' })).toBeChecked();
  await expect(page.locator('.gallery-name').first()).toHaveText('Chorus');
});

test('favourites are the user’s own and what comes with Klirr', async ({ app: page }) => {
  await openWith(page, SOME);
  await filter(page, 'Favourites').click();
  await expect(page.locator('.gallery-empty')).toContainText('No favourites yet');
  await page.getByRole('button', { name: 'CLEAR' }).click();
  const star = (name: string) =>
    presetCard(page, name).getByRole('button', { name: 'Favourite', exact: true });
  await star('Chorus').click();
  await star('Heavy Riffs').click();
  await expect(star('Chorus')).toHaveAttribute('aria-pressed', 'true');
  await expect(star('Heavy Riffs')).toBeFocused();

  await openRig(page);
  await page.locator('.rig-presets').click();
  await filter(page, 'Favourites').click();
  await expect(page.locator('.gallery-name')).toHaveText(['Chorus', 'Heavy Riffs']);
  await star('Heavy Riffs').click();
  await expect(cards(page)).toHaveCount(1);
  // What comes with Klirr cannot be changed.
  await page.getByRole('button', { name: 'CLEAR' }).click();
  await expect(cards(page).getByRole('button', { name: 'EDIT' })).toHaveCount(3);
  await expect(cards(page).getByRole('button', { name: 'DELETE' })).toHaveCount(3);
});

test('a preset is saved with tags, and keeps them', async ({ app: page }) => {
  await openWith(page, []);
  await filter(page, 'Your presets').click();
  await expect(page.locator('.gallery-empty')).toContainText('No presets of your own yet');
  await filter(page, 'Comes with Klirr').click();
  const name = page.locator('#preset-name');
  const save = page.locator('#preset-save');
  const tags = page.locator('#preset-form').getByLabel('Tags', { exact: true });
  const chips = page.locator('#preset-form .tag-chip');

  await name.fill('Mine');
  await tags.click();
  // One with a comma, one with Enter, one just typed; and one too many, taken back.
  await page.keyboard.type('Live, oops');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('live');
  await page.keyboard.press('Enter');
  await expect(chips).toHaveText(['Live']);
  await page.keyboard.type('  Big   room ');
  await save.click();
  await expect(status(page)).toHaveText('Preset saved: Mine');
  // It is in view, whatever was filtered before.
  await expect(presetCard(page, 'Mine')).toBeInViewport();
  await expect(presetCard(page, 'Mine')).toHaveAttribute('aria-current', 'true');
  await expect(tagsOf(page, 'Mine')).toHaveText(['Big room', 'Live']);
  await expect(chips).toHaveText(['Big room', 'Live']);

  // Another name has none; the known one brings them back, and keeps them.
  await name.fill('Min');
  await expect(chips).toHaveCount(0);
  await name.fill('mine');
  await expect(chips).toHaveCount(2);
  await expect(save).toHaveText('UPDATE');
  await save.click();
  await expect(status(page)).toHaveText('Preset updated: mine');
  await expect(tagsOf(page, 'mine')).toHaveCount(2);
  await page.getByRole('button', { name: 'Remove tag Big room' }).click();
  await save.click();
  await expect(tagsOf(page, 'mine')).toHaveText(['Live']);
  expect(await stored(page)).toMatchObject([{ name: 'mine', tags: ['Live'] }]);
});

test('a preset is renamed, tagged and deleted', async ({ app: page }) => {
  await openWith(page, SOME);
  await openPreset(page, presetCard(page, 'Sketch'));
  await page.locator('.rig-presets').click();
  const sketch = presetCard(page, 'Sketch');
  await expect(sketch).toHaveAttribute('aria-current', 'true');
  await sketch.getByRole('button', { name: 'EDIT' }).click();
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  await expect(name).toBeFocused();

  // Not the name of another, which would be lost.
  await name.fill('verse');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toHaveText('There is another preset with the name verse.');
  await name.fill('Bridge');
  await page.keyboard.press('Tab');
  await page.keyboard.type('Studio,');
  await page.keyboard.press('Enter');
  await expect(sketch).toHaveCount(0);
  const bridge = presetCard(page, 'Bridge');
  await expect(tagsOf(page, 'Bridge')).toHaveText(['Studio']);
  // It is still the one on the canvas, and the form is about it.
  await expect(bridge).toHaveAttribute('aria-current', 'true');
  await expect(page.locator('#preset-name')).toHaveValue('Bridge');
  await expect(bridge.getByRole('button', { name: 'EDIT' })).toBeFocused();

  // Escape is for the form first, and then for the window.
  await page.keyboard.press('Enter');
  await name.fill('Never');
  await page.keyboard.press('Escape');
  await expect(bridge).toBeVisible();
  await expect(panel(page)).toBeVisible();

  await bridge.getByRole('button', { name: 'DELETE' }).click();
  await expect(bridge).toBeVisible();
  await bridge.getByRole('button', { name: 'SURE?' }).click();
  await expect(status(page)).toHaveText('Preset deleted: Bridge');
  await expect(bridge).toHaveCount(0);
  await expect(filter(page, 'Studio')).toHaveCount(0);
  expect((await stored(page)).map((p) => p.name)).toEqual(['Chorus', 'Verse']);
  // The next one has the keyboard.
  await expect(presetCard(page, 'Chorus')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
});

test('the keyboard goes through the presets', async ({ app: page }) => {
  await openWith(page, SOME);
  await page.keyboard.press('ArrowDown');
  await expect(presetCard(page, 'Chorus')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(presetCard(page, 'Sketch')).toBeFocused();
  // Three to a row: below the second are the second of what comes with Klirr, and so on.
  await page.keyboard.press('ArrowDown');
  await expect(presetCard(page, 'Default Rig')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(search(page)).toBeFocused();
  // For Tab, all of them are one stop.
  await presetCard(page, 'Sketch').focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(presetCard(page, 'Sketch').getByRole('button', { name: 'EDIT' })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.locator('#preset-name')).toBeFocused();
  await presetCard(page, 'Sketch').focus();
  await page.keyboard.press('Enter');
  await expect(panel(page)).toBeHidden();
  await expect(page.locator('.rig-node')).toHaveCount(2);
});

test('hundreds of presets stay in hand, and only what is seen is drawn', async ({ app: page }) => {
  const many = Array.from({ length: 500 }, (_, i) => ({
    name: `Take ${i + 1}`,
    tags: [`Tag ${i % 40}`],
  }));
  await openWith(page, many);
  await expect(cards(page)).toHaveCount(507);
  const pictures = page.locator('.gallery-picture > svg');
  await expect(pictures.first()).toBeVisible();
  expect(await pictures.count()).toBeLessThan(40);
  const save = page.locator('#preset-save');
  await presetCard(page, 'Take 400').scrollIntoViewIfNeeded();
  await expect(presetCard(page, 'Take 400').locator('svg.mini')).toBeVisible();
  await expect(search(page)).toBeInViewport();
  await expect(save).toBeInViewport();
  // What is on the canvas is in view when the window opens again.
  await openPreset(page, presetCard(page, 'Take 400'));
  await page.locator('.rig-presets').click();
  await expect(presetCard(page, 'Take 400')).toBeInViewport();
});

test('presets fit a phone', async ({ app: page }) => {
  await page.setViewportSize({ width: 375, height: 700 });
  await openWith(page, SOME);
  const fits = () =>
    panel(page).evaluate((e) => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight);
  expect(await fits()).toBe(true);
  await expect(page.locator('#preset-save')).toBeInViewport();
  await expect(filter(page, 'Live')).toBeHidden();
  await page.getByRole('button', { name: 'FILTERS' }).click();
  await filter(page, 'Live').click();
  await page.getByRole('button', { name: 'SHOW 2' }).click();
  await expect(cards(page)).toHaveCount(2);
  await expect(presetCard(page, 'Chorus')).toBeInViewport();
  await expect(page.getByRole('button', { name: 'FILTERS · 1' })).toBeVisible();
  await page.getByRole('radio', { name: 'List' }).click();
  await expect(presetCard(page, 'Verse')).toBeInViewport();
  expect(await fits()).toBe(true);
  // Nothing is too small to read.
  const smallest = await panel(page).evaluate((e) =>
    Math.min(...[...e.querySelectorAll('*')].map((c) => parseFloat(getComputedStyle(c).fontSize))),
  );
  expect(smallest).toBeGreaterThanOrEqual(0.72 * 16);
});
