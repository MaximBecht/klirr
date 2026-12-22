// The panels beside the canvas: a dock on each side of it, with a title bar on every panel to
// drag it by, and sashes between them to size them. `dock-layout.ts` has the numbers.
//
// A panel is one element with everything that belongs to it, and only `attach` and `detach` put
// it somewhere or take it away. It can also be in a window of its own (`popout.ts`). So what is in
// a panel must not count on being in this window's document: it asks its own element for that
// (`ownerDocument`), and `ui/dom.ts` for what an event is about.

import './dock.css';

import { isElement } from '../ui/dom';
import { icon } from '../ui/icons';
import { el } from '../ui/knob';
import {
  DEFAULT_LAYOUT,
  dropAt,
  fitWidth,
  MIN_CANVAS,
  MIN_SHARE,
  movePanel,
  openOn,
  otherSide,
  outside,
  PANEL_IDS,
  PANEL_WIDTH,
  placeOf,
  setOpen,
  setOut,
  setSplit,
  setWidth,
  setWindow,
  SIDES,
  splitOf,
  type DockLayout,
  type Drop,
  type PanelId,
  type Side,
  type WindowPlace,
  windowFor,
} from './dock-layout';
import { PanelWindow } from './popout';

export interface PanelOptions {
  title: string;
  content: HTMLElement;
  /** Called when it comes into view: it need not be up to date until then. */
  onShow?: () => void;
  /** Called with the window it is in view in, whenever that is another; null: in none any more. */
  onView?: (view: Window | null) => void;
}

export interface DockActions {
  /** Keeps the layout. Called when the user lets go, not all the while. */
  keep: (layout: DockLayout) => void;
  say: (message: string, isError?: boolean) => void;
  /** Called with every window that is opened for a panel, for what belongs to all windows. */
  join: (view: Window) => void;
}

/** A panel, in its frame. */
interface Panel extends PanelOptions {
  id: PanelId;
  frame: HTMLElement;
  /** The buttons in its title bar: to the other side, into a window, and back out of it. */
  move: HTMLButtonElement;
  out: HTMLButtonElement;
  back: HTMLButtonElement;
  /** The button in the toolbar that shows and hides it. */
  toggle: HTMLButtonElement | null;
}

/** One side of the canvas. */
interface DockSide {
  dock: HTMLElement;
  /** The line between the panels and the canvas. */
  edge: HTMLElement;
}

/** Something that is sized with a sash, in pixels. */
interface Sized {
  label: string;
  /** Whether the sash stands upright, and moves to the left and right. */
  upright: boolean;
  /** Whether it grows as the sash goes down or to the right. */
  forward: boolean;
  get: () => number;
  set: (size: number) => void;
  reset: () => void;
}

/** Pointer travel that makes a press on a title bar a drag, in pixels. */
const DRAG_START = 5;
/** How far a key moves a sash, in pixels, and how much further with Shift. */
const KEY_STEP = 16;
const KEY_FAST = 4;
/** A panel's first window opens this far from the panel, in pixels, to be seen as one. */
const LIFT = 24;

/** No room for the canvas and panels beside it: one panel at a time lies over the canvas. */
const NARROW = '(max-width: 900px)';
/** A panel goes from edge to edge there (see `dock.css`), and there are no sides. */
const PHONE = '(max-width: 600px)';

export class Dock {
  /** The canvas with the panels beside it. */
  readonly element = el('div', 'rig-stage');
  private readonly panels: Readonly<Record<PanelId, Panel>>;
  private readonly sides: Readonly<Record<Side, DockSide>>;
  /** Shows where a dragged panel would go. */
  private readonly mark = el('div', 'rig-drop');
  private readonly narrow = window.matchMedia(NARROW);
  private readonly phone = window.matchMedia(PHONE);
  /** The panel over the canvas in a narrow window; none at first, whatever is open in a wide one. */
  private over: PanelId | null = null;
  /** The windows of the panels that are out. */
  private readonly windows = new Map<PanelId, PanelWindow>();
  private status: HTMLElement | null = null;
  /** The panels that are in view, here or in a window. */
  private shown: ReadonlySet<PanelId> = new Set();
  /** The window that each of them is in. */
  private readonly views = new Map<PanelId, Window>();

  constructor(
    view: HTMLElement,
    panels: Readonly<Record<PanelId, PanelOptions>>,
    private layout: DockLayout,
    private readonly on: DockActions,
  ) {
    this.panels = {
      library: this.framed('library', panels.library),
      inspector: this.framed('inspector', panels.inspector),
      tuner: this.framed('tuner', panels.tuner),
      metronome: this.framed('metronome', panels.metronome),
    };
    this.sides = { left: this.side('left'), right: this.side('right') };
    const { left, right } = this.sides;
    this.mark.hidden = true;
    this.element.append(left.dock, left.edge, view, right.edge, right.dock, this.mark);
    this.render();
    this.shown = this.inView();
    this.tellViews();
    this.narrow.addEventListener('change', () => {
      this.over = null;
      this.update(this.layout);
    });
    // Without this window, there is nothing behind the others.
    window.addEventListener('pagehide', () => {
      for (const w of [...this.windows.values()]) w.close();
    });
    // What the sashes say of their limits depends on the window.
    new ResizeObserver(() => {
      this.describeSashes();
    }).observe(this.element);
  }

  isShown(id: PanelId): boolean {
    return this.shown.has(id);
  }

  /** Shows or hides a panel, or finds the window it is in; whether it is in view now. */
  toggle(id: PanelId): boolean {
    const view = this.windows.get(id);
    if (view) {
      view.focus();
      return true;
    }
    this.show(id, !this.isShown(id));
    return this.isShown(id);
  }

  /** Puts every panel back where it was at first; their windows close. */
  reset(): void {
    for (const w of [...this.windows.values()]) w.close();
    this.over = null;
    this.update(DEFAULT_LAYOUT);
    this.on.keep(this.layout);
  }

  /** Names the button that calls `toggle` for a panel: it says whether the panel is in view. */
  setToggle(id: PanelId, button: HTMLButtonElement): void {
    this.panels[id].toggle = button;
    button.setAttribute('aria-pressed', String(this.isShown(id)));
  }

  /** Names the status line, to show in the panels' windows, too. */
  setStatus(status: HTMLElement): void {
    this.status = status;
  }

  private show(id: PanelId, visible: boolean): void {
    if (this.narrow.matches) {
      this.over = visible ? id : null;
      this.update(this.layout);
    } else {
      this.update(setOpen(this.layout, id, visible));
      this.on.keep(this.layout);
    }
  }

  private move(id: PanelId, side: Side, at?: number): void {
    this.update(movePanel(this.layout, id, side, at));
    this.on.keep(this.layout);
  }

  // ── Windows ──────────────────────────────────────────────

  /** Takes a panel out into a window of its own. */
  private takeOut(id: PanelId): void {
    const { title, frame } = this.panels[id];
    const r = frame.getBoundingClientRect();
    const border = (window.outerWidth - window.innerWidth) / 2;
    const here: WindowPlace = {
      x: window.screenX + border + r.left + (r.left < window.innerWidth / 2 ? LIFT : -LIFT),
      y: window.screenY + window.outerHeight - window.innerHeight - border + r.top + LIFT,
      width: r.width,
      height: r.height,
    };
    const view = PanelWindow.open({
      id,
      title,
      place: windowFor(this.layout, id, here),
      status: this.status,
      onPlace: (place) => {
        this.layout = setWindow(this.layout, id, place);
        this.on.keep(this.layout);
      },
      onClose: () => {
        this.takeBack(id);
      },
    });
    if (!view) {
      this.on.say('The browser did not open a window: allow pop-ups for this page.', true);
      return;
    }
    this.on.join(view.view);
    this.windows.set(id, view);
    if (this.over === id) this.over = null;
    const scrolled = scrolledIn(frame);
    view.body.prepend(frame);
    view.whenStyled(scrolled);
    this.update(setOut(this.layout, id, true));
    // The keyboard goes on there, from the start.
    frame.focus({ preventScroll: true });
  }

  /** Puts a panel back in its place: its window closes. */
  private takeBack(id: PanelId): void {
    this.windows.delete(id);
    if (this.narrow.matches) this.over = id;
    this.update(setOut(this.layout, id, false));
    this.on.keep(this.layout);
    this.panels[id].out.focus({ preventScroll: true });
  }

  // ── Placing the panels ───────────────────────────────────

  private inView(): Set<PanelId> {
    return new Set([...SIDES.flatMap((side) => this.idsOn(side)), ...outside(this.layout)]);
  }

  /** The panels in view on a side, from the top down. */
  private idsOn(side: Side): PanelId[] {
    if (!this.narrow.matches) return openOn(this.layout, side);
    return this.over !== null && placeOf(this.layout, this.over).side === side ? [this.over] : [];
  }

  private update(layout: DockLayout): void {
    this.layout = layout;
    this.render();
    const before = this.shown;
    this.shown = this.inView();
    for (const id of PANEL_IDS) {
      const { toggle, onShow } = this.panels[id];
      toggle?.setAttribute('aria-pressed', String(this.isShown(id)));
      if (this.isShown(id) && !before.has(id)) onShow?.();
    }
    this.tellViews();
  }

  private tellViews(): void {
    for (const id of PANEL_IDS) {
      const view = this.isShown(id) ? (this.windows.get(id)?.view ?? window) : undefined;
      if (view === this.views.get(id)) continue;
      if (view) this.views.set(id, view);
      else this.views.delete(id);
      this.panels[id].onView?.(view ?? null);
    }
  }

  private render(): void {
    const shown = this.inView();
    for (const id of PANEL_IDS) if (!shown.has(id)) this.detach(id);
    for (const side of SIDES) {
      const { dock, edge } = this.sides[side];
      const ids = this.idsOn(side);
      dock.hidden = edge.hidden = ids.length === 0;
      if (dock.dataset.panels !== ids.join(' ')) {
        dock.dataset.panels = ids.join(' ');
        for (const s of dock.querySelectorAll(':scope > .rig-sash')) s.remove();
        ids.forEach((id, i) => {
          this.attach(id, dock, i);
          const { move, back } = this.panels[id];
          const to = otherSide(side);
          back.replaceChildren(icon(side === 'left' ? 'dockLeft' : 'dockRight'));
          move.replaceChildren(icon(to === 'left' ? 'dockLeft' : 'dockRight'));
          move.title = `Move to the ${to}`;
          move.setAttribute('aria-label', `Move panel to the ${to}`);
        });
        ids.slice(1).forEach((id, i) => {
          const above = ids[i];
          if (above) this.panels[id].frame.before(this.splitter(above, id));
        });
      }
    }
    this.renderSizes();
  }

  private renderSizes(): void {
    for (const side of SIDES) this.sides[side].dock.style.width = `${this.layout.width[side]}px`;
    for (const id of PANEL_IDS) {
      // Times 10, as shares that come to less than 1 would not fill the dock.
      this.panels[id].frame.style.flexGrow = String(10 * placeOf(this.layout, id).share);
    }
    this.describeSashes();
  }

  /** Puts a panel into a dock as number `at` of its panels, if it is not there already. */
  private attach(id: PanelId, dock: HTMLElement, at: number): void {
    const { frame } = this.panels[id];
    if (dock.children[at] === frame) return;
    // Moved in the document, an element loses the focus.
    const focused = frame.ownerDocument.activeElement as HTMLElement | null;
    const hadFocus = frame.contains(focused);
    const scrolled = scrolledIn(frame);
    dock.insertBefore(frame, dock.children[at] ?? null);
    scrolled();
    if (hadFocus) focused?.focus({ preventScroll: true });
  }

  private detach(id: PanelId): void {
    this.panels[id].frame.remove();
  }

  /** A panel's frame: the title bar, and below it what is in the panel. */
  private framed(id: PanelId, options: PanelOptions): Panel {
    const frame = el('section', 'rig-panel');
    frame.dataset.panel = id;
    frame.tabIndex = -1;
    frame.setAttribute('aria-label', options.title);
    const title = el('h2', 'rig-panel-title');
    title.textContent = options.title;
    const move = barButton(() => {
      this.move(id, otherSide(placeOf(this.layout, id).side));
    });
    move.classList.add('rig-panel-move');
    const close = barButton(() => {
      this.show(id, false);
      this.panels[id].toggle?.focus();
    });
    close.append(icon('close'));
    close.title = 'Close';
    close.setAttribute('aria-label', 'Close panel');
    const out = barButton(() => {
      this.takeOut(id);
    });
    out.classList.add('rig-panel-out');
    out.append(icon('popOut'));
    out.title = 'Open in its own window';
    out.setAttribute('aria-label', 'Open panel in its own window');
    const back = barButton(() => {
      this.windows.get(id)?.close();
    });
    back.classList.add('rig-panel-back');
    back.title = 'Back into the main window';
    back.setAttribute('aria-label', 'Put panel back into the main window');
    const bar = el('header', 'rig-panel-bar');
    bar.append(title, back, out, move, close);
    this.bindDrag(id, bar);
    options.content.classList.add('rig-panel-content');
    frame.append(bar, options.content);
    return { ...options, id, frame, move, out, back, toggle: null };
  }

  // ── Dragging a panel ─────────────────────────────────────

  private bindDrag(id: PanelId, bar: HTMLElement): void {
    let start: { x: number; y: number } | null = null;
    let isDragged = false;
    let drop: Drop | null = null;
    const end = () => {
      start = null;
      isDragged = false;
      this.markDrop(id, null);
      this.panels[id].frame.classList.remove('is-dragged');
      bar.ownerDocument.removeEventListener('keydown', cancel, true);
    };
    const cancel = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Here it means nothing else: the selection stays.
      e.preventDefault();
      e.stopPropagation();
      end();
    };
    bar.addEventListener('pointerdown', (e) => {
      const isButton = isElement(e.target) && e.target.closest('button') !== null;
      if (e.button !== 0 || isButton || this.phone.matches || this.windows.has(id)) return;
      start = { x: e.clientX, y: e.clientY };
      bar.setPointerCapture(e.pointerId);
      bar.ownerDocument.addEventListener('keydown', cancel, true);
    });
    bar.addEventListener('pointermove', (e) => {
      if (!start) return;
      if (!isDragged && Math.hypot(e.clientX - start.x, e.clientY - start.y) < DRAG_START) return;
      isDragged = true;
      this.panels[id].frame.classList.add('is-dragged');
      drop = this.dropFor(id, e);
      this.markDrop(id, drop);
    });
    bar.addEventListener('pointerup', () => {
      const to = isDragged ? drop : null;
      end();
      if (to) this.move(id, to.side, to.at);
    });
    bar.addEventListener('pointercancel', end);
  }

  private dropFor(id: PanelId, e: PointerEvent): Drop | null {
    const r = this.element.getBoundingClientRect();
    const { left, right } = this.sides;
    const at = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
    return dropAt(this.layout, id, at, {
      left: left.dock.offsetWidth / r.width,
      right: 1 - right.dock.offsetWidth / r.width,
    });
  }

  /** Marks the place where a panel would go. */
  private markDrop(id: PanelId, drop: Drop | null): void {
    const { mark } = this;
    mark.hidden = drop === null;
    if (!drop) return;
    const { side, at, others } = drop;
    const { offsetWidth } = this.sides[side].dock;
    const part = 100 / (others + 1);
    mark.textContent = this.panels[id].title;
    mark.style.width = `${offsetWidth || this.layout.width[side]}px`;
    mark.style.left = side === 'left' ? '0' : 'auto';
    mark.style.right = side === 'right' ? '0' : 'auto';
    mark.style.top = `${at * part}%`;
    mark.style.height = `${part}%`;
  }

  // ── Sizing ───────────────────────────────────────────────

  private side(side: Side): DockSide {
    const dock = el('div', `rig-dock rig-dock--${side}`);
    const edge = sash(
      {
        label: `Width of the panels on the ${side}`,
        upright: true,
        forward: side === 'left',
        get: () => dock.offsetWidth,
        set: (size) => {
          this.layout = setWidth(this.layout, side, fitWidth(size, this.roomFor(side)));
          this.renderSizes();
        },
        reset: () => {
          this.layout = setWidth(this.layout, side, DEFAULT_LAYOUT.width[side]);
          this.renderSizes();
        },
      },
      this.keepSizes,
    );
    return { dock, edge };
  }

  private splitter(upper: PanelId, lower: PanelId): HTMLElement {
    const [a, b] = [this.panels[upper], this.panels[lower]];
    const split = (part: number) => {
      this.layout = setSplit(this.layout, upper, lower, part);
      this.renderSizes();
    };
    const e = sash(
      {
        label: `Height of ${a.title} and ${b.title}`,
        upright: false,
        forward: true,
        get: () => a.frame.offsetHeight,
        set: (size) => {
          split(size / (a.frame.offsetHeight + b.frame.offsetHeight));
        },
        reset: () => {
          split(0.5);
        },
      },
      this.keepSizes,
    );
    e.dataset.upper = upper;
    e.dataset.lower = lower;
    return e;
  }

  private readonly keepSizes = () => {
    this.on.keep(this.layout);
  };

  /** How wide the panels of a side can be: the canvas and the other side keep theirs. */
  private roomFor(side: Side): number {
    const other = this.sides[otherSide(side)].dock.offsetWidth;
    return this.element.clientWidth - other - MIN_CANVAS;
  }

  /** Says where the sashes are, for a screen reader. */
  private describeSashes(): void {
    for (const side of SIDES) {
      const { dock, edge } = this.sides[side];
      const max = fitWidth(Infinity, this.roomFor(side));
      setRange(edge, PANEL_WIDTH.min, max, dock.offsetWidth || this.layout.width[side]);
      for (const s of dock.querySelectorAll<HTMLElement>(':scope > .rig-sash')) {
        const [upper, lower] = [s.dataset.upper, s.dataset.lower] as [PanelId, PanelId];
        const part = 100 * splitOf(this.layout, upper, lower);
        setRange(s, 100 * MIN_SHARE, 100 * (1 - MIN_SHARE), part);
      }
    }
  }
}

/** Notes how far things in an element are scrolled, which they forget when it is moved. */
function scrolledIn(e: HTMLElement): () => void {
  const all = [...e.querySelectorAll('*')].map((inner) => ({ inner, top: inner.scrollTop }));
  const scrolled = all.filter(({ top }) => top > 0);
  return () => {
    for (const { inner, top } of scrolled) inner.scrollTop = top;
  };
}

function barButton(onClick: () => void): HTMLButtonElement {
  const b = el('button', 'rig-panel-button');
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

function setRange(e: HTMLElement, min: number, max: number, now: number): void {
  e.setAttribute('aria-valuemin', String(Math.round(min)));
  e.setAttribute('aria-valuemax', String(Math.round(max)));
  e.setAttribute('aria-valuenow', String(Math.round(now)));
}

/** A line to drag, or to move with the arrow keys; a double click puts it back. */
function sash(sized: Sized, onDone: () => void): HTMLElement {
  const { upright, forward } = sized;
  const e = el('div', `rig-sash rig-sash--${upright ? 'upright' : 'level'}`);
  e.tabIndex = 0;
  e.setAttribute('role', 'separator');
  e.setAttribute('aria-orientation', upright ? 'vertical' : 'horizontal');
  e.setAttribute('aria-label', sized.label);
  e.title = 'Drag to resize. Double-click to reset.';
  const sign = forward ? 1 : -1;
  let from: { at: number; size: number } | null = null;
  const at = (ev: PointerEvent) => (upright ? ev.clientX : ev.clientY);
  e.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    from = { at: at(ev), size: sized.get() };
    e.setPointerCapture(ev.pointerId);
    e.classList.add('is-dragged');
  });
  e.addEventListener('pointermove', (ev) => {
    if (from) sized.set(from.size + sign * (at(ev) - from.at));
  });
  e.addEventListener('lostpointercapture', () => {
    from = null;
    e.classList.remove('is-dragged');
    onDone();
  });
  e.addEventListener('dblclick', () => {
    sized.reset();
    onDone();
  });
  e.addEventListener('keydown', (ev) => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const [less, more] = upright ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    const by = sign * KEY_STEP * (ev.shiftKey ? KEY_FAST : 1);
    if (ev.key === less) sized.set(sized.get() - by);
    else if (ev.key === more) sized.set(sized.get() + by);
    else if (ev.key === 'Home') sized.set(0);
    else if (ev.key === 'End') sized.set(Infinity);
    else return;
    ev.preventDefault();
    onDone();
  });
  return e;
}
