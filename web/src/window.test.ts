import { describe, expect, it } from 'vitest';
import { placeWindow, readWindowState } from './window';

describe('the window around the rig canvas', () => {
  it('opens as it was left, and at the default size if that is not known', () => {
    const left = { width: 1500, height: 900, maximized: true };
    expect(readWindowState(left)).toEqual(left);
    const usual = { width: 1280, height: 800, maximized: false };
    expect(readWindowState(undefined)).toEqual(usual);
    expect(readWindowState({ width: -5, height: 'tall', maximized: 1 })).toEqual(usual);
  });

  it('fits the screen it opens on', () => {
    const wanted = { width: 2400, height: 1300 };
    expect(placeWindow(wanted, null).size).toEqual(wanted);
    expect(placeWindow(wanted, { width: 1920, height: 1010 }).size).toEqual({
      width: 1920,
      height: 1010,
    });
  });

  it('is never smaller than the canvas needs, unless the screen is', () => {
    const tiny = { width: 200, height: 100 };
    const { size, min } = placeWindow(tiny, { width: 1920, height: 1010 });
    expect(size).toEqual(min);
    expect(min.height).toBeGreaterThan(400);
    const small = { width: 800, height: 500 };
    expect(placeWindow(tiny, small)).toEqual({ size: small, min: small });
  });
});
