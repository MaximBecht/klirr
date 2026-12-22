// What the menu of a right click offers for the nodes and lanes that are selected. What makes
// no sense for them is left out; what has nothing to do just now is greyed.

import type { Lane } from '../graph';
import type { CommandId } from '../ui/commands';
import { showCombo, type Shortcut } from '../ui/keys';
import { nameOf } from './catalogue';
import type { ContextEntry } from './context-menu';
import type { RigEditor } from './editor';
import type { LaneLibrary } from './inspector';

export interface ItemActions {
  /** Puts what is selected on the clipboard; whether there was something. */
  copy: () => boolean;
  /** Keeps a lane in the library. */
  save: (lane: Lane) => void;
  /** Lets taps add to what is selected. */
  selectMore: () => void;
  /** Asks for a lane's name. */
  rename: (lane: Lane) => void;
}

/** What the keys of a command are now, if it has any. */
export type KeysOf = (id: CommandId) => Shortcut | undefined;

export interface ItemMenu {
  /** What it is for, for assistive technology. */
  label: string;
  /** With a line between the groups. */
  groups: ContextEntry[][];
}

export function itemMenu(
  editor: RigEditor,
  library: LaneLibrary,
  keysOf: KeysOf,
  on: ItemActions,
): ItemMenu {
  const { graph: g, selectedItems: items } = editor;
  const [id, ...more] = items;
  const only = id !== undefined && more.length === 0 ? id : '';
  const lane = g.lanes[only];
  const node = g.nodes[only];
  const own = node ? forNode(editor, only) : lane ? forLane(editor, library, on, lane) : [];
  const name = node ? nameOf(editor.cat, node) : lane ? `Lane ${lane.name}` : null;
  return {
    label: name ?? `${items.length} selected`,
    groups: [
      [...switchEntry(editor, items), ...own],
      [
        {
          icon: 'duplicate',
          name: 'Duplicate',
          keys: () => keysOf('duplicate'),
          run: () => {
            editor.duplicate();
          },
        },
        { icon: 'copy', name: 'Copy', keys: () => showCombo('Mod+C'), run: on.copy },
        {
          icon: 'cut',
          name: 'Cut',
          keys: () => showCombo('Mod+X'),
          run: () => {
            if (on.copy()) editor.removeSelected();
          },
        },
      ],
      [
        lane ? ungroupEntry(editor, keysOf) : groupEntry(editor, keysOf),
        {
          icon: 'select',
          name: 'Select more',
          keys: () => ({ text: 'Shift-click' }),
          run: on.selectMore,
        },
      ],
      [
        {
          icon: 'trash',
          name: 'Delete',
          keys: () => keysOf('delete'),
          danger: true,
          run: () => {
            editor.removeSelected();
          },
        },
      ],
    ],
  };
}

/** The light: of all of them that have one. */
function switchEntry(editor: RigEditor, items: readonly string[]): ContextEntry[] {
  const { ids, freezes } = editor.switchable(items);
  if (ids.length === 0) return [];
  const isOn = ids.some((id) => !editor.isBypassed(id));
  const name = freezes ? (isOn ? 'Freeze' : 'Unfreeze') : isOn ? 'Bypass' : 'Switch on';
  return [
    {
      icon: freezes ? 'freeze' : 'bypass',
      name: items.length > 1 ? `${name} all` : name,
      run: () => {
        editor.setBypassed(ids, isOn);
      },
    },
  ];
}

function forNode(editor: RigEditor, id: string): ContextEntry[] {
  const reset: ContextEntry = {
    icon: 'reset',
    name: 'Reset knobs',
    disabled: !editor.canResetKnobs(id),
    run: () => {
      editor.resetKnobs(id);
    },
  };
  const unplug: ContextEntry = {
    icon: 'unplug',
    name: 'Unplug',
    disabled: editor.cablesOf(id).length === 0,
    run: () => {
      editor.unplug(id);
    },
  };
  return editor.knobsOf(id).length > 0 ? [reset, unplug] : [unplug];
}

function forLane(
  editor: RigEditor,
  library: LaneLibrary,
  on: ItemActions,
  lane: Lane,
): ContextEntry[] {
  return [
    {
      icon: lane.collapsed ? 'unfold' : 'fold',
      name: lane.collapsed ? 'Unfold' : 'Fold up',
      run: () => {
        editor.toggleLane(lane.id);
      },
    },
    {
      icon: 'rename',
      name: 'Rename…',
      run: () => {
        on.rename(lane);
      },
    },
    {
      icon: 'save',
      name: library.has(lane.name) ? 'Update saved lane' : 'Save lane',
      run: () => {
        on.save(lane);
      },
    },
  ];
}

function groupEntry(editor: RigEditor, keysOf: KeysOf): ContextEntry {
  return {
    icon: 'group',
    name: 'Group into a lane',
    keys: () => keysOf('group'),
    run: () => {
      editor.group();
    },
  };
}

function ungroupEntry(editor: RigEditor, keysOf: KeysOf): ContextEntry {
  return {
    icon: 'ungroup',
    name: 'Ungroup',
    keys: () => keysOf('ungroup'),
    run: () => {
      editor.ungroup();
    },
  };
}
