import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as HealthModule from '../health/health';
import type { Health } from '../health/health';
import { STUDIO_VERSION_META, VERSION_META } from '../health/health';
import { BuildVersion } from './BuildVersion';

let health: Health | null = null;
vi.mock('../health/health', async (importOriginal) => ({
  ...(await importOriginal<typeof HealthModule>()),
  useHealth: () => health,
}));

const meta = (name: string, content: string) => {
  const el = document.createElement('meta');
  el.name = name;
  el.content = content;
  document.head.append(el);
};

const PAGE = 'v0.19.1+f14d7019b9213f8acddcaf9c8c43ad313da6cbea+ent.f126f8688187b9eb4e17c8a41427c2a769edd468';

afterEach(() => {
  cleanup();
  document.head.querySelectorAll('meta').forEach((m) => m.remove());
  health = null;
});

describe('BuildVersion', () => {
  it('names the release of Studio and the release of fluxrig the Mixer runs', () => {
    meta(VERSION_META, PAGE);
    meta(STUDIO_VERSION_META, 'v0.3.1');
    health = { version: 'v0.19.1+f14d701+ent.f126f86' };
    render(<BuildVersion />);
    const el = screen.getByLabelText('Versions');
    expect(el).toHaveTextContent('v0.3.1 · fluxrig v0.19.1');
    expect(el.title).toContain('Studio: v0.3.1 (fluxrig-ent f126f86)');
    expect(el.title).toContain('fluxrig on the Mixer: v0.19.1+f14d701+ent.f126f86');
  });

  it('names Studio by its commit when the build did not stamp its release', () => {
    meta(VERSION_META, PAGE);
    render(<BuildVersion />);
    expect(screen.getByLabelText('Versions')).toHaveTextContent('build f126f86 · fluxrig v0.19.1');
  });

  it('takes the version of fluxrig from the Mixer that answers, not from the page', () => {
    meta(VERSION_META, PAGE);
    meta(STUDIO_VERSION_META, 'v0.3.1');
    health = { version: 'v0.20.0+aaaaaaa+ent.bbbbbbb' };
    render(<BuildVersion />);
    const el = screen.getByLabelText('Versions');
    expect(el).toHaveTextContent('fluxrig v0.20.0');
    expect(el.title).toContain(`This page was served by: ${PAGE}`);
  });

  it('shows nothing on a page that carries no version', () => {
    const { container } = render(<BuildVersion />);
    expect(container).toBeEmptyDOMElement();
  });
});
