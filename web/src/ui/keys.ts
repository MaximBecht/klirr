// How keyboard shortcuts are written: Ctrl+G, or ⌘G on a Mac.

/** Whether this is a Mac, where the Command key does what Ctrl does elsewhere. */
export const isMac = () => /\bMac/.test(navigator.userAgent);

export interface Shortcut {
  /** As the user reads it. */
  text: string;
  /** For `aria-keyshortcuts`, if it is only keys. */
  aria?: string;
}

/** A letter with Ctrl, or with Command on a Mac. */
export function withCtrl(letter: string, shift = false): Shortcut {
  const aria = `${isMac() ? 'Meta' : 'Control'}+${shift ? 'Shift+' : ''}${letter}`;
  const text = isMac() ? `${shift ? '⇧' : ''}⌘${letter}` : `Ctrl+${shift ? 'Shift+' : ''}${letter}`;
  return { text, aria };
}

export const deleteKey = (): Shortcut => ({ text: isMac() ? '⌫' : 'Del', aria: 'Delete' });
