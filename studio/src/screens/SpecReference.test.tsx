import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SpecReference } from './SpecReference';

afterEach(() => {
  vi.unstubAllGlobals();
});

function show(gear: string) {
  return render(
    <MemoryRouter initialEntries={[`/spec/${gear}`]}>
      <Routes>
        <Route path="/spec/:gear" element={<SpecReference />} />
        <Route path="/topology" element={<p>topology</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('SpecReference', () => {
  it('shows the reference the Mixer renders, in a frame with no scripts', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } })));
    show('decode-east');
    const frame = await screen.findByTitle('Protocol reference of decode-east');
    expect(frame.getAttribute('src')).toBe('/api/v1/scenario/active/gears/decode-east/spec/doc');
    // Scripts only: the tabs and the theme of the document work, and with no
    // allow-same-origin the frame has an opaque origin, so it cannot use the
    // session. No forms, no popups, no navigation of this page.
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(screen.getByRole('link', { name: 'Topology' })).toBeTruthy();
  });

  it('says why when the spec cannot be shown, and shows no frame', async () => {
    vi.stubGlobal('fetch', () =>
      Promise.resolve(new Response('the spec "specs/switch_v87.yaml" is not a file where the Mixer runs: it may exist only on the Rack.', { status: 404 })),
    );
    show('decode-west');
    expect((await screen.findByRole('alert')).textContent).toContain('may exist only on the Rack');
    expect(screen.queryByTitle(/Protocol reference of/)).toBeNull();
  });
});
