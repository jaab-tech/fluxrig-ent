import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ThemeProvider } from './ThemeProvider';
import { ThemeToggle } from './ThemeToggle';

// A system that prefers dark or light, and can change its mind.
function system(dark: boolean) {
  const listeners = new Set<() => void>();
  const state = { dark };
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return state.dark;
    },
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  }));
  return {
    set(next: boolean) {
      state.dark = next;
      listeners.forEach((fn) => fn());
    },
  };
}

const theme = () => document.documentElement.getAttribute('data-theme');

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('theme', () => {
  it('follows the system until the operator chooses, and again when they go back', async () => {
    const os = system(true);
    const user = userEvent.setup();
    render(
      <ThemeProvider>
        <ThemeToggle />
      </ThemeProvider>,
    );
    expect(theme()).toBe('dark');
    expect(screen.getByRole('button', { name: 'System' }).getAttribute('aria-pressed')).toBe('true');

    await user.click(screen.getByRole('button', { name: 'Light' }));
    expect(theme()).toBe('light');
    expect(window.localStorage.getItem('fluxrig-studio-theme')).toBe('light');

    // A choice is not moved by the system.
    os.set(true);
    expect(theme()).toBe('light');

    await user.click(screen.getByRole('button', { name: 'System' }));
    expect(window.localStorage.getItem('fluxrig-studio-theme')).toBeNull();
    expect(theme()).toBe('dark');
    os.set(false);
    await vi.waitFor(() => expect(theme()).toBe('light'));
  });

  it('remembers the choice for the next visit', () => {
    system(false);
    window.localStorage.setItem('fluxrig-studio-theme', 'dark');
    render(
      <ThemeProvider>
        <ThemeToggle />
      </ThemeProvider>,
    );
    expect(theme()).toBe('dark');
    expect(screen.getByRole('button', { name: 'Dark' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('works when the browser keeps no storage', async () => {
    system(false);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const user = userEvent.setup();
    render(
      <ThemeProvider>
        <ThemeToggle />
      </ThemeProvider>,
    );
    expect(theme()).toBe('light');
    await user.click(screen.getByRole('button', { name: 'Dark' }));
    expect(theme()).toBe('dark');
    vi.restoreAllMocks();
  });
});
