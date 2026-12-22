// A field for tags. What is typed becomes a tag with Enter or a comma, and Backspace in the empty
// field takes the last one back.

import { setIcon } from '../ui/icons';
import { el } from '../ui/knob';
import { cleanTags, sameName } from '../presets';

let lists = 0;

export class TagField {
  readonly element = el('div', 'text-input tag-field');
  readonly input = el('input', 'tag-field-input');
  /** Called when the user changes something. */
  onInput: () => void = () => undefined;
  private readonly known = el('datalist');
  private tags: string[] = [];

  constructor(private readonly placeholder: string) {
    const { element, input, known } = this;
    known.id = `known-tags-${++lists}`;
    input.type = 'text';
    input.setAttribute('list', known.id);
    input.setAttribute('aria-label', 'Tags');
    input.title = 'Enter or a comma after each tag';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.addEventListener('input', () => {
      const parts = input.value.split(',');
      const rest = parts.pop() ?? '';
      if (parts.length > 0) this.add(parts, rest);
      this.onInput();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && input.value.trim() !== '') this.add([input.value]);
      else if (e.key === 'Backspace' && input.value === '' && this.tags.length > 0) {
        this.set(this.tags.slice(0, -1));
      } else return;
      e.preventDefault();
      this.onInput();
    });
    // All of it is the field.
    element.addEventListener('click', (e) => {
      if (e.target === element) input.focus();
    });
    this.set([]);
  }

  /** The tags, with one that is not finished yet. */
  get value(): string[] {
    return cleanTags([...this.tags, this.input.value]);
  }

  set(tags: readonly string[]): void {
    const { element, input, known } = this;
    this.tags = cleanTags(tags);
    input.value = '';
    input.placeholder = tags.length === 0 ? this.placeholder : '';
    // The field itself stays where it is, and keeps the focus.
    for (const chip of element.querySelectorAll('.tag-chip')) chip.remove();
    if (input.parentElement !== element) element.append(input, known);
    input.before(...this.tags.map((tag) => this.chip(tag)));
  }

  /** Offers these while a tag is typed. */
  suggest(tags: readonly string[]): void {
    this.known.replaceChildren(...tags.map((t) => new Option(t, t)));
  }

  private add(tags: readonly string[], rest = ''): void {
    this.set([...this.tags, ...tags]);
    this.input.value = rest.trimStart();
    this.input.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  private chip(tag: string): HTMLElement {
    const chip = el('span', 'tag-chip');
    const remove = el('button', 'tag-chip-remove');
    remove.type = 'button';
    // With the keyboard, Backspace does it.
    remove.tabIndex = -1;
    setIcon(remove, 'close', `Remove tag ${tag}`);
    remove.addEventListener('click', () => {
      const { value } = this.input;
      this.set(this.tags.filter((t) => !sameName(t, tag)));
      this.input.value = value;
      this.input.focus();
      this.onInput();
    });
    chip.append(tag, remove);
    return chip;
  }
}
