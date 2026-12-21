import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { lintGutter, setDiagnostics, type Diagnostic } from '@codemirror/lint';
import { EditorState } from '@codemirror/state';
import { EditorView, highlightActiveLine, keymap } from '@codemirror/view';
import { useEffect, useRef } from 'react';

import { useTheme } from '../theme/ThemeProvider';
import { base, mountInShadow } from './codemirror';

export type Mark = { line?: number; severity?: string; message?: string };

function diagnostics(state: EditorState, marks: Mark[]): Diagnostic[] {
  return marks
    .filter((m) => m.line && m.line > 0)
    .map((m) => {
      const line = state.doc.line(Math.min(m.line as number, state.doc.lines));
      return { from: line.from, to: line.to, severity: m.severity === 'warning' ? ('warning' as const) : ('error' as const), message: m.message ?? '' };
    });
}

// CodeEditor edits a YAML document. It marks the lines the Mixer names, and
// goes to a line when asked. The text lives in the editor; `onChange` reports it.
export function CodeEditor({
  initial,
  onChange,
  marks,
  jump,
  label,
}: {
  initial: string;
  onChange: (text: string) => void;
  marks: Mark[];
  jump: { line: number; n: number } | null;
  label: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const text = useRef(initial);
  const changed = useRef(onChange);
  const { theme } = useTheme();

  useEffect(() => {
    changed.current = onChange;
  }, [onChange]);

  // Made again for another theme, with the text as it is by then.
  useEffect(() => {
    if (!host.current) return;
    const { root, parent } = mountInShadow(host.current);
    const v = new EditorView({
      parent,
      root,
      state: EditorState.create({
        doc: text.current,
        extensions: [
          ...base(theme === 'dark'),
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          highlightActiveLine(),
          lintGutter(),
          EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'false' }),
          EditorView.updateListener.of((u) => {
            if (!u.docChanged) return;
            text.current = u.state.doc.toString();
            changed.current(text.current);
          }),
        ],
      }),
    });
    view.current = v;
    return () => {
      view.current = null;
      v.destroy();
    };
  }, [theme, label]);

  useEffect(() => {
    const v = view.current;
    if (v) v.dispatch(setDiagnostics(v.state, diagnostics(v.state, marks)));
  }, [marks, theme]);

  useEffect(() => {
    const v = view.current;
    if (!v || !jump) return;
    const line = v.state.doc.line(Math.min(jump.line, v.state.doc.lines));
    v.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: 'center' }) });
    v.focus();
  }, [jump]);

  return <div ref={host} role="region" aria-label={label} className="max-h-[70vh] min-h-64 overflow-auto rounded-box border border-base-300" />;
}
