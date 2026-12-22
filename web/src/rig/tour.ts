// The tour for a first visit: a few stops, each at the thing itself, which can be tried right
// there: the rest of the app stays usable, and one click ends the tour.

import './tour.css';

import { setLabel } from '../ui/icons';
import { el } from '../ui/knob';

export interface TourStop {
  title: string;
  text: string;
  /** What it is about; null if there is none, and then the card says it all. */
  target: () => Element | null;
  /** What the card must not cover, if that is more than the target. */
  around?: () => Element | null;
  /** Called as the tour gets here: brings the target into view. */
  arrive?: () => void;
  /** Whether the user has tried it. Asked again and again until it is true. */
  tried?: () => boolean;
}

/** Between the target and its ring, and the ring and the card, in pixels. */
const RING = 6;
const GAP = 14;
const MARGIN = 12;

export class Tour {
  private readonly ring = el('div', 'tour-ring');
  private readonly card = el('section', 'tour-card');
  private readonly title = el('h2', 'tour-title');
  private readonly text = el('p', 'tour-text');
  private readonly done = el('span', 'tour-done');
  private readonly count = el('span', 'tour-count');
  private readonly skip = el('button', 'btn btn--ghost');
  private readonly back = el('button', 'btn btn--ghost');
  private readonly next = el('button', 'btn btn--start');
  private stops: readonly TourStop[] = [];
  private at = 0;
  private hasTried = false;
  private frame = 0;

  /** `onEnd` is called when the tour is over, or skipped. */
  constructor(private readonly onEnd: () => void) {
    const { card, title, text, done, count, skip, back, next } = this;
    this.ring.setAttribute('aria-hidden', 'true');
    card.setAttribute('role', 'dialog');
    title.id = 'tour-title';
    text.id = 'tour-text';
    card.setAttribute('aria-labelledby', title.id);
    card.setAttribute('aria-describedby', text.id);
    text.setAttribute('aria-live', 'polite');
    done.setAttribute('role', 'status');
    for (const b of [skip, back, next]) b.type = 'button';
    skip.textContent = 'SKIP TOUR';
    back.textContent = 'BACK';
    skip.addEventListener('click', () => {
      this.end();
    });
    back.addEventListener('click', () => {
      this.go(this.at - 1);
    });
    next.addEventListener('click', () => {
      if (this.at + 1 < this.stops.length) this.go(this.at + 1);
      else this.end();
    });
    card.addEventListener('keydown', (e) => {
      // Keys here are not for the canvas, where Backspace deletes.
      e.stopPropagation();
      if (e.key === 'Escape') this.end();
    });
    const buttons = el('div', 'tour-buttons');
    buttons.append(count, skip, back, next);
    card.append(title, text, done, buttons);
  }

  get running(): boolean {
    return this.frame !== 0;
  }

  start(stops: readonly TourStop[]): void {
    if (stops.length === 0) return;
    this.stops = stops;
    document.body.append(this.ring, this.card);
    this.go(0);
    this.next.focus({ preventScroll: true });
    cancelAnimationFrame(this.frame);
    this.follow();
  }

  end(): void {
    if (!this.running) return;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.ring.remove();
    this.card.remove();
    this.onEnd();
  }

  private go(at: number): void {
    const stop = this.stops[at];
    if (!stop) return;
    this.at = at;
    this.hasTried = false;
    const last = this.stops.length - 1;
    this.title.textContent = stop.title;
    this.text.textContent = stop.text;
    this.done.textContent = '';
    this.count.textContent = at === 0 ? '' : `${at} / ${last}`;
    this.skip.hidden = at === last;
    this.back.hidden = at === 0;
    this.next.textContent = at === 0 ? 'SHOW ME' : at === last ? 'DONE' : 'NEXT';
    stop.arrive?.();
    // In a low window the page itself scrolls. Not `scrollIntoView`: that would also scroll
    // the canvas, which moves its view on its own.
    const target = stop.target()?.getBoundingClientRect();
    const { h } = windowSize();
    if (target && (target.top < 0 || target.bottom > h)) {
      scrollBy({ top: (target.top + target.bottom - h) / 2 });
    }
  }

  /** Keeps the ring and the card at the target, which may move with the canvas. */
  private readonly follow = (): void => {
    this.frame = requestAnimationFrame(this.follow);
    const stop = this.stops[this.at];
    if (!stop) return;
    if (!this.hasTried && stop.tried?.()) {
      this.hasTried = true;
      setLabel(this.done, 'check', 'That’s it');
    }
    // An open panel or menu comes first.
    const isCovered = document.querySelector(':popover-open') !== null;
    this.ring.hidden = isCovered;
    this.card.hidden = isCovered;
    if (isCovered) return;

    const target = stop.target()?.getBoundingClientRect();
    const view = windowSize();
    const isSeen =
      target !== undefined &&
      target.width > 0 &&
      target.bottom > 0 &&
      target.right > 0 &&
      target.top < view.h &&
      target.left < view.w;
    this.ring.hidden = !isSeen;
    if (isSeen) {
      const { style } = this.ring;
      style.transform = `translate(${target.left - RING}px, ${target.top - RING}px)`;
      style.width = `${target.width + 2 * RING}px`;
      style.height = `${target.height + 2 * RING}px`;
    }
    const { offsetWidth: w, offsetHeight: h } = this.card;
    const around = isSeen ? (stop.around?.()?.getBoundingClientRect() ?? target) : null;
    const { x, y } = placeCard(around, { w, h }, view);
    this.card.style.transform = `translate(${x}px, ${y}px)`;
  };
}

/** What can be seen; `innerWidth` is more on a phone if anything on the page is too wide. */
function windowSize(): { w: number; h: number } {
  const { clientWidth: w, clientHeight: h } = document.documentElement;
  return { w, h };
}

/** Where the card goes: beside the target, where there is room, and always inside the window. */
export function placeCard(
  target: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'> | null,
  card: { w: number; h: number },
  view: { w: number; h: number },
): { x: number; y: number } {
  const inside = (v: number, size: number, max: number) =>
    Math.round(Math.max(MARGIN, Math.min(max - size - MARGIN, v)));
  const away = RING + GAP;
  const middle = { x: (view.w - card.w) / 2, y: (view.h - card.h) / 2 };
  if (!target) return { x: inside(middle.x, card.w, view.w), y: inside(middle.y, card.h, view.h) };
  const x = inside((target.left + target.right - card.w) / 2, card.w, view.w);
  if (target.bottom + away + card.h + MARGIN <= view.h) return { x, y: target.bottom + away };
  if (target.top - away - card.h >= MARGIN) return { x, y: target.top - away - card.h };
  const y = inside((target.top + target.bottom - card.h) / 2, card.h, view.h);
  if (target.right + away + card.w + MARGIN <= view.w) return { x: target.right + away, y };
  if (target.left - away - card.w >= MARGIN) return { x: target.left - away - card.w, y };
  // It fills the window: into its lower right corner.
  return {
    x: inside(target.right - card.w - away, card.w, view.w),
    y: inside(target.bottom - card.h - away, card.h, view.h),
  };
}
