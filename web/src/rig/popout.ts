// A window of its own for a panel, for users with several displays. The panel itself moves there,
// with all that is bound to it: this window's code goes on working with it, and the other window
// has no scripts. `dock.ts` says which panel is where.

import './popout.css';

import type { PanelId, WindowPlace } from './dock-layout';

export interface PanelWindowOptions {
  id: PanelId;
  title: string;
  /** Where it opens, and how large. */
  place: WindowPlace;
  /** The app's status line: what it says is shown there, too, while the user is there. */
  status: HTMLElement | null;
  /** Called once the user has moved or sized it. */
  onPlace: (place: WindowPlace) => void;
  /** Called once when it closes, whoever closed it. The panel can still be taken out of it. */
  onClose: () => void;
}

/** How often to look where the window is, in ms: nothing tells when it is moved. */
const LOOK_MS = 500;
/** The panel is shown after this at the latest, in ms, even if a stylesheet did not load. */
const STYLES_MS = 2000;
/**
 * What the desktop app does with a window that has one of these titles: it closes it, or brings it
 * to the front. There, a page cannot do that itself (see `panels.rs`).
 */
const CLOSED = 'Klirr: closed';
const WANTED = 'Klirr: wanted';
/** How long the app has to notice a title, in ms. */
const NOTICE_MS = 200;
/** Windows puts minimized windows this far away. */
const NOWHERE = -30000;

export class PanelWindow {
  private readonly doc: Document;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly messages: MutationObserver;
  private place: string;
  private isClosed = false;

  /** Opens the window; null if the browser does not allow it. Call it when the user clicks. */
  static open(options: PanelWindowOptions): PanelWindow | null {
    const { width, height, x, y } = options.place;
    const features = `popup,width=${width},height=${height},left=${x},top=${y}`;
    // The desktop app knows by the address that it is a panel (see `panels.rs`). Browsers get
    // none: some load even an empty page later, over what is in the window by then.
    try {
      const view = window.open(
        isDesktop() ? `about:blank#klirr-${options.id}` : '',
        '_blank',
        features,
      );
      return view && !view.closed ? new PanelWindow(view, options) : null;
    } catch {
      return null; // a window that is only there to look like one
    }
  }

  private constructor(
    readonly view: Window,
    private readonly options: PanelWindowOptions,
  ) {
    const { document: doc } = view;
    this.doc = doc;
    this.place = JSON.stringify(placeOf(view));
    furnish(doc);
    doc.title = `Klirr: ${options.title}`;
    doc.body.dataset.panel = options.id;
    this.messages = this.showMessages(options.status);
    // Closed, or loaded anew, which would leave it empty.
    view.addEventListener('pagehide', () => {
      this.close();
    });
    this.timer = setInterval(() => {
      if (view.closed) this.close();
      else this.look();
    }, LOOK_MS);
  }

  /** Where the panel goes. */
  get body(): HTMLElement {
    return this.doc.body;
  }

  /** Calls `then` when the window has its styles. */
  whenStyled(then: () => void): void {
    const { body } = this;
    // Unseen until then. It can have the focus already, which it could not if it were hidden.
    body.style.opacity = '0';
    const sheets = [...this.doc.querySelectorAll('link[rel="stylesheet"]')].map(
      (link) =>
        new Promise((done) => {
          link.addEventListener('load', done);
          link.addEventListener('error', done);
        }),
    );
    const late = new Promise((done) => setTimeout(done, STYLES_MS));
    void Promise.race([Promise.all(sheets), late]).then(() => {
      if (this.isClosed) return;
      body.style.opacity = '';
      then();
    });
  }

  focus(): void {
    this.view.focus();
    if (!isDesktop()) return;
    this.doc.title = WANTED;
    setTimeout(() => {
      if (!this.isClosed) this.doc.title = `Klirr: ${this.options.title}`;
    }, NOTICE_MS);
  }

  close(): void {
    if (this.isClosed) return;
    this.isClosed = true;
    clearInterval(this.timer);
    this.messages.disconnect();
    this.options.onClose();
    if (isDesktop()) this.doc.title = CLOSED;
    else this.view.close();
  }

  /** Notes where the window is, once it rests there. */
  private look(): void {
    const { view } = this;
    if (this.doc.hidden || view.screenX < NOWHERE) return;
    const now = placeOf(view);
    const text = JSON.stringify(now);
    if (text === this.place) return;
    this.place = text;
    this.options.onPlace(now);
  }

  private showMessages(status: HTMLElement | null): MutationObserver {
    const toast = this.doc.createElement('div');
    toast.setAttribute('role', 'status');
    const show = () => {
      // The other window shows it in any case. Here only what is about something done here.
      if (status && (status.textContent === '' || this.doc.hasFocus())) {
        toast.className = status.className;
        toast.textContent = status.textContent;
      }
    };
    const observer = new MutationObserver(show);
    if (status) {
      toast.className = status.className;
      observer.observe(status, { childList: true, attributeFilter: ['class'] });
    }
    const holder = this.doc.createElement('div');
    holder.className = 'rig-toast-place';
    holder.append(toast);
    this.body.append(holder);
    return observer;
  }
}

const isDesktop = () => document.documentElement.dataset.platform === 'desktop';

/** Where a window is, and the size of what is in it: what `window.open` takes. */
function placeOf({ screenX, screenY, innerWidth, innerHeight }: Window): WindowPlace {
  return { x: screenX, y: screenY, width: innerWidth, height: innerHeight };
}

/** Makes an empty page look like this one. */
function furnish(doc: Document): void {
  const { documentElement: root } = document;
  doc.documentElement.lang = root.lang;
  doc.documentElement.dataset.platform = root.dataset.platform;
  // Dark before the stylesheets are there.
  doc.documentElement.style.background = getComputedStyle(root).getPropertyValue('--bg2');
  doc.documentElement.style.colorScheme = 'dark';
  doc.body.className = 'panel-window';
  const parts = 'link[rel="stylesheet"], link[rel="icon"], style, meta[name="viewport"]';
  for (const e of document.head.querySelectorAll(parts)) {
    const copy = doc.importNode(e, true);
    if (e instanceof HTMLLinkElement) copy.setAttribute('href', e.href);
    doc.head.append(copy);
  }
}
