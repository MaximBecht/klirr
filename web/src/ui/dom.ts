// What an event is about, for code that also runs in the windows of the panels: every window has
// its own `Element`, and in some browsers `instanceof` is wrong about one from another window.

export function isNode(target: EventTarget | null): target is Node {
  return target !== null && 'nodeType' in target;
}

export function isElement(target: EventTarget | null): target is Element {
  return isNode(target) && target.nodeType === 1;
}

/** Whether it is something to type into or choose from, which has keys of its own. */
export function isField(target: EventTarget | null): target is HTMLElement {
  return isElement(target) && target.matches('input, textarea, select');
}

/** Whether it is in a panel with keys of its own, beside the rig or in another window. */
export function hasOwnKeys(target: EventTarget | null): boolean {
  return (
    isElement(target) &&
    target.closest(
      ':is([data-panel="library"], [data-panel="tuner"], [data-panel="metronome"])',
    ) !== null
  );
}
