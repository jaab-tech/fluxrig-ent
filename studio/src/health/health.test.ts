import { describe, expect, it } from 'vitest';

import { pageVersion, partCommit, release, skew, STUDIO_VERSION_META, studioVersion, VERSION_META } from './health';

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

describe('build parts', () => {
  it('reads the short commit of one part of the build', () => {
    const v = 'v0.19.1+f14d7019b9213f8acddcaf9c8c43ad313da6cbea+ent.f126f8688187b9eb4e17c8a41427c2a769edd468+showcase.b52a7e9a08558d';
    expect(partCommit(v, 'ent')).toBe('f126f86');
    expect(partCommit(v, 'showcase')).toBe('b52a7e9');
    expect(partCommit('v0.19.1', 'ent')).toBeNull();
  });

  it("reads Studio's own release from its meta element", () => {
    const doc = document.implementation.createHTMLDocument('');
    expect(studioVersion(doc)).toBeNull();
    const meta = doc.createElement('meta');
    meta.name = STUDIO_VERSION_META;
    meta.content = 'v0.3.1';
    doc.head.append(meta);
    expect(studioVersion(doc)).toBe('v0.3.1');
  });
});
