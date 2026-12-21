import { describe, expect, it } from 'vitest';

import { pageVersion, release, skew, VERSION_META } from './health';

describe('version skew', () => {
  it('reads the release of a version without its build metadata', () => {
    expect(release('v0.19.0-dev+4e14e24+ent.f11134e+showcase.bde3c11')).toBe('v0.19.0-dev');
    expect(release('v0.18.0')).toBe('v0.18.0');
  });

  it('reads the version of the page from its meta element', () => {
    const doc = document.implementation.createHTMLDocument('');
    expect(pageVersion(doc)).toBeNull();
    const meta = doc.createElement('meta');
    meta.name = VERSION_META;
    meta.content = 'v0.18.0';
    doc.head.append(meta);
    expect(pageVersion(doc)).toBe('v0.18.0');
  });

  it('reports the version of the Mixer only when it differs from the page', () => {
    expect(skew('v0.18.0', { version: 'v0.18.0' })).toBeNull();
    expect(skew('v0.18.0', { version: 'v0.19.0' })).toBe('v0.19.0');
    expect(skew(null, { version: 'v0.19.0' })).toBeNull();
    expect(skew('v0.18.0', null)).toBeNull();
    expect(skew('v0.18.0', {})).toBeNull();
  });
});
