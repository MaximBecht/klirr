// A list that scrolls through thousands of rows, all equally high, and has only those in the
// page that are in view.

/** Rows drawn beyond either end of the view: fast scrolling shows no gap. */
const BEYOND = 8;

/** The rows to draw, from the first up to and without the last. */
export function rowsInView(
  view: { top: number; height: number },
  row: number,
  count: number,
  beyond = BEYOND,
): [number, number] {
  if (row <= 0) return [0, Math.min(count, beyond)];
  const first = Math.floor(view.top / row) - beyond;
  const last = Math.ceil((view.top + view.height) / row) + beyond;
  return [Math.min(count, Math.max(0, first)), Math.min(count, Math.max(0, last))];
}

export class VirtualList {
  private readonly rows = document.createElement('div');
  /** A row that is never seen, to know how high one is. */
  private readonly ruler: HTMLElement;
  private readonly drawn = new Map<number, HTMLElement>();
  private count = 0;
  private height = 0;
  /** A row that stays in the page wherever it is: the keyboard or the mouse has it. */
  private kept = -1;
  private sizes: ResizeObserver | null = null;

  /** `list` is what scrolls. `draw` makes row number `at`, with the class `rowClass`. */
  constructor(
    private readonly list: HTMLElement,
    rowClass: string,
    private readonly draw: (at: number) => HTMLElement,
  ) {
    this.rows.className = 'virtual-rows';
    this.rows.setAttribute('role', 'presentation');
    this.ruler = document.createElement('div');
    this.ruler.className = `${rowClass} virtual-ruler`;
    this.ruler.setAttribute('aria-hidden', 'true');
    list.append(this.rows, this.ruler);
    list.addEventListener('scroll', () => {
      this.update();
    });
  }

  /** The window it is in, whose frames say when its size changes; null while it is in none. */
  setView(view: Window | null): void {
    this.sizes?.disconnect();
    this.sizes = null;
    if (!view) return;
    this.sizes = new (view as Window & typeof globalThis).ResizeObserver(() => {
      this.measure();
      this.update();
    });
    this.sizes.observe(this.list);
    this.sizes.observe(this.ruler);
  }

  /** Has `count` rows from now on, all drawn anew. */
  show(count: number, kept: number): void {
    this.count = count;
    this.kept = kept;
    this.drawn.clear();
    this.rows.replaceChildren();
    this.measure();
    this.update();
  }

  /** Has row number `at` in the page wherever it is; −1 for none. */
  keep(at: number): void {
    this.kept = at;
    this.update();
  }

  /** The rows that are in the page. */
  *[Symbol.iterator](): Iterator<[number, HTMLElement]> {
    yield* this.drawn;
  }

  /** Scrolls no further than it takes to have a row in view. */
  scrollTo(at: number): void {
    const { list, rows, height } = this;
    if (at < 0 || height === 0) return;
    const top = rows.offsetTop + at * height;
    const room = list.clientHeight;
    if (top < list.scrollTop) list.scrollTop = at === 0 ? 0 : top;
    else if (top + height > list.scrollTop + room) list.scrollTop = top + height - room;
    this.update();
  }

  private measure(): void {
    // Without a page, or before it has its styles, there is nothing to measure.
    const { height } = this.ruler.getBoundingClientRect();
    if (height > 0 && height !== this.height) {
      this.height = height;
      for (const [at, e] of this.drawn) this.place(e, at);
    }
    this.rows.style.height = `${this.count * this.height}px`;
  }

  private place(e: HTMLElement, at: number): void {
    e.style.top = `${at * this.height}px`;
  }

  private update(): void {
    const { list, rows, drawn, count, kept } = this;
    const view = { top: list.scrollTop - rows.offsetTop, height: list.clientHeight };
    const [first, last] = rowsInView(view, this.height, count);
    const wanted = Array.from({ length: last - first }, (_, i) => first + i);
    if (kept >= 0 && kept < first) wanted.unshift(kept);
    else if (kept >= last && kept < count) wanted.push(kept);
    const isWanted = new Set(wanted);
    for (const [at, e] of drawn) {
      if (isWanted.has(at)) continue;
      e.remove();
      drawn.delete(at);
    }
    // In their order, and what is there stays untouched: it may be dragged, or clicked twice.
    let next = rows.firstElementChild;
    for (const at of wanted) {
      let e = drawn.get(at);
      if (e) {
        next = e.nextElementSibling;
        continue;
      }
      e = this.draw(at);
      this.place(e, at);
      rows.insertBefore(e, next);
      drawn.set(at, e);
    }
  }
}
