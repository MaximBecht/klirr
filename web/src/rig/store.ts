// The rig as it was left, kept in the window's storage between visits.

import { graphFromDocument, graphToDocument, type Catalogue, type Graph } from '../graph';

const KEY = 'klirr.rig.v1';

/** The stored rig; null if there is none (or nothing usable is left of it). */
export function loadRig(
  storage: Pick<Storage, 'getItem'> | undefined,
  cat: Catalogue,
): Graph | null {
  try {
    const text = storage?.getItem(KEY);
    if (!text) return null;
    const g = graphFromDocument(JSON.parse(text), cat);
    return Object.keys(g.nodes).length > 0 ? g : null;
  } catch {
    return null;
  }
}

export function saveRig(storage: Pick<Storage, 'setItem'> | undefined, g: Graph): void {
  try {
    storage?.setItem(KEY, JSON.stringify(graphToDocument(g)));
  } catch {
    // Storage full or disabled (private mode): the rig just is not remembered.
  }
}
