// The rig as it was left, and what its nodes' settings need, kept in the window's storage
// between visits.

import { graphFromDocument, graphToDocument, type Catalogue, type Graph } from '../graph';

const KEY = 'klirr.rig.v1';
const INTERFACE_KEY = 'klirr.interface-dbu';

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

/** The input level (dBu) the user's audio interface clips at; null if they have not said. */
export function loadInterfaceDbu(storage: Pick<Storage, 'getItem'> | undefined): number | null {
  try {
    const dbu = parseFloat(storage?.getItem(INTERFACE_KEY) ?? '');
    return Number.isFinite(dbu) ? dbu : null;
  } catch {
    return null;
  }
}

export function saveInterfaceDbu(storage: Storage | undefined, dbu: number | null): void {
  try {
    if (dbu === null) storage?.removeItem(INTERFACE_KEY);
    else storage?.setItem(INTERFACE_KEY, String(dbu));
  } catch {
    // As above.
  }
}
