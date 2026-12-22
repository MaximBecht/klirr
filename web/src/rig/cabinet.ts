// The cabinet nodes of the rig: the menu on their faces, with the built-in cabinets and the
// impulse responses in the library.

import { soundKey, type SoundFile } from '../assets/sounds';
import type { Graph, GraphNode } from '../graph';
import { CABINET_CUSTOM, CABINET_NAMES } from '../params';
import { el } from '../ui/knob';
import { CAB, fileNameOf, irOf } from './catalogue';
import { lostOption } from './player';

/** The value of the entry that asks for a file: no key, no number. */
const ADD_FILE = 'add';

export interface CabinetHandlers {
  /** One of the built-in cabinets was chosen, by its number, or an impulse response. */
  choose: (node: string, cabinet: number | SoundFile) => void;
  /** Asks for a file to play. */
  open: (node: string) => void;
}

export class Cabinets {
  /** By node. They stay while the node does, also when its lane is closed. */
  private readonly menus = new Map<string, HTMLSelectElement>();
  private irs: readonly SoundFile[] = [];

  constructor(private readonly handlers: CabinetHandlers) {}

  /** The menu for the face of a cabinet; null for any other node. */
  view(node: GraphNode): HTMLSelectElement | null {
    if (node.type !== CAB) return null;
    const known = this.menus.get(node.id);
    if (known) return known;
    const menu = el('select', 'device-select rig-select');
    menu.setAttribute('aria-label', 'Cabinet');
    // What it shows, for when "Add a file…" is chosen but no file.
    menu.addEventListener('change', () => {
      const { value } = menu;
      if (value === ADD_FILE) {
        menu.value = menu.dataset.shown ?? '';
        this.handlers.open(node.id);
        return;
      }
      const ir = this.irs.find((f) => soundKey(f) === value);
      this.handlers.choose(node.id, ir ?? Number(value));
    });
    this.menus.set(node.id, menu);
    this.offer(menu);
    this.show(menu, node);
    return menu;
  }

  /** Has these impulse responses to choose from, in the rig `g`. */
  setIrs(irs: readonly SoundFile[], g: Graph): void {
    this.irs = irs;
    for (const menu of this.menus.values()) this.offer(menu);
    this.update(g);
  }

  /** Forgets nodes that are gone, and shows what the others play. */
  update(g: Graph): void {
    for (const [id, menu] of this.menus) {
      const node = g.nodes[id];
      if (node?.type === CAB) this.show(menu, node);
      else this.menus.delete(id);
    }
  }

  private offer(menu: HTMLSelectElement): void {
    const options: HTMLElement[] = CABINET_NAMES.slice(0, CABINET_CUSTOM).map(
      (name, i) => new Option(name, String(i)),
    );
    if (this.irs.length > 0) {
      const group = el('optgroup');
      group.label = 'Impulse responses';
      group.append(...this.irs.map((f) => new Option(f.name, soundKey(f))));
      options.push(group);
    }
    menu.replaceChildren(...options, new Option('Add a file…', ADD_FILE));
    delete menu.dataset.shown;
  }

  private show(menu: HTMLSelectElement, node: GraphNode): void {
    const value = irOf(node) ?? String(node.params.cabinet);
    if (menu.dataset.shown === value) return;
    menu.querySelector('option[data-lost]')?.remove();
    menu.value = value;
    const isLost = menu.selectedIndex < 0;
    if (isLost) {
      const lost = lostOption(value, fileNameOf(node));
      lost.dataset.lost = '';
      menu.prepend(lost);
      menu.value = value;
    }
    menu.classList.toggle('is-lost', isLost);
    menu.title = menu.selectedOptions[0]?.text ?? '';
    menu.dataset.shown = value;
  }
}
