import type { Extension, Text } from '@codemirror/state';
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view';

/** The text on screen and what is selected in it, for parts of the page that follow along without asking for every key. */
export interface OpenText {
  path: string;
  doc: Text;
  from: number;
  to: number;
}

let now: OpenText | null = null;
const watchers = new Set<() => void>();
export const textNow = () => now;
export function watchText(fn: () => void) {
  watchers.add(fn);
  return () => void watchers.delete(fn);
}

export function openText(path: string, changed: (u: ViewUpdate) => void): Extension {
  return ViewPlugin.fromClass(
    class {
      constructor(view: EditorView) {
        this.tell(view);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.selectionSet) this.tell(u.view);
        changed(u);
      }
      tell({ state }: EditorView) {
        const { from, to } = state.selection.main;
        now = { path, doc: state.doc, from, to };
        watchers.forEach((fn) => fn());
      }
      destroy() {
        if (now?.path !== path) return;
        now = null;
        watchers.forEach((fn) => fn());
      }
    },
  );
}
