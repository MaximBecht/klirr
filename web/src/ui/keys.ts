// Key combinations: how they are stored, matched with what is pressed, and written for the user.
//
// One is kept as text: `Mod+Shift+G`, with the modifiers in that order. `Mod` is Ctrl, or Command
// on a Mac. What counts is what the key says (`KeyboardEvent.key`), not where it is, so it is right
// on any layout. Shift is part of a character that needs it (`?`, not `Shift+/`).

/** Whether this is a Mac, where the Command key does what Ctrl does elsewhere. */
export const isMac = () => /\bMac/.test(navigator.userAgent);

/** A combination in the one way it is written: from `parseCombo` or `comboOf`. */
export type Combo = string;

export interface Shortcut {
  /** As the user reads it. */
  text: string;
  /** For `aria-keyshortcuts`, if it is only keys. */
  aria?: string;
}

export interface ComboParts {
  mod: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

const MODIFIERS = { mod: 'Mod+', alt: 'Alt+', shift: 'Shift+' } as const;

/** The keys with a name that can be used. All others have one character. */
const NAMED =
  /^(F([1-9]|1\d|2[0-4])|Enter|Space|Tab|Escape|Backspace|Delete|Insert|Home|End|Page(Up|Down)|Arrow(Left|Right|Up|Down)|ContextMenu)$/;

const isCharacter = (key: string) => String.fromCodePoint(key.codePointAt(0) ?? 0) === key;
const isLetter = (key: string) => key.toLowerCase() !== key.toUpperCase();

/** Puts it together; null if there is no such key. */
function combine({ mod, alt, shift, key }: ComboParts): Combo | null {
  let name = key === ' ' ? 'Space' : key;
  let withShift = shift;
  if (isCharacter(name)) {
    if (isLetter(name)) {
      // Some, like ß, have no capital.
      if (isCharacter(name.toUpperCase())) name = name.toUpperCase();
    } else {
      withShift = false;
    }
  } else if (!NAMED.test(name)) {
    return null;
  }
  return [mod && MODIFIERS.mod, alt && MODIFIERS.alt, withShift && MODIFIERS.shift, name]
    .filter((part) => part !== false)
    .join('');
}

/** Takes a combination apart, whatever the order of its modifiers. */
export function partsOf(combo: string): ComboParts {
  const parts = { mod: false, alt: false, shift: false };
  let key = combo;
  for (;;) {
    const found = (['mod', 'alt', 'shift'] as const).find(
      (m) => key.startsWith(MODIFIERS[m]) && key.length > MODIFIERS[m].length,
    );
    if (!found) return { ...parts, key };
    parts[found] = true;
    key = key.slice(MODIFIERS[found].length);
  }
}

/** Reads a stored combination; null if it is none. */
export function parseCombo(text: unknown): Combo | null {
  return typeof text === 'string' ? combine(partsOf(text)) : null;
}

/** What was pressed; null for a modifier alone, a dead key, or one that is not for shortcuts. */
export function comboOf(
  e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'isComposing'> &
    Partial<Pick<KeyboardEvent, 'getModifierState'>>,
): Combo | null {
  if (e.isComposing) return null;
  if (e.getModifierState?.('AltGraph')) {
    // AltGr types a character, such as the @ of a German keyboard, and may look like Ctrl+Alt.
    if (!isCharacter(e.key) || /^[a-z\d ]$/i.test(e.key)) return null;
    return combine({ mod: false, alt: false, shift: false, key: e.key });
  }
  const { altKey: alt, shiftKey: shift, key } = e;
  return combine({ mod: e.ctrlKey || e.metaKey, alt, shift, key });
}

/** Whether it is one key without Ctrl or Alt, which may type something or press a button. */
export function isPlain(combo: Combo): boolean {
  const { mod, alt, key } = partsOf(combo);
  return !mod && !alt && !/^F\d+$/.test(key);
}

/** Whether it does something where one can type. */
export function isTyping(combo: Combo): boolean {
  const { mod, key } = partsOf(combo);
  if (isPlain(combo)) return true;
  // On a Mac, Option types characters.
  if (!mod) return isCharacter(key);
  return /^([ACVXYZ]|Backspace|Delete|Insert|Home|End|Arrow.*)$/.test(key);
}

/**
 * Who keeps a combination for itself, so that it never gets here: the browser (in the desktop app
 * there is none), or the system. Null if nobody does.
 */
export function keptBy(combo: Combo, inBrowser: boolean, mac = isMac()): string | null {
  const system = mac ? /^Mod\+[QHM]$|^Mod\+Space$/ : /^Alt\+(F4|Tab|Space)$/;
  if (system.test(combo)) return mac ? 'macOS' : 'the system';
  const browser = /^Mod\+(Shift\+)?([TNW]|Tab|PageUp|PageDown|F4)$|^Mod\+Shift\+Q$/;
  return inBrowser && browser.test(combo) ? 'the browser' : null;
}

const NAMES: Readonly<Record<string, string>> = {
  Escape: 'Esc',
  Delete: 'Del',
  Insert: 'Ins',
  PageUp: 'Page Up',
  PageDown: 'Page Down',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ContextMenu: 'Menu key',
};
const MAC_NAMES: Readonly<Record<string, string>> = {
  ...NAMES,
  Backspace: '⌫',
  Delete: '⌦',
  Enter: '↩',
  Tab: '⇥',
};

/** How a combination is written: Ctrl+Shift+G, or ⇧⌘G on a Mac. */
export function showCombo(combo: Combo, mac = isMac()): Shortcut {
  const { mod, alt, shift, key } = partsOf(combo);
  const name = (mac ? MAC_NAMES : NAMES)[key] ?? key;
  const text = mac
    ? `${alt ? '⌥' : ''}${shift ? '⇧' : ''}${mod ? '⌘' : ''}${name}`
    : `${mod ? 'Ctrl+' : ''}${alt ? 'Alt+' : ''}${shift ? 'Shift+' : ''}${name}`;
  const aria = [
    mod && (mac ? 'Meta' : 'Control'),
    alt && 'Alt',
    shift && 'Shift',
    key === '+' ? 'Plus' : key,
  ].filter((part) => part !== false);
  return { text, aria: aria.join('+') };
}
