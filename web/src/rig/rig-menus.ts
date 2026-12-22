// What is in the menus above the rig.

import { deleteKey, withCtrl } from '../ui/keys';
import type { IconName } from '../ui/icons';
import type { ContextEntry } from './context-menu';
import type { RigEditor } from './editor';
import type { BarMenu } from './menu-bar';

export interface PanelEntry {
  icon: IconName;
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

export function rigMenus(editor: RigEditor, on: RigMenuActions): BarMenu[] {
  return [
    {
      name: 'Rig',
      groups: () => [
        [{ icon: 'presets', name: 'Presets…', run: on.showPresets }],
        [
          { icon: 'add', name: 'Add…', run: on.add },
          { icon: 'tidy', name: 'Tidy up', run: on.tidy },
        ],
      ],
    },
    { name: 'Edit', groups: () => editGroups(editor) },
    {
      name: 'View',
      groups: () => [
        on.panels.map(({ icon, name, isShown, toggle }) => ({
          icon,
          name,
          checked: isShown(),
          run: toggle,
        })),
        [
          {
            icon: 'add',
            name: 'Zoom in',
            run: () => {
              on.zoom('in');
            },
          },
          {
            icon: 'remove',
            name: 'Zoom out',
            run: () => {
              on.zoom('out');
            },
          },
          { icon: 'fit', name: 'Fit the rig', run: on.fit },
        ],
      ],
    },
  ];
}

function editGroups(editor: RigEditor): ContextEntry[][] {
  const { graph, selection, selectedItems: items } = editor;
  const nothing = items.length === 0;
  return [
    [
      {
        icon: 'undo',
        name: 'Undo',
        keys: withCtrl('Z'),
        disabled: !editor.canUndo,
        run: () => {
          editor.undo();
        },
      },
      {
        icon: 'redo',
        name: 'Redo',
        keys: withCtrl('Y'),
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
        keys: withCtrl('A'),
        disabled: Object.keys(graph.nodes).length === 0 && Object.keys(graph.lanes).length === 0,
        run: () => {
          editor.selectAll();
        },
      },
      {
        icon: 'duplicate',
        name: 'Duplicate',
        disabled: nothing,
        run: () => {
          editor.duplicate();
        },
      },
      {
        icon: 'trash',
        name: 'Delete',
        keys: deleteKey(),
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
        keys: withCtrl('G'),
        disabled: nothing,
        run: () => {
          editor.group();
        },
      },
      {
        icon: 'ungroup',
        name: 'Ungroup',
        keys: withCtrl('G', true),
        disabled: !items.some((id) => graph.lanes[id]),
        run: () => {
          editor.ungroup();
        },
      },
    ],
  ];
}
