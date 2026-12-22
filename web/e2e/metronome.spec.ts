// The metronome beside the rig: clicks from the engine, which go on while its panel is closed.

import type { Page } from '@playwright/test';
import { dbfs, engage, expect, measure, openRig, test } from './app';

const metronome = (page: Page) => page.getByRole('region', { name: 'Metronome', exact: true });
const tools = (page: Page) => page.getByRole('group', { name: 'Rig tools' });
const toggle = (page: Page) => tools(page).getByRole('button', { name: 'METRONOME' });
const lamp = (page: Page) => toggle(page).locator('.metronome-lamp');
const press = (page: Page, name: string) =>
  metronome(page).getByRole('button', { name, exact: true }).click();
const tempo = (page: Page) =>
  metronome(page).getByRole('spinbutton', { name: 'Tempo in beats per minute' });

/** The lamps of the beats that light up within `ms`, in their order. */
const lit = (page: Page, ms: number) =>
  metronome(page)
    .locator('.metronome-lamps')
    .evaluate(async (e, duration) => {
      const seen: number[] = [];
      const until = performance.now() + duration;
      while (performance.now() < until) {
        const now = [...e.children].findIndex(
          (l) => Number((l as HTMLElement).style.getPropertyValue('--light')) > 0,
        );
        if (now >= 0 && seen.at(-1) !== now) seen.push(now);
        await new Promise((r) => setTimeout(r, 10));
      }
      return seen;
    }, ms);

test('the metronome is heard while the amp is muted, also with its panel closed', async ({
  app: page,
}) => {
  await openRig(page);
  await engage(page);
  await tools(page).getByRole('button', { name: 'TUNER' }).click();
  await expect(page.getByRole('button', { name: 'AMP MUTED' })).toBeVisible();
  await toggle(page).click();
  await expect(lamp(page)).toBeHidden();
  await page.waitForTimeout(300);
  expect(dbfs((await measure(page, 800)).output.maxPeak)).toBeLessThan(-60);

  await press(page, 'START');
  await expect(lamp(page)).toBeVisible();
  expect(dbfs((await measure(page, 1200)).output.maxPeak)).toBeGreaterThan(-20);
  const beats = await lit(page, 2600);
  expect(beats.length).toBeGreaterThanOrEqual(5);
  for (const [i, b] of beats.entries()) if (i) expect(b).toBe(((beats[i - 1] ?? 0) + 1) % 4);

  await toggle(page).click();
  await expect(metronome(page)).toHaveCount(0);
  await expect(lamp(page)).toBeVisible();
  expect(dbfs((await measure(page, 1200)).output.maxPeak)).toBeGreaterThan(-20);

  await toggle(page).click();
  await press(page, 'STOP');
  await expect(lamp(page)).toBeHidden();
  await page.waitForTimeout(400);
  expect(dbfs((await measure(page, 800)).output.maxPeak)).toBeLessThan(-60);
});

test('the metronome needs no guitar, and does not come back by itself', async ({ app: page }) => {
  await openRig(page);
  await page.getByRole('button', { name: 'VIEW', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Metronome', exact: true }).click();
  await press(page, 'START');
  await expect(metronome(page).getByRole('button', { name: 'STOP' })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.locator('#footer-status')).toHaveText(
    'The metronome runs. ENGAGE connects your guitar.',
  );
  expect(await page.evaluate(() => window.__probes?.input === undefined)).toBe(true);
  expect((await lit(page, 1500)).length).toBeGreaterThanOrEqual(2);
  // The guitar joins it.
  await page.locator('#start').click();
  await expect(page.locator('#footer-status')).toHaveText('Ready. Play!');
  await expect(lamp(page)).toBeVisible();
  // With the audio, it stops.
  await page.locator('#stop').click();
  await expect(metronome(page).getByRole('button', { name: 'START' })).toBeVisible();
  await engage(page);
  await expect(lamp(page)).toBeHidden();
  expect(await lit(page, 700)).toEqual([]);
});

test('the metronome keeps its settings, and its keys to itself', async ({ app: page }) => {
  await openRig(page);
  await toggle(page).click();
  await page.locator('.rig-node', { hasText: 'Delay' }).locator('.rig-title').click();
  await tempo(page).fill('92');
  await tempo(page).press('Enter');
  await tempo(page).press('Delete');
  await metronome(page).getByRole('button', { name: 'Faster' }).press('Delete');
  await expect(page.locator('.rig-node')).toHaveCount(8);
  await expect(tempo(page)).toHaveValue('92');
  await press(page, 'Faster');
  await metronome(page)
    .getByRole('button', { name: 'Slower' })
    .click({ modifiers: ['Shift'] });
  await expect(tempo(page)).toHaveValue('83');
  await tempo(page).fill('999');
  await tempo(page).press('Enter');
  await expect(tempo(page)).toHaveValue('300');
  await expect(metronome(page).getByRole('button', { name: 'Faster' })).toBeDisabled();
  await metronome(page).getByLabel('Beats in a bar').selectOption('7');
  await metronome(page).getByLabel('Clicks to a beat').selectOption('Triplets');
  await expect(metronome(page).locator('.metronome-lamps > i')).toHaveCount(7);

  // A click is one tap, not two.
  const tap = metronome(page).getByRole('button', { name: 'TAP' });
  for (let i = 0; i < 5; i++) {
    await tap.click();
    await page.waitForTimeout(400);
  }
  const tapped = Number(await tempo(page).inputValue());
  expect(tapped).toBeGreaterThan(70);
  expect(tapped).toBeLessThan(151);

  await page.reload();
  await expect(tempo(page)).toHaveValue(String(tapped));
  await expect(metronome(page).getByLabel('Beats in a bar')).toHaveValue('7');
  await expect(metronome(page).getByLabel('Clicks to a beat')).toHaveValue('3');
});

test('the metronome works in a window of its own', async ({ app: page }) => {
  await openRig(page);
  await engage(page);
  await toggle(page).click();
  const opened = page.context().waitForEvent('page');
  await press(page, 'Open panel in its own window');
  const view = await opened;
  await expect(view).toHaveTitle('Klirr: Metronome');
  await press(view, 'START');
  await expect(lamp(page)).toBeVisible();
  expect((await lit(view, 1500)).length).toBeGreaterThanOrEqual(2);
  await press(view, 'Faster');
  await expect(tempo(view)).toHaveValue('121');
  await view.close();
  await expect(tempo(page)).toHaveValue('121');
  await expect(metronome(page).getByRole('button', { name: 'STOP' })).toBeVisible();
});

test('the metronome fits, with the most beats in a bar', async ({ app: page }) => {
  await openRig(page);
  await toggle(page).click();
  await metronome(page).getByLabel('Beats in a bar').selectOption('12');
  const over = () =>
    page.locator('.metronome').evaluate((e) => {
      const lamps = e.querySelector('.metronome-lamps');
      return [e.scrollWidth - e.clientWidth, (lamps?.scrollWidth ?? 9) - (lamps?.clientWidth ?? 0)];
    });
  expect(await over()).toEqual([0, 0]);
  await page.setViewportSize({ width: 375, height: 812 });
  await toggle(page).click();
  await expect(metronome(page)).toBeInViewport({ ratio: 0.95 });
  expect(await over()).toEqual([0, 0]);
  await expect(metronome(page).getByRole('button', { name: 'START' })).toBeInViewport({ ratio: 1 });
});
