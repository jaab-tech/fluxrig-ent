import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { ThemeProvider } from '../theme/ThemeProvider';
import { ThemeToggle } from '../theme/ThemeToggle';
import { Logo } from './Logo';

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

describe('Logo', () => {
  it('is an image named fluxrig, with the variant of the theme in use', async () => {
    const user = userEvent.setup();
    render(
      <ThemeProvider>
        <ThemeToggle />
        <Logo />
      </ThemeProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Light' }));
    const light = screen.getByRole('img', { name: 'fluxrig' }).getAttribute('src');
    await user.click(screen.getByRole('button', { name: 'Dark' }));
    const dark = screen.getByRole('img', { name: 'fluxrig' }).getAttribute('src');
    expect(light).toBeTruthy();
    expect(dark).toBeTruthy();
    expect(dark).not.toBe(light);
  });
});
