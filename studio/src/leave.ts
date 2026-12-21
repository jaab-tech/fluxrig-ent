// Unsaved changes anywhere in Studio. An editor holds them while it has
// some; whatever closes it without a link (the Close of a sheet, Escape) asks
// through mayLeave first.

export const LEAVE = 'The changes are not saved. Leave them?';

let unsaved = 0;

// holdUnsaved marks that an editor has changes, until the function it returns
// is called.
export function holdUnsaved(): () => void {
  unsaved += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    unsaved -= 1;
  };
}

// mayLeave answers whether the changes may be thrown away: yes when there are
// none, or when the operator says so.
export function mayLeave(): boolean {
  return unsaved === 0 || window.confirm(LEAVE);
}
