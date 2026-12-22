// The panels in windows of their own. The preview server sends the headers of the site, so its CSP
// holds in these windows, too.

import type { Locator, Page } from '@playwright/test';
import { cabinetMenu, dropFile, expect, node, openRig, test, toneFile } from './app';

const panel = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const toggle = (page: Page, name: string) =>
  page.getByRole('group', { name: 'Rig tools' }).getByRole('button', { name });
const status = '#footer-status';

/** Opens the rig; what goes wrong in the other windows is in the list. */
async function openWatched(page: Page): Promise<string[]> {
  const problems: string[] = [];
  page.context().on('page', (other) => {
    other.on('console', (m) => {
      if (m.type() === 'error') problems.push(m.text());
    });
    other.on('pageerror', (e) => {
      problems.push(e.message);
    });
  });
  await openRig(page);
  return problems;
}

/** Takes a panel out into its window. */
async function takeOut(page: Page, name: string): Promise<Page> {
  const opened = page.context().waitForEvent('page');
  await panel(page, name).getByRole('button', { name: 'Open panel in its own window' }).click();
  const view = await opened;
  await expect(panel(view, name)).toBeVisible();
  await expect(view.locator('body')).toHaveCSS('opacity', '1');
  return view;
}

async function dragBar(view: Page, bar: Locator, to: number): Promise<void> {
  const b = await bar.boundingBox();
  if (!b) throw new Error('not on the page');
  await view.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await view.mouse.down();
  await view.mouse.move(b.x + to * b.width, b.y + b.height / 2, { steps: 4 });
  await view.mouse.up();
}

test('the inspector works in a window of its own, and comes back', async ({ app: page }) => {
  const problems = await openWatched(page);
  await node(page, 'Amp').locator('.rig-title').click();
  const view = await takeOut(page, 'Inspector');
  await expect(view).toHaveTitle('Klirr: Inspector');
  await expect(panel(page, 'Inspector')).toHaveCount(0);
  await expect(page.locator('.rig-dock--right')).toBeHidden();
  await expect(toggle(page, 'INSPECTOR')).toHaveAttribute('aria-pressed', 'true');
  // It looks as it does beside the canvas.
  const inspector = panel(view, 'Inspector');
  await expect(inspector.locator('.inspector-name')).toHaveCSS('font-family', /Bebas Neue/);
  expect(await view.evaluate(() => document.fonts.check('16px "Bebas Neue"'))).toBe(true);
  await expect(view.locator('body')).toHaveCSS('background-color', 'rgb(19, 19, 22)');

  // It fills its window, in the app as well, where the main window has other rules.
  for (const platform of ['desktop', 'web']) {
    const heights = await view.evaluate((name) => {
      document.documentElement.dataset.platform = name;
      return [document.querySelector('.rig-panel')?.clientHeight, innerHeight];
    }, platform);
    expect(heights[0]).toBe(heights[1]);
  }

  // Every turn of a bar is one step to undo, with the keys of this window, too.
  const bass = inspector.getByRole('spinbutton', { name: 'Bass (dB)' });
  const bar = inspector.locator('.inspector-param', { hasText: 'Bass' }).locator('.inspector-bar');
  await dragBar(view, bar, 0.8);
  const first = await bass.inputValue();
  expect(Number(first)).toBeGreaterThan(0);
  await dragBar(view, bar, 0.2);
  expect(Number(await bass.inputValue())).toBeLessThan(0);
  await view.keyboard.press('Control+z');
  await expect(bass).toHaveValue(first);
  await view.keyboard.press('Control+z');
  await expect(bass).toHaveValue('0');
  await view.keyboard.press('Control+y');
  await expect(bass).toHaveValue(first);
  // A field is not overwritten while someone types in it.
  await bass.fill('3');
  await node(page, 'Amp').getByRole('slider', { name: 'Mid' }).press('ArrowUp');
  await expect(bass).toHaveValue('3');
  await bass.press('Tab');
  await expect(node(page, 'Amp').getByRole('slider', { name: 'Bass' })).toHaveAttribute(
    'aria-valuenow',
    '3',
  );

  // It follows the selection in the main window; its keys do what they do there.
  await node(page, 'Delay').locator('.rig-title').click();
  await expect(inspector).toContainText('Delay');
  await node(page, 'Reverb')
    .locator('.rig-title')
    .click({ modifiers: ['Shift'] });
  await expect(inspector).toContainText('2 nodes');
  expect(
    await view.evaluate(() => {
      const e = new KeyboardEvent('keydown', {
        key: 'g',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      document.body.dispatchEvent(e);
      return e.defaultPrevented; // the browser would open its search
    }),
  ).toBe(true);
  await expect(page.locator('.rig-lane-front')).toHaveCount(1);
  await expect(inspector.getByRole('button', { name: 'SAVE LANE' })).toBeVisible();
  const name = inspector.getByLabel('Name');
  await name.fill('Space');
  await name.press('Backspace');
  await name.press('Enter');
  await expect(page.getByRole('group', { name: 'Lane Spac', exact: true })).toBeVisible();
  await inspector.getByRole('heading', { name: 'Inspector' }).click();
  await view.keyboard.press('Delete');
  await expect(page.locator('.rig-lane-front')).toHaveCount(0);

  // The button in the toolbar does not close it; the way back is in the window.
  await toggle(page, 'INSPECTOR').click();
  expect(view.isClosed()).toBe(false);
  const closed = view.waitForEvent('close');
  await inspector.getByRole('button', { name: 'Put panel back into the main window' }).click();
  await closed;
  await expect(panel(page, 'Inspector')).toBeVisible();
  await expect(toggle(page, 'INSPECTOR')).toHaveAttribute('aria-pressed', 'true');
  await expect(
    panel(page, 'Inspector').getByRole('button', { name: 'Open panel in its own window' }),
  ).toBeFocused();
  expect(problems).toEqual([]);
});

test('the library works in a window of its own', async ({ app: page }) => {
  const problems = await openWatched(page);
  await toggle(page, 'LIBRARY').click();
  const view = await takeOut(page, 'Library');
  const library = panel(view, 'Library');
  const list = library.getByRole('listbox');
  const row = (name: string) => list.getByRole('option').filter({ hasText: name });

  // Searched and used with the keyboard; what is said about it is said here, too.
  await library.getByLabel('Search the library').fill('4×12');
  await expect(list.getByRole('option')).toHaveCount(1);
  await view.keyboard.press('ArrowDown');
  await view.keyboard.press('Enter');
  await expect(cabinetMenu(page).locator('option:checked')).toHaveText('4×12 stack');
  await expect(view.getByRole('status').filter({ hasText: 'Cabinet: 4×12 stack' })).toBeVisible();
  await library.getByLabel('Search the library').fill('');
  await row('Blues riff').dblclick();
  await expect(page.locator(status)).toHaveText('Sample loaded: Blues riff');
  // Keys do nothing to the rig from anywhere in this window, but undo does.
  await node(page, 'Delay').locator('.rig-title').click();
  await library.getByRole('heading', { name: 'Library' }).click();
  await view.keyboard.press('Delete');
  await expect(node(page, 'Delay')).toBeVisible();
  await view.keyboard.press('Control+z');
  await expect(
    node(page, 'Sample Player').locator('option:checked').filter({ hasText: 'Blues riff' }),
  ).toHaveCount(0);

  // Files are asked for in the window where the user clicked, and can be dropped there.
  const asked = view.waitForEvent('filechooser');
  await library.getByRole('button', { name: 'ADD FILES…' }).click();
  await (await asked).setFiles(toneFile('Take.wav', 4));
  await expect(page.locator(status)).toHaveText('Added to the library: Take.wav');
  await expect(row('Take.wav')).toBeVisible();
  await dropFile(view, toneFile('Cab.wav', 0.1));
  await expect(page.locator(status)).toHaveText('Added to the library: Cab.wav');
  await expect(row('Cab.wav')).toBeVisible();
  await expect(page.locator('.rig-node')).toHaveCount(8);
  expect(await view.evaluate(() => location.href)).toBe('about:blank');

  // Closed by the user, it is in its place again, open, and scrolled as it was.
  await list.evaluate((e) => {
    e.scrollTop = 90;
  });
  await view.close();
  await expect(panel(page, 'Library')).toBeVisible();
  await expect(panel(page, 'Library').getByRole('listbox').getByRole('option')).toHaveCount(23);
  expect(
    await panel(page, 'Library')
      .getByRole('listbox')
      .evaluate((e) => e.scrollTop),
  ).toBe(90);
  expect(problems).toEqual([]);
});

test('an entry of the library is dragged from its window onto the canvas', async ({
  app: page,
}) => {
  await openRig(page);
  await toggle(page, 'LIBRARY').click();
  const view = await takeOut(page, 'Library');
  // The browser hands over what is dragged, as the mouse cannot go from window to window here.
  const from = await page.context().newCDPSession(view);
  const to = await page.context().newCDPSession(page);
  await from.send('Input.setInterceptDrags', { enabled: true });
  const dragged: unknown[] = [];
  from.on('Input.dragIntercepted', ({ data }) => dragged.push(data));
  const row = view.getByRole('option', { name: /^Heavy riff/ });
  await row.scrollIntoViewIfNeeded();
  const b = await row.boundingBox();
  const canvas = await page.locator('.rig-canvas').boundingBox();
  if (!b || !canvas) throw new Error('not on the page');
  const mouse = (type: 'mousePressed' | 'mouseMoved', x: number, y: number) =>
    from.send('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
  await mouse('mousePressed', b.x + 60, b.y + 10);
  let x = b.x + 60;
  await expect
    .poll(async () => {
      await mouse('mouseMoved', (x += 8), b.y + 12);
      return dragged.length;
    })
    .toBe(1);
  const data = dragged[0] as never;
  const at = { x: canvas.x + 40, y: canvas.y + canvas.height - 40 };
  for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
    await to.send('Input.dispatchDragEvent', { type, ...at, data });
  }
  await expect(page.locator(status)).toHaveText('Sample loaded: Heavy riff');
  await expect(node(page, 'Sample Player')).toHaveCount(2);
});

test('windows go with the main one, and open again as they were', async ({ app: page }) => {
  await openRig(page);
  await toggle(page, 'LIBRARY').click();
  const library = await takeOut(page, 'Library');
  const inspector = await takeOut(page, 'Inspector');
  // A narrow main window has the canvas to itself, and no panel is lost.
  await page.setViewportSize({ width: 700, height: 700 });
  await expect(page.locator('.rig-panel')).toHaveCount(0);
  await inspector.close();
  await expect(panel(page, 'Inspector')).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(panel(page, 'Inspector')).toBeVisible();

  await library.setViewportSize({ width: 410, height: 480 });
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('klirr.rig-layout')))
    .toContain('"width":410,"height":480');
  const closed = library.waitForEvent('close');
  await page.reload();
  await closed;
  await expect(panel(page, 'Library')).toBeVisible();
  await expect(panel(page, 'Inspector')).toBeVisible();
  const again = await takeOut(page, 'Library');
  expect(await again.evaluate(() => [innerWidth, innerHeight])).toEqual([410, 480]);
});

test('a panel stays where it is if the browser opens no window', async ({ app: page }) => {
  await openRig(page);
  await page.evaluate(() => {
    window.open = () => null;
  });
  const out = panel(page, 'Inspector').getByRole('button', {
    name: 'Open panel in its own window',
  });
  await out.click();
  await expect(page.locator(status)).toHaveText(/did not open a window/);
  await expect(page.locator(status)).toHaveClass(/is-error/);
  await expect(panel(page, 'Inspector')).toBeVisible();
  // On a phone there are no windows.
  await page.setViewportSize({ width: 375, height: 812 });
  await toggle(page, 'INSPECTOR').click();
  await expect(panel(page, 'Inspector')).toBeVisible();
  await expect(out).toBeHidden();
});
