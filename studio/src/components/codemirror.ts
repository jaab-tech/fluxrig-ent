import { yaml } from '@codemirror/lang-yaml';
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';

// CodeMirror writes its styles into the page at run time. Under a Content
// Security Policy with no inline style, a <style> element is refused; but when
// the editor lives in a shadow root it adopts a constructed stylesheet, which
// the policy does not cover. So each editor is mounted in a shadow root of its
// own.
export function mountInShadow(host: HTMLElement): { root: ShadowRoot; parent: HTMLElement } {
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  root.replaceChildren();
  const parent = document.createElement('div');
  root.append(parent);
  return { root, parent };
}

function colours(dark: boolean): Extension {
  return EditorView.theme(
    {
      '&': { backgroundColor: dark ? '#1d232a' : '#ffffff', color: dark ? '#e5e7eb' : '#1f2937', fontSize: '13px' },
      '.cm-gutters': { backgroundColor: dark ? '#191e24' : '#f3f4f6', color: dark ? '#6b7280' : '#9ca3af', border: 'none' },
      '.cm-content': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' },
      '.cm-cursor': { borderLeftColor: dark ? '#e5e7eb' : '#1f2937' },
      '.cm-activeLine': { backgroundColor: dark ? 'rgba(148,163,184,0.10)' : 'rgba(100,116,139,0.08)' },
      '.cm-tooltip': { backgroundColor: dark ? '#191e24' : '#ffffff', color: dark ? '#e5e7eb' : '#1f2937' },
      '&.cm-focused': { outline: 'none' },
      '.cm-changedLine, .cm-deletedChunk': { backgroundColor: dark ? 'rgba(239,68,68,0.15)' : 'rgba(239,68,68,0.10)' },
      '.cm-insertedLine': { backgroundColor: dark ? 'rgba(34,197,94,0.15)' : 'rgba(34,197,94,0.12)' },
    },
    { dark },
  );
}

// What every editor of Studio shows: line numbers, YAML and its colours.
export const base = (dark: boolean): Extension[] => [
  lineNumbers(),
  yaml(),
  syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
  colours(dark),
];
