// Events that one part of Studio sends to the others through the page.

// A scenario was activated. The canvas stays on screen while a scenario is
// activated from a sheet, and listens to draw the one now active.
export const SCENARIO_ACTIVATED = 'fluxrig:scenario-activated';

// A version of a scenario was filed in the store. The list of scenarios reads
// the store again.
export const SCENARIO_SAVED = 'fluxrig:scenario-saved';

// A version of a spec was filed in the store. The lists of specs read the
// store again.
export const SPEC_SAVED = 'fluxrig:spec-saved';
