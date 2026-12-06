// The bar under the canvas: what is selected, its model and settings, exact values.

import { activeParams, endInfo, type End, type Graph, type GraphNode } from '../graph';
import { el } from '../ui/knob';
import { canBypass, lookOf, MIX_INPUTS } from './catalogue';
import type { RigEditor } from './editor';

/** How far a duplicate lands from its original. */
const DUPLICATE_OFFSET = 48;

/** Node categories, in menu order. */
export const CATEGORY_NAMES = {
  pedal: 'Pedal',
  amp: 'Amp',
  cab: 'Cabinet',
  utility: 'Utility',
  input: 'Input',
  output: 'Output',
} as const;

export class Inspector {
  readonly element = el('div', 'rig-inspector');
  /** What the bar was built for; it is rebuilt when this changes. */
  private built = '';
  /** Brings the fields up to date with the node. */
  private refresh: ((n: GraphNode) => void)[] = [];

  constructor(private readonly editor: RigEditor) {
    this.element.setAttribute('role', 'group');
    this.element.setAttribute('aria-label', 'Selection');
    this.render();
  }

  render(): void {
    const { graph: g, selection } = this.editor;
    const only = selection.nodes.size === 1 ? g.nodes[[...selection.nodes][0] ?? ''] : undefined;
    const key = only
      ? JSON.stringify([only.id, only.type, only.config])
      : JSON.stringify([selection.nodes.size, selection.cable]);
    if (key !== this.built) {
      this.built = key;
      this.refresh = [];
      this.element.replaceChildren(...this.build(g, only));
    }
    if (only) for (const f of this.refresh) f(only);
  }

  private build(g: Graph, only: GraphNode | undefined): HTMLElement[] {
    const { nodes, cable } = this.editor.selection;
    if (only) return this.forNode(only);
    if (cable !== null) return this.forCable(g, cable);
    if (nodes.size > 1) return [title(`${nodes.size} nodes`, 'Selected'), this.actions()];
    return [hint('Select a node or a cable to see its settings.')];
  }

  private forNode(n: GraphNode): HTMLElement[] {
    const { cat } = this.editor;
    const def = cat.get(n.type);
    if (!def) return [title(n.type, 'Not available here'), this.actions()];
    const out = [title(def.label, CATEGORY_NAMES[def.category])];
    const models = cat.inCategory(def.category);
    if (models.length > 1) {
      const menu = select(
        models.map((m) => [m.key, m.label]),
        def.key,
        (type) => {
          this.editor.switchType(n.id, type);
        },
      );
      out.push(field('Model', menu));
    }
    if ('inputs' in def.defaultConfig) {
      const counts = Array.from({ length: MIX_INPUTS.max - MIX_INPUTS.min + 1 }, (_, i) =>
        String(MIX_INPUTS.min + i),
      );
      const menu = select(
        counts.map((c) => [c, c]),
        String(n.config.inputs),
        (v) => {
          this.editor.setConfig(n.id, 'inputs', Number(v));
        },
      );
      out.push(field('Inputs', menu));
    }
    for (const p of activeParams(def, n.config)) {
      const look = lookOf(def.key, p);
      if (look.kind !== 'knob') continue;
      // In the units the knob shows.
      const scale = look.scale ?? 1;
      const shown = (node: GraphNode) => rounded((node.params[p.name] ?? p.default) * scale);
      const input = el('input', 'text-input rig-number');
      input.type = 'number';
      input.min = String(p.min * scale);
      input.max = String(p.max * scale);
      input.step = 'any';
      input.addEventListener('change', () => {
        // An empty or unreadable field goes back to the value the node has.
        if (Number.isFinite(input.valueAsNumber)) {
          this.editor.setParam(n.id, p.name, input.valueAsNumber / scale);
          this.editor.seal();
        }
        const now = this.editor.graph.nodes[n.id];
        if (now) input.value = shown(now);
      });
      this.refresh.push((node) => {
        if (document.activeElement !== input) input.value = shown(node);
      });
      out.push(field(p.unit ? `${p.label} (${p.unit})` : p.label, input));
    }
    const actions = this.actions();
    if (canBypass(def)) {
      const b = button('BYPASS', () => {
        this.editor.toggleBypass(n.id);
      });
      this.refresh.push((node) => {
        b.setAttribute('aria-pressed', String(node.bypass));
        b.classList.toggle('active', node.bypass);
      });
      actions.prepend(b);
    }
    return [...out, actions];
  }

  private forCable(g: Graph, id: string): HTMLElement[] {
    const c = g.cables[id];
    if (!c) return [];
    const { cat } = this.editor;
    const name = (end: End) => {
      const n = g.nodes[end.id];
      const jack = endInfo(g, cat, end)?.label ?? end.port;
      return `${(n && cat.get(n.type)?.label) ?? end.id} ${jack}`;
    };
    const actions = el('div', 'rig-actions');
    actions.append(
      button('UNPLUG', () => {
        this.editor.disconnect(id);
      }),
    );
    return [
      title('Cable', `${name(c.from)} → ${name(c.to)}`),
      hint('ADD puts a node into this cable.'),
      actions,
    ];
  }

  /** What can be done with the selected nodes. */
  private actions(): HTMLElement {
    const actions = el('div', 'rig-actions');
    actions.append(
      button('DUPLICATE', () => {
        this.duplicate();
      }),
      button('DELETE', () => {
        this.editor.removeSelected();
      }),
    );
    return actions;
  }

  private duplicate(): void {
    const { graph: g, selection } = this.editor;
    const nodes = Object.values(g.nodes).filter((n) => selection.nodes.has(n.id));
    const text = this.editor.copy();
    if (text === null) return;
    this.editor.paste(text, {
      x: Math.min(...nodes.map((n) => n.x)) + DUPLICATE_OFFSET,
      y: Math.min(...nodes.map((n) => n.y)) + DUPLICATE_OFFSET,
    });
  }
}

function rounded(v: number): string {
  return String(Math.round(v * 100) / 100);
}

function title(name: string, detail: string): HTMLElement {
  const e = el('div', 'rig-selected');
  const strong = el('strong');
  strong.textContent = name;
  const small = el('span');
  small.textContent = detail;
  e.append(strong, small);
  return e;
}

function hint(text: string): HTMLElement {
  const e = el('p', 'rig-hint');
  e.textContent = text;
  return e;
}

function field(label: string, control: HTMLElement): HTMLElement {
  const e = el('label', 'rig-field');
  const span = el('span');
  span.textContent = label;
  e.append(span, control);
  return e;
}

function select(
  options: readonly (readonly [string, string])[],
  selected: string,
  onChange: (value: string) => void,
): HTMLSelectElement {
  const e = el('select', 'device-select rig-select');
  for (const [value, text] of options) e.append(new Option(text, value));
  e.value = selected;
  e.addEventListener('change', () => {
    onChange(e.value);
  });
  return e;
}

export function button(text: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', 'btn btn--ghost');
  b.type = 'button';
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}
