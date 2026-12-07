// Whether the rig canvas replaces the amp's knobs. It is off, and nothing links to it, until
// it is tested well and complete enough to be the normal view.

type Reader = Pick<Storage, 'getItem'>;

/**
 * On with `?rig` in the address, or (for the desktop app, which has no address bar) with
 * `klirr.rig-canvas` set to `on` in the window's storage. `?rig=off` wins over the storage.
 */
export function rigEnabled(search: string, storage: Reader | undefined): boolean {
  const asked = new URLSearchParams(search).get('rig');
  if (asked !== null) return asked !== 'off';
  try {
    return storage?.getItem('klirr.rig-canvas') === 'on';
  } catch {
    return false;
  }
}
