// Which panels are beside the canvas, where, and how large: the numbers behind `dock.ts`, and
// how they are kept.

export const SIDES = ['left', 'right'] as const;
export type Side = (typeof SIDES)[number];

export const PANEL_IDS = ['library', 'inspector', 'tuner', 'metronome'] as const;
export type PanelId = (typeof PANEL_IDS)[number];

export interface PanelPlace {
  id: PanelId;
  side: Side;
  open: boolean;
  /** Its part of the height, compared with that of the others above and below it. */
  share: number;
  /**
   * Whether it is in a window of its own now, and not in its place here. Not for the next visit:
   * browsers open windows only when the user clicks.
   */
  out?: boolean;
  /** The window it was in last. */
  window?: WindowPlace;
}

/** Where a window is on the screen, and how large its contents are, in pixels. */
export interface WindowPlace {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DockLayout {
  /** Every panel once; those on one side from the top down. */
  panels: readonly PanelPlace[];
  /** Of the panels on each side, in pixels. */
  width: Readonly<Record<Side, number>>;
}

/** How wide the panels of a side can be, in pixels, and what the canvas keeps in any case. */
export const PANEL_WIDTH = { min: 240, max: 520 } as const;
export const MIN_CANVAS = 340;
/** The smallest window a panel opens in. */
const MIN_WINDOW = { width: 240, height: 320 };
/** The smallest part of the height that one of two panels can have. */
export const MIN_SHARE = 0.2;
/** How near to the edge of the window a panel is let go to go there, as part of the width. */
const NEAR_EDGE = 0.3;

export const DEFAULT_LAYOUT: DockLayout = {
  panels: [
    { id: 'library', side: 'left', open: false, share: 1 },
    { id: 'inspector', side: 'right', open: true, share: 1 },
    { id: 'tuner', side: 'right', open: false, share: 1 },
    { id: 'metronome', side: 'right', open: false, share: 1 },
  ],
  width: { left: 320, right: 290 },
};

export const otherSide = (side: Side): Side => (side === 'left' ? 'right' : 'left');

/** The place of a panel; every layout has one for each. */
export function placeOf(layout: DockLayout, id: PanelId): PanelPlace {
  const place = [...layout.panels, ...DEFAULT_LAYOUT.panels].find((p) => p.id === id);
  if (!place) throw new Error(`no panel ${id}`);
  return place;
}

const isDocked = (p: PanelPlace, side: Side) => p.open && !p.out && p.side === side;

/** The open panels of a side, from the top down. */
export function openOn(layout: DockLayout, side: Side): PanelId[] {
  return layout.panels.filter((p) => isDocked(p, side)).map((p) => p.id);
}

/** The panels in windows of their own. */
export function outside(layout: DockLayout): PanelId[] {
  return layout.panels.filter((p) => p.out).map((p) => p.id);
}

function change(layout: DockLayout, id: PanelId, to: Partial<PanelPlace>): DockLayout {
  return { ...layout, panels: layout.panels.map((p) => (p.id === id ? { ...p, ...to } : p)) };
}

export function setOpen(layout: DockLayout, id: PanelId, open: boolean): DockLayout {
  return change(layout, id, { open });
}

/** Takes a panel out into a window, or puts it back in its place, where it is open. */
export function setOut(layout: DockLayout, id: PanelId, out: boolean): DockLayout {
  return change(layout, id, { out, open: true });
}

/** Notes where a panel's window is. */
export function setWindow(layout: DockLayout, id: PanelId, place: WindowPlace): DockLayout {
  return change(layout, id, { window: place });
}

/** A window for a panel that is `at` some place now: the one it had last, or one like the panel. */
export function windowFor(layout: DockLayout, id: PanelId, at: WindowPlace): WindowPlace {
  const { x, y, width, height } = placeOf(layout, id).window ?? at;
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(Math.max(MIN_WINDOW.width, width)),
    height: Math.round(Math.max(MIN_WINDOW.height, height)),
  };
}

/** Moves a panel to a side: above the open one that is number `at` there, or to the bottom. */
export function movePanel(layout: DockLayout, id: PanelId, side: Side, at = Infinity): DockLayout {
  const place = placeOf(layout, id);
  const panels = layout.panels.filter((p) => p.id !== id);
  const below = panels.filter((p) => isDocked(p, side))[at];
  panels.splice(below ? panels.indexOf(below) : panels.length, 0, { ...place, side });
  return { ...layout, panels };
}

/** A width that a side can have in a window that has `room` for it. */
export function fitWidth(width: number, room = Infinity): number {
  const max = Math.max(PANEL_WIDTH.min, Math.min(PANEL_WIDTH.max, room));
  return Math.round(Math.min(max, Math.max(PANEL_WIDTH.min, width)));
}

export function setWidth(layout: DockLayout, side: Side, width: number): DockLayout {
  return { ...layout, width: { ...layout.width, [side]: width } };
}

/** The part that the upper one of two panels has of the height of both. */
export function splitOf(layout: DockLayout, upper: PanelId, lower: PanelId): number {
  const [a, b] = [placeOf(layout, upper).share, placeOf(layout, lower).share];
  return a / (a + b);
}

/** Gives the upper one of two panels a part of the height of both. */
export function setSplit(
  layout: DockLayout,
  upper: PanelId,
  lower: PanelId,
  part: number,
): DockLayout {
  const both = placeOf(layout, upper).share + placeOf(layout, lower).share;
  const share = both * Math.min(1 - MIN_SHARE, Math.max(MIN_SHARE, part));
  return change(change(layout, upper, { share }), lower, { share: both - share });
}

/** Where a panel would go that is let go somewhere. */
export interface Drop {
  side: Side;
  /** How many of the panels there are above it, and how many there are besides it. */
  at: number;
  others: number;
}

/**
 * Where a panel goes that is let go at `x` and `y`, both from 0 to 1 across the canvas and the
 * panels beside it; null if that is near neither side. `edges` is where the open panels of a side end.
 */
export function dropAt(
  layout: DockLayout,
  id: PanelId,
  { x, y }: { x: number; y: number },
  edges: Readonly<Record<Side, number>>,
): Drop | null {
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  const side =
    x < Math.max(edges.left, NEAR_EDGE)
      ? 'left'
      : x > Math.min(edges.right, 1 - NEAR_EDGE)
        ? 'right'
        : null;
  if (side === null) return null;
  const others = openOn(layout, side).filter((p) => p !== id).length;
  return { side, at: Math.min(others, Math.floor(y * (others + 1))), others };
}

// ── What is kept ───────────────────────────────────────────

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The layout as it was kept; what is missing or not usable is as in `fallback`. */
export function readLayout(raw: unknown, fallback: DockLayout = DEFAULT_LAYOUT): DockLayout {
  if (!isObject(raw)) return fallback;
  const panels: PanelPlace[] = [];
  for (const p of Array.isArray(raw.panels) ? (raw.panels as unknown[]) : []) {
    const id = isObject(p) && PANEL_IDS.find((known) => known === p.id);
    if (!isObject(p) || !id || panels.some((q) => q.id === id)) continue;
    const usual = placeOf(fallback, id);
    const window = readWindow(p.window);
    panels.push({
      id,
      side: SIDES.find((s) => s === p.side) ?? usual.side,
      open: typeof p.open === 'boolean' ? p.open : usual.open,
      share: isNumber(p.share) && p.share > 0 ? Math.min(10, Math.max(0.1, p.share)) : usual.share,
      ...(window && { window }),
    });
  }
  panels.push(...fallback.panels.filter((p) => !panels.some((q) => q.id === p.id)));
  const kept = isObject(raw.width) ? raw.width : {};
  const width = (side: Side) => {
    const w = kept[side];
    return isNumber(w) ? fitWidth(w) : fallback.width[side];
  };
  return { panels, width: { left: width('left'), right: width('right') } };
}

/** The window a panel was in, if all of it is there. */
function readWindow(raw: unknown): WindowPlace | null {
  if (!isObject(raw)) return null;
  const { x, y, width, height } = raw;
  const isThere = isNumber(x) && isNumber(y) && isNumber(width) && isNumber(height);
  return isThere && width > 0 && height > 0 ? { x, y, width, height } : null;
}
