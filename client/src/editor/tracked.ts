import * as Y from 'yjs';
import { ySync, ySyncAnnotation, ySyncFacet, type YSyncConfig, yCollab } from 'y-codemirror.next';
import { StateEffect, type Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import {
  applyPlain,
  applyTracked,
  deletionMap,
  listChanges,
  readDeletions,
  readRuns,
  type Change,
  type Edit,
  type TrackedUser,
} from '../../../shared/tracking';

/** Origin of accept and reject, so undo covers them and the editor applies them like a remote change. */
export const REVIEW_ORIGIN = 'review';

const redraw = StateEffect.define<null>();

class StruckText extends WidgetType {
  constructor(
    readonly text: string,
    /** The person's colour. Not called `color`: y-codemirror's cursor widget compares that field across classes. */
    readonly who: string,
    readonly title: string,
  ) {
    super();
  }
  eq(o: StruckText) {
    return o.text === this.text && o.who === this.who && o.title === this.title;
  }
  toDOM() {
    const el = document.createElement('del');
    el.className = 'cm-struck';
    el.style.setProperty('--who', this.who);
    el.title = this.title;
    const shown = this.text.replace(/\n/g, '↵');
    el.textContent = shown.length > 240 ? `${shown.slice(0, 160)} … ${shown.slice(-60)}` : shown;
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

interface Options {
  tracking: () => TrackedUser | null;
  color: (userId: string) => string;
  onChanges: (list: Change[]) => void;
}

/**
 * Keeps the editor and the shared text in step, like y-codemirror's own sync plugin, and
 * writes local edits as suggestions while tracking is on.
 */
function trackedSync(opts: Options): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet = Decoration.none;
      conf: YSyncConfig;
      text: Y.Text;
      doc: Y.Doc;
      marked = false;
      observer: (event: Y.YTextEvent, tr: Y.Transaction) => void;
      mapObserver: (event: unknown, tr: Y.Transaction) => void;

      constructor(readonly view: EditorView) {
        this.conf = view.state.facet(ySyncFacet);
        this.text = this.conf.ytext;
        this.doc = this.text.doc!;
        this.observer = (event, tr) => {
          if (tr.origin === this.conf) return;
          const changes: { from: number; to: number; insert: string }[] = [];
          let pos = 0;
          for (const d of event.delta) {
            if (d.insert != null) changes.push({ from: pos, to: pos, insert: d.insert as string });
            else if (d.delete != null) {
              changes.push({ from: pos, to: pos + d.delete, insert: '' });
              pos += d.delete;
            } else pos += d.retain ?? 0;
          }
          this.view.dispatch({ changes, effects: redraw.of(null), annotations: [ySyncAnnotation.of(this.conf)] });
        };
        this.mapObserver = (_e, tr) => {
          if (tr.origin !== this.conf) this.view.dispatch({ effects: redraw.of(null), annotations: [ySyncAnnotation.of(this.conf)] });
        };
        this.text.observe(this.observer);
        deletionMap(this.doc).observe(this.mapObserver);
        this.refresh();
      }

      update(u: ViewUpdate) {
        const fromShared = u.transactions.some((t) => t.annotation(ySyncAnnotation) === this.conf);
        if (u.docChanged && !fromShared) {
          const edits: Edit[] = [];
          u.changes.iterChanges((from, to, _fromB, _toB, insert) => edits.push({ from, to, insert: insert.sliceString(0, insert.length, '\n') }));
          const who = opts.tracking();
          this.doc.transact(() => (who ? applyTracked(this.doc, edits, who) : applyPlain(this.doc, edits, this.marked)), this.conf);
          if (who || this.marked) this.refresh();
        } else if (fromShared) this.refresh();
      }

      refresh() {
        const runs = readRuns(this.doc);
        const deletions = readDeletions(this.doc);
        const was = this.marked;
        this.marked = deletions.length > 0 || runs.some((r) => r.ins);
        if (!this.marked) {
          this.decorations = Decoration.none;
          if (was) queueMicrotask(() => opts.onChanges([]));
          return;
        }
        const ranges = [];
        let i = 0;
        for (const r of runs) {
          if (r.ins && r.s)
            ranges.push(
              Decoration.mark({ class: 'cm-suggested', attributes: { style: `--who:${opts.color(r.ins.u)}`, title: `Suggested by ${r.ins.n}` } }).range(
                i,
                i + r.s.length,
              ),
            );
          i += r.s.length;
        }
        for (const { index, del } of deletions) {
          const text = del.runs.map((r) => r.s).join('');
          if (text)
            ranges.push(Decoration.widget({ widget: new StruckText(text, opts.color(del.u), `Deletion suggested by ${del.n}`), side: -1 }).range(index));
        }
        this.decorations = Decoration.set(ranges, true);
        const list = listChanges(this.doc);
        queueMicrotask(() => opts.onChanges(list));
      }

      destroy() {
        this.text.unobserve(this.observer);
        deletionMap(this.doc).unobserve(this.mapObserver);
      }
    },
    { decorations: (p) => p.decorations },
  );
}

export function collab(text: Y.Text, awareness: unknown, undoManager: Y.UndoManager, opts: Options): Extension {
  undoManager.addTrackedOrigin(REVIEW_ORIGIN);
  return (yCollab(text, awareness, { undoManager }) as Extension[]).map((e) => (e === ySync ? trackedSync(opts) : e));
}
