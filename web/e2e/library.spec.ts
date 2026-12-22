// The library with a lot in it: tags, folders, the long list, and the player.

import type { Page } from '@playwright/test';
import { engage, expect, heard, node, openRig, presetCard, test, toneFile } from './app';

const says = '#footer-status';
const libraryOf = (page: Page) => page.getByRole('region', { name: 'Library' });
const listOf = (page: Page) => libraryOf(page).getByRole('listbox');
const rowOf = (page: Page, name: string) =>
  listOf(page).getByRole('option').filter({ hasText: name });
const detailsOf = (page: Page) => libraryOf(page).getByRole('group', { name: 'Chosen asset' });
const count = (page: Page, text: string) =>
  expect(libraryOf(page).getByText(text, { exact: true })).toBeVisible();
const add = (page: Page, ...files: ReturnType<typeof toneFile>[]) =>
  page.getByLabel('Files for the library').setInputFiles(files);

async function openLibrary(page: Page): Promise<void> {
  await openRig(page);
  await page.getByRole('button', { name: 'LIBRARY' }).click();
  await expect(libraryOf(page)).toBeVisible();
}

/** Makes the library believe that it has thousands of files, half of them in folders. */
async function fillLibrary(page: Page, n: number): Promise<void> {
  await page.evaluate(async (n) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('klirr-sounds', 1);
      r.onsuccess = () => {
        resolve(r.result);
      };
      r.onerror = () => {
        reject(new Error('no database'));
      };
    });
    const t = db.transaction('info', 'readwrite');
    for (let i = 0; i < n; i++) {
      const kind = i % 2 ? 'ir' : 'sample';
      const name = `${kind === 'ir' ? 'Cab' : 'Take'} ${i}.wav`;
      const folder = ['', '', 'Studio/Old', 'Studio/New'][i % 4];
      const id = i.toString(16).padStart(32, '0');
      t.objectStore('info').put({ id, kind, name, folder, size: 5000, seconds: 1 });
    }
    await new Promise((done) => (t.oncomplete = done));
    db.close();
  }, n);
  await page.reload();
  await expect(libraryOf(page)).toBeVisible();
}

test('tags are given to one asset or to several, and filter with the rest', async ({
  app: page,
}) => {
  await openLibrary(page);
  await add(page, toneFile('Dark.wav', 0.1), toneFile('Bright.wav', 0.2), toneFile('Song.wav', 4));
  await count(page, '24 of 24');
  const details = detailsOf(page);
  const input = details.getByLabel('Add a tag');
  const tags = details.getByRole('group', { name: 'Tags' });

  // To one: cleaned, and each once.
  await rowOf(page, 'Dark.wav').click();
  await input.fill('  Live   set , live SET, V30');
  await input.press('Enter');
  await expect(input).toHaveValue('');
  await expect(input).toBeFocused();
  await expect(tags.locator('.tag')).toHaveText(['Live set', 'V30']);
  await expect(rowOf(page, 'Dark.wav')).toContainText('#Live set #V30');

  // To several, written as before.
  await rowOf(page, 'Bright.wav').click();
  await rowOf(page, 'Dark.wav').click({ modifiers: ['Control'] });
  await expect(details).toContainText('2 chosen');
  await expect(tags.locator('.tag')).toHaveText(['Live set 1/2', 'V30 1/2']);
  await input.fill('LIVE SET');
  await input.press('Enter');
  await expect(tags.locator('.tag')).toHaveText(['Live set', 'V30 1/2']);
  await details.getByRole('button', { name: 'Favourite' }).click();
  await expect(rowOf(page, 'Bright.wav').locator('.icon--star')).toBeVisible();

  // Filtered by them, by the search and by the kind.
  await tags.getByRole('button', { name: 'Live set', exact: true }).click();
  await count(page, '2 of 24');
  await libraryOf(page).getByRole('button', { name: 'Filters' }).click();
  const menu = libraryOf(page).getByLabel('Tag', { exact: true });
  await expect(menu.locator('option')).toHaveText(['Another tag', 'Favourite (2)', 'V30 (1)']);
  await menu.selectOption('V30 (1)');
  await count(page, '1 of 24');
  await libraryOf(page).getByRole('button', { name: 'Do not ask for V30' }).click();
  await libraryOf(page).getByLabel('Search the library').fill('bright');
  await count(page, '1 of 24');
  await libraryOf(page)
    .getByRole('button', { name: /^Samples/ })
    .click();
  await expect(libraryOf(page).getByText('Nothing found')).toBeVisible();
  await libraryOf(page).getByRole('button', { name: /^All/ }).click();
  await libraryOf(page).getByLabel('Search the library').fill('');
  await libraryOf(page).getByRole('button', { name: 'Do not ask for Live set' }).click();
  await count(page, '24 of 24');

  // What is being tagged stays in the list of what has no tags.
  await menu.selectOption(/^Without tags/.exec((await menu.innerText()).trim())?.[0] ?? ' ');
  await rowOf(page, 'Song.wav').click();
  await input.fill('Loud');
  await input.press('Enter');
  await expect(rowOf(page, 'Song.wav')).toContainText('#Loud');
  await tags.getByRole('button', { name: 'Remove tag Loud' }).click();
  await expect(input).toBeFocused();
  await expect(tags.locator('.tag')).toHaveCount(0);

  // They are there on the next visit, and a file has them again under another name.
  await page.reload();
  await count(page, '24 of 24');
  await rowOf(page, 'Dark.wav').click();
  await details.getByRole('button', { name: 'DELETE' }).click();
  await details.getByRole('button', { name: 'SURE?' }).click();
  await count(page, '23 of 23');
  await add(page, { ...toneFile('Dark.wav', 0.1), name: 'Renamed.wav' });
  await expect(tags.locator('.tag')).toHaveText(['Live set', 'V30']);
  await expect(details.getByRole('button', { name: 'Favourite' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('the tags of a preset are shown, and not changed here', async ({ app: page }) => {
  await openLibrary(page);
  await rowOf(page, 'Crystal Clean').click();
  const tags = detailsOf(page).getByRole('group', { name: 'Tags' });
  await expect(tags.locator('.tag')).toHaveText(['Clean']);
  await expect(tags.getByRole('button', { name: /Remove/ })).toHaveCount(0);
  await expect(detailsOf(page).getByLabel('Add a tag')).toBeHidden();
  await expect(detailsOf(page).getByRole('button', { name: 'Favourite' })).toBeHidden();
});

test('a list of thousands scrolls to its end, and has few rows in the page', async ({
  app: page,
}) => {
  await openLibrary(page);
  await fillLibrary(page, 4000);
  const list = listOf(page);
  await count(page, '4021 of 4021');
  const inPage = () => list.getByRole('option').count();
  expect(await inPage()).toBeLessThan(60);

  // With the keyboard, which always has its row in the page.
  await libraryOf(page).getByLabel('Search the library').press('ArrowDown');
  await page.keyboard.press('End');
  const active = async () => {
    const id = await list.getAttribute('aria-activedescendant');
    return page.locator(`[id="${id ?? 'none'}"]`);
  };
  await expect(await active()).toHaveAttribute('aria-posinset', '4021');
  await expect(await active()).toHaveAttribute('aria-setsize', '4021');
  await expect(await active()).toBeInViewport({ ratio: 0.99 });
  await page.keyboard.press('PageUp');
  await expect(await active()).toHaveAttribute('aria-posinset', '4011');
  await expect(await active()).toBeInViewport({ ratio: 0.99 });
  await list.hover();
  await page.mouse.wheel(0, -200_000);
  await expect(rowOf(page, '1×12 combo')).toBeInViewport();
  await expect(await active()).toHaveAttribute('aria-posinset', '4011');
  expect(await inPage()).toBeLessThan(60);
  await page.keyboard.press('Shift+Home');
  await expect(detailsOf(page)).toContainText('4011 chosen');

  // Used and dragged from the middle of it.
  await list.evaluate((e) => {
    e.scrollTop = e.scrollHeight / 2 - 400;
  });
  const riff = rowOf(page, 'Heavy riff');
  await riff.dblclick();
  await expect(page.locator(says)).toHaveText('Sample loaded: Heavy riff');
  await riff.dragTo(page.locator('.rig-canvas'), { targetPosition: { x: 40, y: 40 } });
  await expect(node(page, 'Sample Player')).toHaveCount(2);

  // By folder, with what is in the ones inside it.
  await libraryOf(page).getByRole('button', { name: 'Filters' }).click();
  const folders = libraryOf(page).getByLabel('Folder');
  await expect(folders.locator('option')).toHaveText([/All folders/, /Studio/, /New/, /Old/]);
  await folders.selectOption('Studio');
  await count(page, '2000 of 4021');
  await folders.selectOption('Studio/Old');
  await count(page, '1000 of 4021');
  await listOf(page).getByRole('option').first().click();
  await expect(detailsOf(page)).toContainText('Studio/Old');
});

test('a sample is listened to as it is, with the sound off and the rig left alone', async ({
  app: page,
}) => {
  await openLibrary(page);
  await add(page, toneFile('Song.wav', 8), toneFile('Room.wav', 0.5));
  await count(page, '23 of 23');
  const rig = () => page.evaluate(() => localStorage.getItem('klirr.rig.v1'));
  const before = await rig();
  await rowOf(page, 'Song.wav').click();
  const player = detailsOf(page).getByRole('group', { name: 'Preview of Song.wav' });
  const position = player.getByRole('slider', { name: 'Position' });
  await expect(position).toHaveAttribute('aria-valuetext', '0.0 of 8.0');
  await expect(position.locator('path').first()).toHaveAttribute('d', /^M0/);

  await player.getByRole('button', { name: 'Play' }).click();
  await expect(player.getByRole('button', { name: 'Pause' })).toBeVisible();
  await expect.poll(() => position.getAttribute('aria-valuetext')).not.toMatch(/^0\.0/);
  expect(await heard(page)).toBeGreaterThan(-30);
  await expect(page.locator('#status-text')).toHaveText('OFFLINE');

  // To another place with the mouse and the keys; paused, it stays there.
  const b = await position.boundingBox();
  if (!b) throw new Error('not on the page');
  await page.mouse.move(b.x + 10, b.y + 10);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + 10, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => position.getAttribute('aria-valuetext')).toMatch(/^4\./);
  await position.press(' ');
  await expect(player.getByRole('button', { name: 'Play' })).toBeVisible();
  await position.press('Home');
  await position.press('PageUp');
  await expect(position).toHaveAttribute('aria-valuetext', '0.8 of 8.0');
  const states = () => page.evaluate(() => window.__probes?.contexts.map((c) => c.state) ?? []);
  await expect.poll(states).toEqual(['closed']);

  // It stops at its end, with another asset, and with the panel.
  await position.press('End');
  await position.press('ArrowLeft');
  await position.press('Enter');
  await expect(position).toHaveAttribute('aria-valuetext', '0.0 of 8.0');
  await expect(player.getByRole('button', { name: 'Play' })).toBeVisible();
  await rowOf(page, 'Song.wav').click();
  await page.keyboard.press('Space');
  await expect(player.getByRole('button', { name: 'Pause' })).toBeVisible();
  await rowOf(page, 'Room.wav').click();
  await expect.poll(async () => new Set(await states()).size).toBe(1);
  const picture = detailsOf(page).getByRole('img', { name: 'Waveform of Room.wav' });
  await expect(picture).toBeVisible();
  await expect(detailsOf(page).getByRole('button', { name: 'Play' })).toBeHidden();
  await rowOf(page, 'Blues riff').click();
  await detailsOf(page).getByRole('button', { name: 'Play' }).click();
  await expect(detailsOf(page).getByRole('button', { name: 'Pause' })).toBeVisible();
  await expect.poll(states).toContain('running');
  await libraryOf(page).getByRole('button', { name: 'Close panel' }).click();
  await expect.poll(async () => [...new Set(await states())]).toEqual(['closed']);

  await page.getByRole('button', { name: 'LIBRARY' }).click();
  await expect(detailsOf(page).getByRole('button', { name: 'Play' })).toBeVisible();
  expect(await rig()).toBe(before);
});

test('listening does not disturb the rig, and a file that is gone says so', async ({
  app: page,
}) => {
  test.slow();
  await openLibrary(page);
  await fillLibrary(page, 1);
  await engage(page);
  await rowOf(page, 'Clean arpeggio').click();
  await page.keyboard.press('Space');
  const pause = detailsOf(page).getByRole('button', { name: 'Pause' });
  await expect(pause).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.locator('#status-text')).toHaveText('ACTIVE');
  await expect(page.getByRole('button', { name: 'Sample player: Play' })).toBeVisible();
  await pause.click();
  const states = () => page.evaluate(() => window.__probes?.contexts.map((c) => c.state));
  await expect.poll(states).toEqual(['running', 'closed']);
  await rowOf(page, 'Take 0.wav').click();
  await expect(detailsOf(page)).toContainText('Could not load it: the file is gone');
});

test('the library fits a phone and a low panel', async ({ app: page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await openLibrary(page);
  await rowOf(page, 'Blues riff').click();
  const fits = async () => {
    const wide = await libraryOf(page).evaluate((e) =>
      [...e.querySelectorAll('.assets, .assets-details, .assets-menus, .audio-player')]
        .filter((x) => x.scrollWidth > x.clientWidth)
        .map((x) => x.className),
    );
    expect(wide).toEqual([]);
  };
  await libraryOf(page).getByRole('button', { name: 'Filters' }).click();
  await expect(libraryOf(page).getByLabel('Where it is')).toBeInViewport();
  await expect(detailsOf(page).getByRole('slider', { name: 'Position' })).toBeInViewport();
  await expect(detailsOf(page).getByLabel('Add a tag')).toBeInViewport();
  await fits();

  // Below the inspector, the details are one line until they are opened.
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('button', { name: 'LIBRARY' }).click();
  await libraryOf(page).getByRole('button', { name: 'Move panel to the right' }).click();
  await rowOf(page, '4×12 stack').click();
  await page.keyboard.press('ArrowDown');
  await expect(detailsOf(page).getByRole('button', { name: 'Play' })).toBeInViewport();
  await expect(detailsOf(page).getByLabel('Add a tag')).toBeHidden();
  await fits();
  await detailsOf(page).getByRole('button', { name: 'More about it' }).click();
  await expect(detailsOf(page).getByLabel('Add a tag')).toBeInViewport({ ratio: 0.9 });
  await expect(detailsOf(page).getByRole('slider', { name: 'Position' })).toBeInViewport();
  await detailsOf(page).getByRole('button', { name: 'Back to the list' }).click();
  await expect(listOf(page)).toBeVisible();
});

test('a favourite preset has its star in the library, too', async ({ app: page }) => {
  await openLibrary(page);
  const star = rowOf(page, 'Endless Room').locator('.icon--star');
  await expect(rowOf(page, 'Endless Room')).toBeVisible();
  await expect(star).toHaveCount(0);
  await page.locator('.rig-presets').click();
  const button = presetCard(page, 'Endless Room').getByRole('button', {
    name: 'Favourite',
    exact: true,
  });
  await button.click();
  await expect(star).toHaveCount(1);
  await button.click();
  await expect(star).toHaveCount(0);
});
