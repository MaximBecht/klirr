// The tuner beside the rig: a panel like the others, which can keep the amp silent.

import type { Page } from '@playwright/test';
import { dbfs, engage, expect, LOOP_MS, measure, openRig, test } from './app';

const tuner = (page: Page) => page.getByRole('region', { name: 'Tuner', exact: true });
const toggle = (page: Page) =>
  page.getByRole('group', { name: 'Rig tools' }).getByRole('button', { name: 'TUNER' });
const muted = (page: Page) => page.getByRole('button', { name: 'AMP MUTED' });

test('the tuner is a panel that keeps the amp silent, and says so', async ({ app: page }) => {
  await openRig(page);
  await engage(page);
  await expect(page.locator('#tuner-panel, #menu-tuner')).toHaveCount(0);
  await expect(muted(page)).toBeHidden();
  const header = page.locator('.amp-header');
  const height = (await header.boundingBox())?.height;
  await toggle(page).click();
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#tuner-note-name')).toHaveText('A', { timeout: LOOP_MS });
  await expect(muted(page)).toBeVisible();
  expect((await header.boundingBox())?.height).toBe(height);
  expect(dbfs((await measure(page, LOOP_MS)).output.maxPeak)).toBeLessThan(-60);

  // The rig is there meanwhile, and the tuner's keys are not the rig's.
  await page.locator('.rig-node', { hasText: 'Delay' }).locator('.rig-title').click();
  await expect(tuner(page)).toBeVisible();
  await tuner(page).getByRole('button', { name: 'Raise the reference' }).press('Delete');
  await expect(page.locator('.rig-node')).toHaveCount(8);

  // Heard again from the header, with the tuner still there; that is for this time only.
  await muted(page).click();
  await expect(muted(page)).toBeHidden();
  const mute = tuner(page).getByRole('button', { name: 'Mute amp' });
  await expect(mute).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#tuner-note-name')).toHaveText('A', { timeout: LOOP_MS });
  expect(dbfs((await measure(page, LOOP_MS)).output.maxRms)).toBeGreaterThan(-40);
  await toggle(page).click();
  await expect(tuner(page)).toHaveCount(0);
  await toggle(page).click();
  await expect(muted(page)).toBeVisible();

  // Closed, it lets the amp play.
  await toggle(page).click();
  await expect(muted(page)).toBeHidden();
  // Switched off in the panel, it stays off.
  await toggle(page).click();
  await mute.click();
  await expect(muted(page)).toBeHidden();
  await toggle(page).click();
  await toggle(page).click();
  await expect(tuner(page)).toBeVisible();
  await expect(muted(page)).toBeHidden();
});

test('a tuner that is still open on the next visit does not mute the amp', async ({
  app: page,
}) => {
  await openRig(page);
  await toggle(page).click();
  await expect(muted(page)).toBeVisible();
  await page.reload();
  await expect(tuner(page)).toBeVisible();
  await expect(muted(page)).toBeHidden();
  await engage(page);
  await expect(page.locator('#tuner-note-name')).toHaveText('A', { timeout: LOOP_MS });
  expect(dbfs((await measure(page, LOOP_MS)).output.maxRms)).toBeGreaterThan(-40);
  // Nor does one that only comes back into view with a wider window.
  await tuner(page).getByRole('button', { name: 'Mute amp' }).click();
  await expect(muted(page)).toBeVisible();
  await page.setViewportSize({ width: 700, height: 700 });
  await expect(tuner(page)).toHaveCount(0);
  await expect(muted(page)).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(tuner(page)).toBeVisible();
  await expect(muted(page)).toBeHidden();
});

test('the tuner goes on in a window of its own, whatever the main one does', async ({
  app: page,
}) => {
  await openRig(page);
  await engage(page);
  await toggle(page).click();
  const opened = page.context().waitForEvent('page');
  await tuner(page).getByRole('button', { name: 'Open panel in its own window' }).click();
  const view = await opened;
  await expect(view).toHaveTitle('Klirr: Tuner');
  await expect(muted(page)).toBeVisible();
  // A minimized window draws nothing any more.
  await page.evaluate(() => {
    window.requestAnimationFrame = () => 0;
  });
  const cents = tuner(view).locator('#tuner-cents');
  await expect(tuner(view).locator('#tuner-note-name')).toHaveText('A', { timeout: LOOP_MS });
  for (let i = 0; i < 4; i++)
    await tuner(view).getByRole('button', { name: 'Raise the reference' }).click();
  await expect(cents).toHaveText(/^−1[56]\.\d ¢$/, { timeout: LOOP_MS });
  // Audio off and on again is seen there, too.
  await page.locator('#stop').click();
  await expect(tuner(view).getByText('Audio is off')).toBeVisible();
  await tuner(view).getByRole('button', { name: 'ENGAGE' }).click();
  await expect(tuner(view).getByText('Audio is off')).toBeHidden({ timeout: 15_000 });

  await view.close();
  await expect(tuner(page)).toBeVisible();
  await expect(muted(page)).toBeVisible();
});

test('on a phone, the tuner leaves the header and the toolbar as they are', async ({
  app: page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await openRig(page);
  const canvas = page.locator('.rig-canvas');
  const top = (await canvas.boundingBox())?.y;
  await toggle(page).click();
  await expect(tuner(page)).toBeInViewport({ ratio: 0.95 });
  await expect(muted(page)).toBeInViewport({ ratio: 1 });
  expect((await canvas.boundingBox())?.y).toBe(top);
  const over = await page.locator('#tuner').evaluate((e) => e.scrollWidth - e.clientWidth);
  expect(over).toBe(0);
});
