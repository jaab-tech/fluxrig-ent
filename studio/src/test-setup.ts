import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// Vitest has no globals here, so the library cannot register its own cleanup.
// The layout choices Studio keeps in this browser are cleared too, so one
// test does not start where another left the screen.
afterEach(() => {
  cleanup();
  try {
    window.localStorage.clear();
  } catch {
    // No storage to clear.
  }
});

// jsdom has no matchMedia, which uPlot reads when it loads. A page that prefers
// no colour scheme is the closest stand-in; a test that cares stubs its own.
if (typeof window.matchMedia !== 'function') {
  window.matchMedia = (query: string) =>
    ({ matches: false, media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false }) as MediaQueryList;
}
