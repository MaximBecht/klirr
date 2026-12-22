import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LAYOUT,
  dropAt,
  fitWidth,
  movePanel,
  openOn,
  PANEL_WIDTH,
  placeOf,
  readLayout,
  setOpen,
  setSplit,
  setWidth,
  splitOf,
  type DockLayout,
} from './dock-layout';

const both = setOpen(DEFAULT_LAYOUT, 'library', true);
const stacked = movePanel(both, 'library', 'right');

describe('the panels beside the canvas', () => {
  it('has the library on the left, closed, and the inspector on the right', () => {
    expect(openOn(DEFAULT_LAYOUT, 'left')).toEqual([]);
    expect(openOn(DEFAULT_LAYOUT, 'right')).toEqual(['inspector']);
    expect(openOn(both, 'left')).toEqual(['library']);
  });

  it('moves a panel to the other side, below what is there or above it', () => {
    expect(openOn(stacked, 'left')).toEqual([]);
    expect(openOn(stacked, 'right')).toEqual(['inspector', 'library']);
    expect(openOn(movePanel(both, 'library', 'right', 0), 'right')).toEqual([
      'library',
      'inspector',
    ]);
  });

  it('changes the order on one side', () => {
    const swapped = movePanel(stacked, 'library', 'right', 0);
    expect(openOn(swapped, 'right')).toEqual(['library', 'inspector']);
    expect(openOn(movePanel(swapped, 'library', 'right', 1), 'right')).toEqual([
      'inspector',
      'library',
    ]);
  });

  it('opens a panel again where it was closed', () => {
    const top = movePanel(both, 'library', 'right', 0);
    const again = setOpen(setOpen(top, 'library', false), 'library', true);
    expect(openOn(again, 'right')).toEqual(['library', 'inspector']);
  });

  it('keeps a width within what the window has room for', () => {
    expect(fitWidth(300)).toBe(300);
    expect(fitWidth(10)).toBe(PANEL_WIDTH.min);
    expect(fitWidth(5000)).toBe(PANEL_WIDTH.max);
    expect(fitWidth(500, 400)).toBe(400);
    expect(fitWidth(500, 100)).toBe(PANEL_WIDTH.min);
  });

  it('shares the height of a side between two panels', () => {
    expect(splitOf(stacked, 'inspector', 'library')).toBe(0.5);
    const split = (part: number) =>
      splitOf(setSplit(stacked, 'inspector', 'library', part), 'inspector', 'library');
    expect(split(0.7)).toBeCloseTo(0.7);
    expect(split(0)).toBeCloseTo(0.2);
    expect(split(1)).toBeCloseTo(0.8);
  });
});

describe('where a dragged panel goes', () => {
  const edges = { left: 0.25, right: 0.75 };

  it('goes to the side it is let go near, and nowhere in the middle', () => {
    expect(dropAt(both, 'library', { x: 0.1, y: 0.9 }, edges)).toEqual({
      side: 'left',
      at: 0,
      others: 0,
    });
    expect(dropAt(both, 'library', { x: 0.5, y: 0.5 }, edges)).toBeNull();
    expect(dropAt(both, 'library', { x: 0.1, y: 1.2 }, edges)).toBeNull();
  });

  it('goes above or below the panel that is there', () => {
    const at = (y: number) => dropAt(both, 'library', { x: 0.9, y }, edges)?.at;
    expect(at(0.2)).toBe(0);
    expect(at(0.8)).toBe(1);
    expect(at(1)).toBe(1);
  });

  it('can be let go anywhere on wide panels', () => {
    const wide = { left: 0.4, right: 0.6 };
    expect(dropAt(both, 'library', { x: 0.38, y: 0.2 }, wide)?.side).toBe('left');
    expect(dropAt(both, 'library', { x: 0.62, y: 0.2 }, wide)?.side).toBe('right');
  });
});

describe('reading a layout that was kept', () => {
  it('gives back what was kept', () => {
    const layout: DockLayout = setWidth(
      setSplit(stacked, 'inspector', 'library', 0.7),
      'right',
      400,
    );
    expect(readLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
  });

  it('takes the usual layout for what is not usable', () => {
    for (const raw of [undefined, null, 'left', 7, [], {}, { panels: 'all', width: null }]) {
      expect(readLayout(raw)).toEqual(DEFAULT_LAYOUT);
    }
    const layout = readLayout({
      panels: [
        null,
        { id: 'mixer', side: 'left', open: true },
        { id: 'inspector', side: 'top', open: 'yes', share: -3 },
        { id: 'inspector', side: 'left', open: false },
      ],
      width: { left: Infinity, right: 1e9 },
    });
    expect(layout.panels.map((p) => p.id)).toEqual(['inspector', 'library']);
    expect(placeOf(layout, 'inspector')).toEqual(placeOf(DEFAULT_LAYOUT, 'inspector'));
    expect(layout.width).toEqual({ left: DEFAULT_LAYOUT.width.left, right: PANEL_WIDTH.max });
  });
});
