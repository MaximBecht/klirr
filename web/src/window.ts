// The desktop app's window. It opens hidden (see `tauri.conf.json`); once the UI is laid out,
// it takes its size, centres and shows. Around the amp it is exactly as large as the amp, and
// stays so. Around the rig canvas the user sizes it, and the canvas fills it.

import { LogicalSize } from '@tauri-apps/api/dpi';
import { currentMonitor, getCurrentWindow, type Window } from '@tauri-apps/api/window';

/** How large the user left the window, in logical pixels, without its frame. */
export interface WindowState {
  /** The size it has when it is not maximized. */
  width: number;
  height: number;
  maximized: boolean;
}

interface Area {
  width: number;
  height: number;
}

/** The smallest window the canvas still works in: as wide as the amp, whose header it has. */
const MIN: Area = { width: 1100, height: 600 };
const DEFAULT: Area = { width: 1280, height: 800 };

/** How long the size has to rest before it is kept. */
const KEEP_MS = 300;

/** The window's state as the settings file has it; the default for what is not usable. */
export function readWindowState(raw: unknown): WindowState {
  const o = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const size = (v: unknown, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : fallback;
  return {
    width: size(o.width, DEFAULT.width),
    height: size(o.height, DEFAULT.height),
    maximized: o.maximized === true,
  };
}

/**
 * The size to open with, and the smallest one to allow, where `room` is what the screen has
 * for it: the screen may be another one than last time, or smaller than the usual minimum.
 */
export function placeWindow(wanted: Area, room: Area | null): { size: Area; min: Area } {
  const min = {
    width: Math.min(MIN.width, room?.width ?? Infinity),
    height: Math.min(MIN.height, room?.height ?? Infinity),
  };
  const size = {
    width: Math.max(min.width, Math.min(wanted.width, room?.width ?? Infinity)),
    height: Math.max(min.height, Math.min(wanted.height, room?.height ?? Infinity)),
  };
  return { size, min };
}

/** Sizes the window to `content` and shows it; follows `content` if its size ever changes. */
export async function fitWindow(content: HTMLElement): Promise<void> {
  // The fonts change the amp's height; measure once they are in.
  await document.fonts.ready;
  const win = getCurrentWindow();
  let shown = false;
  const fit = async () => {
    const { width, height } = content.getBoundingClientRect();
    await win.setSize(new LogicalSize(Math.ceil(width), Math.ceil(height)));
    if (!shown) {
      shown = true;
      await win.center();
      await win.show();
    }
  };
  await fit();
  new ResizeObserver(() => {
    void fit();
  }).observe(content);
}

/**
 * Shows the window as `state` has it, for the user to size from then on, and hands every size
 * they leave it at to `keep`.
 */
export async function openWindow(
  state: WindowState,
  keep: (state: WindowState) => void,
): Promise<void> {
  const win = getCurrentWindow();
  await win.setResizable(true);
  await win.setMaximizable(true);
  const { size, min } = placeWindow(state, await roomFor(win));
  await win.setMinSize(new LogicalSize(min.width, min.height));
  await win.setSize(new LogicalSize(size.width, size.height));
  await win.center();
  if (state.maximized) await win.maximize();
  await win.show();

  let last: WindowState = { ...size, maximized: state.maximized };
  const look = async () => {
    // A minimized window has no size worth keeping.
    if (await win.isMinimized()) return;
    const maximized = await win.isMaximized();
    const now = (await win.innerSize()).toLogical(await win.scaleFactor());
    const next = maximized
      ? { ...last, maximized }
      : { width: Math.round(now.width), height: Math.round(now.height), maximized };
    if (
      next.width === last.width &&
      next.height === last.height &&
      next.maximized === last.maximized
    ) {
      return;
    }
    last = next;
    keep(next);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  await win.onResized(() => {
    clearTimeout(timer);
    timer = setTimeout(() => void look(), KEEP_MS);
  });
}

/** What the window's screen has for its contents, in logical pixels; null if unknown. */
async function roomFor(win: Window): Promise<Area | null> {
  const monitor = await currentMonitor();
  if (!monitor) return null;
  const { scaleFactor, workArea } = monitor;
  const inner = await win.innerSize();
  const outer = await win.outerSize();
  return {
    width: Math.floor((workArea.size.width - (outer.width - inner.width)) / scaleFactor),
    height: Math.floor((workArea.size.height - (outer.height - inner.height)) / scaleFactor),
  };
}
