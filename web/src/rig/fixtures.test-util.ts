// A rig for tests of the editor.

import { connect, randomId, type Catalogue, type Graph } from '../graph';
import { defaultRig } from './catalogue';

/** The default rig without its sample player: a chain of what every guitar goes through. */
export function ampRig(cat: Catalogue, params: readonly number[]): Graph {
  const g = defaultRig(cat, params);
  const nodes = Object.fromEntries(Object.entries(g.nodes).filter(([id]) => id !== 'player'));
  const past = connect(
    { ...g, nodes, cables: {} },
    cat,
    randomId,
    { id: 'input', port: 'out' },
    { id: 'gate', port: 'in' },
  );
  if (!past.ok) throw new Error(past.reason);
  const others = Object.entries(g.cables).filter(
    ([, c]) => c.from.id !== 'player' && c.to.id !== 'player',
  );
  return { ...past.graph, cables: { ...past.graph.cables, ...Object.fromEntries(others) } };
}
