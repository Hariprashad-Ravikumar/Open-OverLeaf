import { StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import { EditorView, showTooltip, ViewPlugin, type Tooltip, type ViewUpdate } from '@codemirror/view';
import { macrosOf } from '../../../shared/latex';
import { mathAt } from './mathat';

type Draw = typeof import('./render');
const loaded = StateEffect.define<null>();
const left = StateEffect.define<null>();
let draw: Draw | null = null;

/** Shows the formula the cursor is in, drawn, above the text. The renderer loads with the first formula. */
export function mathPreview(): Extension {
  const tip = (state: EditorState): Tooltip | null => {
    const s = state.selection.main;
    if (!s.empty) return null;
    const doc = state.doc.toString();
    const m = mathAt(doc, s.head);
    if (!m || !draw) return null;
    const box = draw.math(m.tex, m.display, macrosOf(doc));
    // Half-typed math has an error most of the time. The last good picture is less of a distraction than red text.
    if (box.querySelector('.katex-error')) return null;
    return {
      pos: m.from,
      above: true,
      create: () => {
        const dom = document.createElement('div');
        dom.className = 'math-preview';
        dom.setAttribute('aria-hidden', 'true');
        dom.append(box);
        return { dom };
      },
    };
  };
  const field = StateField.define<Tooltip | null>({
    create: () => null,
    update(now, tr) {
      if (tr.effects.some((e) => e.is(left))) return null;
      if (!tr.docChanged && !tr.selection && !tr.effects.some((e) => e.is(loaded))) return now;
      // Only where someone is writing or looking, not where a jump or another person's edit put the cursor.
      if (!tr.isUserEvent('select') && !tr.isUserEvent('input') && !tr.isUserEvent('delete') && !tr.effects.some((e) => e.is(loaded)))
        return tr.docChanged && now ? { ...now, pos: tr.changes.mapPos(now.pos) } : tr.selection ? null : now;
      return tip(tr.state);
    },
    provide: (f) => showTooltip.from(f),
  });
  const load = ViewPlugin.fromClass(
    class {
      asked = false;
      update(u: ViewUpdate) {
        if (draw || this.asked || !(u.selectionSet || u.docChanged) || !mathAt(u.state.doc.toString(), u.state.selection.main.head)) return;
        this.asked = true;
        void import('./render').then((d) => {
          draw = d;
          if (u.view.dom.isConnected) u.view.dispatch({ effects: loaded.of(null) });
        });
      }
    },
  );
  return [
    field,
    load,
    EditorView.domEventHandlers({
      blur: (_e, view) => void setTimeout(() => !view.hasFocus && view.dom.isConnected && view.dispatch({ effects: left.of(null) }), 0),
    }),
  ];
}
