// The tags of what is chosen in the library, to see, add and take away: of one asset, or of
// several at once.

import { icon } from '../ui/icons';
import { el } from '../ui/knob';
import type { Asset } from './library';
import { countTags, FAVOURITE, hasTag, tagKey, type TagChange } from './tags';

export interface ChipActions {
  /** Shows what else has the tag. */
  open?: () => void;
  remove?: { label: string; run: () => void };
}

/** A tag, with a button that takes it away. */
export function tagChip(text: string, { open, remove }: ChipActions): HTMLElement {
  const chip = el('span', 'tag');
  const name = open ? el('button', 'tag-name') : el('span', 'tag-name');
  name.textContent = text;
  if (open) {
    (name as HTMLButtonElement).type = 'button';
    name.title = 'Show everything with this tag';
    name.addEventListener('click', open);
  }
  chip.append(name);
  if (remove) {
    const b = el('button', 'tag-remove');
    b.type = 'button';
    b.title = remove.label;
    b.setAttribute('aria-label', remove.label);
    b.append(icon('close'));
    b.addEventListener('click', remove.run);
    chip.append(b);
  }
  return chip;
}

let editors = 0;

export class TagEditor {
  readonly element = el('div', 'assets-tags');
  private readonly chips = el('span', 'assets-tag-chips');
  private readonly input = el('input', 'assets-tag-input');
  private readonly known = el('datalist');
  /** What it is about, to notice when that is something else. */
  private about = '';

  constructor(
    private readonly on: { change: (change: TagChange) => void; open: (tag: string) => void },
  ) {
    const { element, chips, input, known } = this;
    element.setAttribute('role', 'group');
    element.setAttribute('aria-label', 'Tags');
    known.id = `known-tags-${++editors}`;
    input.setAttribute('list', known.id);
    input.type = 'text';
    input.placeholder = 'Add a tag';
    input.title = 'Enter adds it; several with commas between them';
    input.setAttribute('aria-label', 'Add a tag');
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      const add = input.value.split(',');
      input.value = '';
      if (add.some((t) => t.trim() !== '')) on.change({ add });
    });
    element.append(chips, input, known);
  }

  /** Shows the tags of `assets`; `all` has those to choose from. */
  show(assets: readonly Asset[], all: readonly Asset[]): void {
    const { chips, input, known, on } = this;
    const about = assets.map((a) => `${a.kind}:${a.id}`).join('\n');
    if (about !== this.about) input.value = '';
    this.about = about;

    const editable = assets.filter(hasOwnTags);
    input.hidden = editable.length === 0;
    // The star says that, where there is one.
    const shown = countTags(assets).filter(
      ({ tag }) => editable.length === 0 || tagKey(tag) !== tagKey(FAVOURITE),
    );
    const hadFocus = chips.contains(chips.ownerDocument.activeElement);
    chips.replaceChildren(
      ...shown.map(({ tag, count }) =>
        tagChip(count < assets.length ? `${tag} ${count}/${assets.length}` : tag, {
          open: () => {
            on.open(tag);
          },
          ...(editable.some((a) => hasTag(a, tag)) && {
            remove: {
              label: `Remove tag ${tag}`,
              run: () => {
                on.change({ remove: [tag] });
              },
            },
          }),
        }),
      ),
    );
    if (hadFocus) input.focus({ preventScroll: true });

    const offered = countTags(all).filter(({ tag }) => !editable.every((a) => hasTag(a, tag)));
    known.replaceChildren(...offered.map(({ tag }) => new Option('', tag)));
  }
}

/** Whether its tags are given here: a preset has its own, kept with it. */
export const hasOwnTags = ({ kind }: Pick<Asset, 'kind'>) => kind !== 'preset';
