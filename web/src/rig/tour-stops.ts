// The stops of the tour: what nobody would guess from looking at the canvas, and no more.

import { isHidden, type Catalogue, type Graph, type GraphNode } from '../graph';
import { canBypass } from './catalogue';
import { PLAYER } from './player';
import type { TourStop } from './tour';

/** What the tour needs to know of the rig. */
export interface TourScene {
  cat: Catalogue;
  graph: () => Graph;
  /** Frames the whole rig. */
  fit: () => void;
  /** Brings a node or a lane into view. */
  show: (id: string) => void;
  /** Whether a sample plays. */
  playing: () => boolean;
  /** The keys that group what is selected, if there are any. */
  groupKeys: () => string | undefined;
}

const find = (selector: string) => document.querySelector(selector);
const of = (attribute: string, id: string | undefined, part = '') =>
  id === undefined ? null : find(`[data-${attribute}="${CSS.escape(id)}"] ${part}`);

export function tourStops({ cat, graph, fit, show, playing, groupKeys }: TourScene): TourStop[] {
  const visible = () => Object.values(graph().nodes).filter((n) => !isHidden(graph(), n.id));
  const player = () => visible().find((n) => n.type === PLAYER)?.id;
  const isAmp = (n: GraphNode) => cat.get(n.type)?.category === 'amp';
  /** The amp, or else the first node with a light. */
  const lit = () => {
    const able = visible().filter((n) => {
      const def = cat.get(n.type);
      return def !== undefined && def.category !== 'analyzer' && canBypass(def);
    });
    return (able.find(isAmp) ?? able[0])?.id;
  };
  const cableIn = () => {
    const id = lit();
    return Object.values(graph().cables).find((c) => c.to.id === id)?.id;
  };
  const lane = () => Object.values(graph().lanes).find((l) => !isHidden(graph(), l.id))?.id;
  const goTo = (id: string | undefined) => {
    if (id !== undefined) show(id);
  };

  const lights = () => {
    const { nodes, lanes } = graph();
    return JSON.stringify([...Object.values(nodes), ...Object.values(lanes)].map((i) => i.bypass));
  };
  const folds = () => JSON.stringify(Object.values(graph().lanes).map((l) => l.collapsed));
  const count = () => Object.keys(graph().nodes).length;
  /** Whether something is no longer as it was at the start of the stop. */
  let before = '';
  const watch = (what: () => string) => ({
    remember: () => {
      before = what();
    },
    tried: () => what() !== before,
  });
  const light = watch(lights);
  const node = watch(() => String(count()));
  const group = watch(() => lights() + folds());

  const hasPlayer = player() !== undefined;
  const hasLane = () => lane() !== undefined;
  return [
    {
      title: 'This is your rig',
      text: 'Your guitar comes in at Input, goes through everything along the cables, and out at Output. See the main ideas in a minute, and try them as we go.',
      target: () => find('.rig-canvas'),
      arrive: fit,
    },
    {
      title: 'Hear it first',
      text: hasPlayer
        ? 'No guitar at hand? The Sample Player plays one for you. Press its round button, and let it run.'
        : 'ENGAGE starts the sound and connects your guitar.',
      target: () => (hasPlayer ? of('node', player(), '.rig-footswitch') : find('#start')),
      around: () => of('node', player()),
      arrive: () => {
        goTo(player());
      },
      tried: playing,
    },
    {
      title: 'The red light is a switch',
      text: 'Click it to bypass this node: the light goes out, and the sound passes by unchanged. Click again to bring it back. Every node has one in this corner.',
      target: () => of('node', lit(), '.rig-led'),
      around: () => of('node', lit()),
      arrive: () => {
        goTo(lit());
        light.remember();
      },
      tried: light.tried,
    },
    {
      title: 'Add anything, anywhere',
      text: 'Right-click a cable to put a pedal into it, or an empty spot to add one there. To connect things by hand, drag from jack to jack.',
      target: () => of('cable', cableIn(), '.rig-cable-core') ?? find('.rig-add'),
      arrive: () => {
        goTo(lit());
        node.remember();
      },
      tried: node.tried,
    },
    {
      title: 'Start from a great sound',
      text: 'PRESETS has whole rigs to listen to and make your own, and yours go there too. Try as many as you like: UNDO brings your rig back.',
      target: () => find('.rig-presets'),
      tried: () => find('#presets-panel:popover-open') !== null,
    },
    {
      title: 'Lanes: many nodes, one switch',
      get text() {
        const keys = groupKeys();
        const how = `Shift-drag over nodes${keys === undefined ? ', and' : ` and press ${keys}, or`} right-click (or hold) one.`;
        return hasLane()
          ? `The blue frame is a lane. Its light bypasses all of it, its arrow folds it up. To make one, ${how}`
          : `A lane holds part of a rig, with one light. + ADD has ready-made ones. For your own, ${how}`;
      },
      target: () => of('lane', lane(), '.rig-lane-head') ?? find('.rig-add'),
      arrive: () => {
        // All of it, as the arrow is at one end of its title bar and the light at the other.
        fit();
        group.remember();
      },
      tried: group.tried,
    },
    {
      title: 'Your turn',
      text: 'ENGAGE connects your guitar. Wear headphones: a microphone near speakers can howl. All of this is also in HELP, with this tour.',
      target: () => find('#start'),
      arrive: fit,
    },
  ];
}
