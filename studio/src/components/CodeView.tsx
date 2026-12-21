import { MergeView } from '@codemirror/merge';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { useEffect, useRef } from 'react';

import { useTheme } from '../theme/ThemeProvider';
import { base, mountInShadow } from './codemirror';

const readOnly = (dark: boolean): Extension[] => [...base(dark), EditorState.readOnly.of(true), EditorView.editable.of(false)];

// CodeView shows a YAML document, read only.
export function CodeView({ text, label }: { text: string; label: string }) {
  const host = useRef<HTMLDivElement>(null);
  const { theme } = useTheme();
  useEffect(() => {
    if (!host.current) return;
    const { root, parent } = mountInShadow(host.current);
    const view = new EditorView({ parent, root, state: EditorState.create({ doc: text, extensions: readOnly(theme === 'dark') }) });
    return () => view.destroy();
  }, [text, theme]);
  return <div ref={host} role="region" aria-label={label} className="max-h-[70vh] overflow-auto rounded-box border border-base-300" />;
}

// DiffView shows two versions of a document side by side, with what changed.
// wrap breaks a long line inside its side instead of scrolling it, for prose
// such as a protocol reference, where a change sits at the end of a long line.
export function DiffView({ before, after, label, wrap = false }: { before: string; after: string; label: string; wrap?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const { theme } = useTheme();
  useEffect(() => {
    if (!host.current) return;
    const { root, parent } = mountInShadow(host.current);
    const extensions = [...readOnly(theme === 'dark'), ...(wrap ? [EditorView.lineWrapping] : [])];
    const view = new MergeView({
      a: { doc: before, extensions },
      b: { doc: after, extensions },
      parent,
      root,
      gutter: true,
      highlightChanges: true,
    });
    return () => view.destroy();
  }, [before, after, theme, wrap]);
  return <div ref={host} role="region" aria-label={label} data-wrap={wrap || undefined} className="max-h-[70vh] overflow-auto rounded-box border border-base-300" />;
}
