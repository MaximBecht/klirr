// The rig on a phone: fingers instead of a mouse and a keyboard.

import { devices, type CDPSession, type Locator, type Page } from '@playwright/test';
import { expect, node, openPreset, openRig, presetCard, test } from './app';

const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['Pixel 7'];
test.use({
  viewport: { ...viewport, width: 375, height: 812 },
  userAgent,
  deviceScaleFactor,
  isMobile,
  hasTouch,
});

interface Point {
  x: number;
  y: number;
}

const zoomOf = (page: Page) =>
  page.locator('.rig-world').evaluate((e) => new DOMMatrix(getComputedStyle(e).transform).a);

const middle = async (l: Locator): Promise<Point> => {
  const b = await l.boundingBox();
  if (!b) throw new Error('not on the page');
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

const touch = (cdp: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', ...at: Point[]) =>
  cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: at.map((p, id) => ({ ...p, id })),
  });

/** Moves fingers from where they come down to where they are lifted, in steps. */
async function swipe(cdp: CDPSession, from: Point[], to: Point[]): Promise<void> {
  await touch(cdp, 'touchStart', ...from);
  for (let i = 1; i <= 5; i++) {
    const at = from.map((p, k) => {
      const end = to[k] ?? p;
      return { x: p.x + ((end.x - p.x) * i) / 5, y: p.y + ((end.y - p.y) * i) / 5 };
    });
    await touch(cdp, 'touchMove', ...at);
  }
  await touch(cdp, 'touchEnd');
}

/** Zooms in with two fingers, one above and one below something, which stays where it is. */
async function zoomInOn(page: Page, cdp: CDPSession, on: Locator, factor = 3): Promise<void> {
  await page.evaluate(() => {
    document.querySelector('.rig-canvas')?.scrollIntoView({ block: 'center' });
  });
  const { x, y } = await middle(on);
  const fingers = (d: number) => [
    { x, y: y - d },
    { x, y: y + d },
  ];
  const before = await zoomOf(page);
  await swipe(cdp, fingers(20), fingers(20 * factor));
  await expect.poll(() => zoomOf(page)).toBeCloseTo(before * factor, 1);
}

/** Rests a finger on something until its menu opens. */
async function hold(page: Page, cdp: CDPSession, at: Point): Promise<void> {
  await touch(cdp, 'touchStart', at);
  await expect(page.getByRole('menu')).toBeVisible();
  await touch(cdp, 'touchEnd');
  await expect(page.getByRole('menu')).toBeVisible();
}

test('FIT frames a long rig on a phone, and two fingers zoom and move', async ({ app: page }) => {
  await openRig(page);
  await openPreset(page, presetCard(page, 'Showcase: Nordlicht'));
  await page.getByRole('button', { name: 'FIT' }).click();
  const canvas = await page.locator('.rig-canvas').boundingBox();
  if (!canvas) throw new Error('not on the page');
  const isFramed = () =>
    page.evaluate(() => {
      const c = document.querySelector('.rig-canvas')?.getBoundingClientRect();
      const items = [...document.querySelectorAll('.rig-node, .rig-lane-front')];
      return (
        c !== undefined &&
        items.every((e) => {
          const r = e.getBoundingClientRect();
          return r.left >= c.left && r.right <= c.right && r.top >= c.top && r.bottom <= c.bottom;
        })
      );
    });
  expect(await isFramed()).toBe(true);
  const far = await zoomOf(page);
  expect(far).toBeLessThan(0.2);

  // The point between the fingers stays between them.
  const cdp = await page.context().newCDPSession(page);
  const c = { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height / 2 };
  const world = (p: Point) =>
    page.locator('.rig-world').evaluate((e, at) => {
      const m = new DOMMatrix(getComputedStyle(e).transform);
      const r = e.parentElement?.getBoundingClientRect() ?? new DOMRect();
      return { x: (at.x - r.left - m.e) / m.a, y: (at.y - r.top - m.f) / m.a };
    }, p);
  const held = await world(c);
  const fingers = (dx: number, move = 0) => [
    { x: c.x - dx, y: c.y + move },
    { x: c.x + dx, y: c.y + move },
  ];
  await swipe(cdp, fingers(30), fingers(120, 60));
  await expect.poll(() => zoomOf(page)).toBeCloseTo(4 * far, 1);
  const now = await world({ x: c.x, y: c.y + 60 });
  expect(Math.abs(now.x - held.x)).toBeLessThan(20);
  expect(Math.abs(now.y - held.y)).toBeLessThan(20);

  // Out again as far as the rig needs, and no further.
  await swipe(cdp, fingers(150), fingers(5));
  await expect.poll(() => zoomOf(page)).toBeCloseTo(far, 3);
  await expect(page.getByRole('button', { name: 'UNDO' })).toBeEnabled(); // the preset
});

test('a finger that rests on a node opens its menu, and presses nothing', async ({ app: page }) => {
  await openRig(page);
  const cdp = await page.context().newCDPSession(page);
  const undo = page.getByRole('button', { name: 'UNDO' });
  const cab = node(page, 'Cabinet');
  await zoomInOn(page, cdp, cab, 2);
  await hold(page, cdp, await middle(cab.locator('.rig-title')));
  await expect(page.getByRole('menu', { name: 'Cabinet' })).toBeVisible();
  await expect(cab).toHaveClass(/is-selected/);
  await page.getByRole('menuitem', { name: 'Bypass' }).tap();
  await expect(cab).toHaveClass(/is-bypassed/);
  await undo.click();

  // On its light, that does not press it.
  await hold(page, cdp, await middle(cab.locator('.rig-led')));
  await page.keyboard.press('Escape');
  await expect(cab).not.toHaveClass(/is-bypassed/);
  // A finger that moves drags, and opens nothing.
  const at = await middle(cab.locator('.rig-title'));
  await swipe(cdp, [at], [{ x: at.x, y: at.y + 40 }]);
  await page.waitForTimeout(600);
  await expect(page.getByRole('menu')).toHaveCount(0);
  await undo.click();
  await expect(undo).toBeDisabled();
});

test('a lane can be made with taps alone', async ({ app: page }) => {
  await openRig(page);
  const cdp = await page.context().newCDPSession(page);
  await zoomInOn(page, cdp, node(page, 'Cabinet'), 1.6);
  const selected = page.locator('.rig-node.is-selected');
  const amp = await middle(node(page, 'Amp'));
  const cab = await middle(node(page, 'Cabinet').locator('.rig-title'));
  await hold(page, cdp, cab);
  await page.getByRole('menuitem', { name: 'Select more' }).tap();
  await expect(page.locator('.rig-gather')).toContainText('1 selected');
  // On a knob, or whatever is there.
  await page.touchscreen.tap(amp.x, amp.y);
  await expect(selected).toHaveCount(2);
  await expect(page.locator('.rig-gather')).toContainText('2 selected');
  await hold(page, cdp, amp);
  await expect(page.locator('.rig-gather')).toBeHidden();
  await page.getByRole('menuitem', { name: 'Group into a lane' }).tap();
  await expect(page.locator('.rig-lane-front')).toHaveCount(1);
  await expect(page.locator('.rig-lane-front .rig-lane-count')).toHaveText('2');
  await page.getByRole('button', { name: 'UNDO' }).click();
  await expect(page.getByRole('button', { name: 'UNDO' })).toBeDisabled();
});

test('two fingers on a knob zoom, and do not turn it', async ({ app: page }) => {
  await openRig(page);
  const cdp = await page.context().newCDPSession(page);
  const knob = node(page, 'Amp').getByRole('slider', { name: 'Mid' });
  await zoomInOn(page, cdp, knob);
  const at = await middle(knob);
  const other = { x: at.x + 60, y: at.y };
  const before = await zoomOf(page);
  await touch(cdp, 'touchStart', at);
  await touch(cdp, 'touchMove', { x: at.x, y: at.y + 3 });
  await touch(cdp, 'touchStart', at, other);
  await touch(cdp, 'touchMove', { x: at.x, y: at.y - 40 }, { x: other.x, y: other.y + 40 });
  await touch(cdp, 'touchEnd');
  await expect.poll(() => zoomOf(page)).toBeGreaterThan(before);
  await expect(page.locator('.knob.is-dragging')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'UNDO' })).toBeDisabled();
});
