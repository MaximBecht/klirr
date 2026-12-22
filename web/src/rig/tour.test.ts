import { describe, expect, it, vi } from 'vitest';
import { placeCard } from './tour';

vi.mock('./tour.css', () => ({}));

const card = { w: 340, h: 200 };
const view = { w: 1280, h: 800 };
const box = (left: number, top: number, w: number, h: number) => ({
  left,
  top,
  right: left + w,
  bottom: top + h,
});

describe('where the card of the tour goes', () => {
  it.each([
    ['in the middle without a target', null, { x: 470, y: 300 }],
    ['below the target', box(600, 100, 80, 40), { x: 470, y: 160 }],
    ['above it if there is no room below', box(600, 700, 80, 40), { x: 470, y: 480 }],
    ['to its right if it is high', box(100, 100, 300, 600), { x: 420, y: 300 }],
    ['to its left if there is no room on the right', box(900, 100, 300, 600), { x: 540, y: 300 }],
    ['into its corner if it fills the window', box(20, 100, 1240, 680), { x: 900, y: 560 }],
  ])('%s', (_, target, at) => {
    expect(placeCard(target, card, view)).toEqual(at);
  });

  it('stays inside a small window', () => {
    for (const target of [box(0, 0, 20, 20), box(355, 400, 20, 20), box(-300, 300, 2000, 20)]) {
      const { x, y } = placeCard(target, card, { w: 375, h: 600 });
      expect(x).toBeGreaterThanOrEqual(12);
      expect(x + card.w).toBeLessThanOrEqual(375);
      expect(y).toBeGreaterThanOrEqual(12);
      expect(y + card.h).toBeLessThanOrEqual(588);
    }
  });
});
