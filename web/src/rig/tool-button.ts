// The buttons of the toolbar above the canvas.

import { setIcon, setLabel, type IconName } from '../ui/icons';
import { el } from '../ui/knob';

export interface ToolOptions {
  /** What it does, and its shortcut. */
  title: string;
  /** Shows the icon alone; `text` is then what assistive technology calls it. */
  iconOnly?: boolean;
}

export function toolButton(
  name: IconName,
  text: string,
  run: () => void,
  { title, iconOnly = false }: ToolOptions,
): HTMLButtonElement {
  const b = el('button', `btn btn--ghost${iconOnly ? ' btn--icon' : ''}`);
  b.type = 'button';
  if (iconOnly) setIcon(b, name, text);
  else setLabel(b, name, text);
  b.title = title;
  b.addEventListener('click', run);
  return b;
}
