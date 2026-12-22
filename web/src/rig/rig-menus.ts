// What is in the menus above the rig.

import type { CommandId } from '../ui/commands';
import type { IconName } from '../ui/icons';
import type { ContextEntry } from './context-menu';
import type { RigEditor } from './editor';
import type { KeysOf } from './item-menu';
import type { BarMenu } from './menu-bar';

export interface PanelEntry {
  id: CommandId & IconName;
  name: string;
  isShown: () => boolean;
  toggle: () => void;
}

export interface RigMenuActions {
  showPresets: () => void;
  add: () => void;
  tidy: () => void;
  zoom: (by: 'in' | 'out') => void;
  fit: () => void;
  panels: readonly PanelEntry[];
}

export function rigMenus(editor: RigEditor, keysOf: KeysOf, on: RigMenuActions): BarMenu[] {
  /** The keys of a command, as they are when the menu shows them. */
  const keys = (id: CommandId) => () => keysOf(id);
  return [
    {
      name: 'Rig',
      groups: () => [
        [{ icon: 'presets', name: 'Presets…', keys: keys('presets'), run: on.showPresets }],
        [
          { icon: 'add', name: 'Add…', keys: keys('add'), run: on.add },
          { icon: 'tidy', name: 'Tidy up', keys: keys('tidy'), run: on.tidy },
        ],
      ],
    },
    { name: 'Edit', groups: () => editGroups(editor, keys) },
    {
      name: 'View',
      groups: () => [
        on.panels.map(({ id, name, isShown, toggle }) => ({
          icon: id,
          name,
          keys: keys(id),
          checked: isShown(),
          run: toggle,
        })),
        [
          {
            icon: 'add',
            name: 'Zoom in',
            keys: keys('zoomIn'),
            run: () => {
              on.zoom('in');
            },
          },
          {
            icon: 'remove',
            name: 'Zoom out',
            keys: keys('zoomOut'),
            run: () => {
              on.zoom('out');
            },
          },
          { icon: 'fit', name: 'Fit the rig', keys: keys('fit'), run: on.fit },
        ],
      ],
    },
  ];
}

function editGroups(
  editor: RigEditor,
  keys: (id: CommandId) => () => ReturnType<KeysOf>,
): ContextEntry[][] {
  const { graph, selection, selectedItems: items } = editor;
  const nothing = items.length === 0;
  return [
    [
      {
        icon: 'undo',
        name: 'Undo',
        keys: keys('undo'),
        disabled: !editor.canUndo,
        run: () => {
          editor.undo();
        },
      },
      {
        icon: 'redo',
        name: 'Redo',
        keys: keys('redo'),
        disabled: !editor.canRedo,
        run: () => {
          editor.redo();
        },
      },
    ],
    [
      {
        icon: 'select',
        name: 'Select all',
        keys: keys('selectAll'),
        disabled: Object.keys(graph.nodes).length === 0 && Object.keys(graph.lanes).length === 0,
        run: () => {
          editor.selectAll();
        },
      },
      {
        icon: 'duplicate',
        name: 'Duplicate',
        keys: keys('duplicate'),
        disabled: nothing,
        run: () => {
          editor.duplicate();
        },
      },
      {
        icon: 'trash',
        name: 'Delete',
        keys: keys('delete'),
        danger: true,
        // A cable can be selected, too.
        disabled: nothing && selection.cable === null,
        run: () => {
          editor.removeSelected();
        },
      },
    ],
    [
      {
        icon: 'group',
        name: 'Group into a lane',
        keys: keys('group'),
        disabled: nothing,
        run: () => {
          editor.group();
        },
      },
      {
        icon: 'ungroup',
        name: 'Ungroup',
        keys: keys('ungroup'),
        disabled: !items.some((id) => graph.lanes[id]),
        run: () => {
          editor.ungroup();
        },
      },
    ],
  ];
}
