// The Help window: about (version, build, license, links) and bug reports. What a report
// holds comes from `main.ts` (the audio setup) and, in the desktop app, the native side (the
// system and its log); `report.ts` turns it into text.

import {
  BUILD,
  describeVersion,
  mailtoUrl,
  reportFileName,
  reportText,
  type NativeDiagnostics,
  type ReportInput,
} from './report';

export interface HelpHooks {
  platform: 'web' | 'desktop';
  /** The native side's part of a report; null in the browser. */
  diagnostics: () => Promise<NativeDiagnostics | null>;
  /** The audio setup, as label → value lines. */
  audio: () => [string, string][];
  params: () => number[];
  /** What the UI told the user recently. */
  messages: () => string[];
  /** Opens a link (https or mailto) outside the app. */
  openLink: (url: string) => Promise<void>;
  /** Saves the report under `name`; resolves with where it went, to tell the user. */
  saveReport: (name: string, text: string) => Promise<string>;
  /** Says that something went wrong that is not about a report. */
  sayError: (message: string) => void;
}

function $(id: string): HTMLElement {
  const e = document.getElementById(id);
  if (!e) throw new Error(`#${id} missing`);
  return e;
}

/** The tube of the header, always lit. It takes its gradients from that one. */
function litTube(): Node {
  const tube = $('tube').cloneNode(true) as Element;
  tube.removeAttribute('id');
  tube.querySelector('defs')?.remove();
  tube.classList.add('is-on');
  return tube;
}

export function setupHelp(hooks: HelpHooks): void {
  const helpWindow = $('help-window');
  const version = $('about-version');
  const build = $('about-build');
  const license = $('about-license');
  const licenseDetail = $('about-license-detail');
  const consent = $('report-consent');
  const previewBox = $('report-preview-box') as HTMLDetailsElement;
  const preview = $('report-preview');
  const emailBtn = $('report-email') as HTMLButtonElement;
  const saveBtn = $('report-save') as HTMLButtonElement;
  const copyBtn = $('report-copy') as HTMLButtonElement;
  const status = $('report-status');

  /** The native side's part, as last asked (when the window or the preview opened). */
  let native: NativeDiagnostics | null = null;
  const showAbout = () => {
    version.textContent = describeVersion({ build: BUILD, platform: hooks.platform, native });
    build.textContent = `${BUILD.commit} · ${BUILD.date}`;
    license.textContent = native?.asio ? 'GPLv3' : 'MIT';
    licenseDetail.textContent = native?.asio
      ? ' MIT by itself; this build contains the Steinberg ASIO SDK, which makes it GPLv3.'
      : '';
  };
  showAbout();
  $('about-logo').prepend(litTube());

  /**
   * The report as of now. Synchronous, so the buttons can open the mail program, download and
   * copy while the click still counts as the user's (browsers allow those only then).
   */
  function current(): ReportInput {
    return {
      build: BUILD,
      platform: hooks.platform,
      native,
      userAgent: navigator.userAgent,
      audio: hooks.audio(),
      params: hooks.params(),
      messages: hooks.messages(),
      created: new Date(),
    };
  }

  /** While the copy fallback selects the preview, it must not be rewritten. */
  let selecting = false;
  const showPreview = () => {
    if (previewBox.open && !selecting) preview.textContent = reportText(current());
  };
  async function refresh(): Promise<void> {
    native = await hooks.diagnostics().catch(() => null);
    showAbout();
    showPreview();
  }

  const tell = (text: string, isError = false) => {
    status.textContent = text;
    status.hidden = text === '';
    status.classList.toggle('notice--error', isError);
  };
  const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));
  const failed = (what: string) => (err: unknown) => {
    tell(`${what}: ${reason(err)}`, true);
  };

  /** Whether the report goes with the message: only what the user has switched on. */
  let isIncluded = false;
  consent.addEventListener('click', () => {
    isIncluded = !isIncluded;
    consent.setAttribute('aria-pressed', String(isIncluded));
    consent.textContent = isIncluded ? 'ON' : 'OFF';
    saveBtn.disabled = copyBtn.disabled = !isIncluded;
  });

  helpWindow.addEventListener('toggle', () => {
    if (!helpWindow.matches(':popover-open')) return;
    tell('');
    void refresh();
  });
  previewBox.addEventListener('toggle', () => {
    showPreview();
    if (previewBox.open && !selecting) void refresh();
  });

  /** Saves the report; resolves with where it went. */
  function save(input: ReportInput, name: string): Promise<string> {
    const text = reportText(input);
    if (previewBox.open) preview.textContent = text;
    return hooks.saveReport(name, text);
  }

  emailBtn.addEventListener('click', () => {
    const input = current();
    const name = isIncluded ? reportFileName(input.created) : null;
    const saving = name ? save(input, name) : Promise.resolve(null);
    const opening = hooks.openLink(mailtoUrl(input, name));
    const fallback = 'No mail program opened? Write to the address above from any mail service.';
    Promise.all([saving, opening])
      .then(([where]) => {
        tell(where ? `Saved the report: ${where}. Attach it to the email. ${fallback}` : fallback);
      })
      .catch(failed('Could not write the email'));
  });
  saveBtn.addEventListener('click', () => {
    const input = current();
    save(input, reportFileName(input.created))
      .then((where) => {
        tell(`Saved the report: ${where}.`);
      })
      .catch(failed('Could not save the report'));
  });
  copyBtn.addEventListener('click', () => {
    const text = reportText(current());
    navigator.clipboard.writeText(text).then(
      () => {
        tell('Copied the report. Paste it into your message.');
      },
      () => {
        // Not allowed here: select it for the user to copy. Opening the preview must not
        // rewrite it (its toggle event comes later, and is followed by this one-off reset).
        preview.textContent = text;
        if (!previewBox.open) {
          selecting = true;
          previewBox.addEventListener(
            'toggle',
            () => {
              selecting = false;
            },
            { once: true },
          );
          previewBox.open = true;
        }
        const range = document.createRange();
        range.selectNodeContents(preview);
        getSelection()?.removeAllRanges();
        getSelection()?.addRange(range);
        preview.scrollTop = 0;
        tell('Copying is not allowed here, so the report is selected below: press Ctrl+C (⌘C).');
      },
    );
  });

  // In the desktop app, links open in the system's browser and mail program.
  if (hooks.platform === 'desktop') {
    helpWindow.addEventListener('click', (e) => {
      const link = (e.target as Element | null)?.closest<HTMLAnchorElement>('a[href]');
      if (!link) return;
      e.preventDefault();
      hooks.openLink(link.href).catch((err: unknown) => {
        hooks.sayError(`Could not open the link: ${reason(err)}`);
      });
    });
  }
}

/** The browser's way to open a link: a new tab, or the mail program for `mailto:`. */
export function openInBrowser(url: string): Promise<void> {
  const a = document.createElement('a');
  a.href = url;
  if (!url.startsWith('mailto:')) {
    a.target = '_blank';
    a.rel = 'noopener';
  }
  a.click();
  return Promise.resolve();
}

/** The browser's way to save a file: a download. */
export function downloadText(name: string, text: string): Promise<string> {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 10_000);
  return Promise.resolve(`${name}, in your downloads`);
}
