import { describe, expect, it } from 'vitest';

import { GUIDE_LABEL_META, GUIDE_META, guide } from './guide';

function page(metas: Record<string, string>): Document {
  const doc = document.implementation.createHTMLDocument('studio');
  for (const [name, content] of Object.entries(metas)) {
    const m = doc.createElement('meta');
    m.name = name;
    m.content = content;
    doc.head.append(m);
  }
  return doc;
}

describe('guide', () => {
  it('is absent when the page names none', () => {
    expect(guide(page({}))).toBeNull();
  });
  it('takes the path and the label the page names', () => {
    expect(guide(page({ [GUIDE_META]: '/showcase/start', [GUIDE_LABEL_META]: 'How this demo works' }))).toEqual({
      url: '/showcase/start',
      label: 'How this demo works',
    });
  });
  it('is called Guide when the page names no label', () => {
    expect(guide(page({ [GUIDE_META]: '/guide' }))?.label).toBe('Guide');
  });
  it.each(['https://example.org/', '//example.org/', 'start', '/\\example.org'])('ignores %s', (url) => {
    expect(guide(page({ [GUIDE_META]: url }))).toBeNull();
  });
});
