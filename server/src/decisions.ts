import * as Y from 'yjs';
import { takeOut } from '../../shared/textdiff.js';
import { deletionMap, placeOf, type Deletion } from '../../shared/tracking.js';

/** The words of a deletion that was rejected, and where they went back in. */
interface Back {
  text: string;
  from: unknown;
  to: unknown;
}
/** Remembered for as long as a file is open, but not without end. */
const MOST = 2000;

const pin = (text: Y.Text, index: number, side: number) => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, index, side));

/**
 * Two people can reject the same suggested deletion before either hears of the other. Each puts the words back, and
 * for Yjs those are two insertions like any others, so the text would have the words twice. The server hears of both.
 * It keeps one copy, the same one whatever the order.
 */
export class Decisions {
  private text: Y.Text;

  constructor(
    private doc: Y.Doc,
    readonly back = new Map<string, Back>(),
  ) {
    this.text = doc.getText('content');
  }

  /** The same memory for a copy of the document, where an update is tried first. */
  on(copy: Y.Doc) {
    return new Decisions(copy, this.back);
  }

  /** Lets in what someone did. `live` is false for what gathered while they had no connection. */
  take(update: Uint8Array, origin: unknown, live: boolean) {
    const map = deletionMap(this.doc);
    if (!map.size && !this.back.size) return Y.applyUpdate(this.doc, update, origin);
    const before = new Map(map.entries());
    const put: { from: unknown; to: unknown }[] = [];
    const watch = (event: Y.YTextEvent) => {
      let [at, start] = [0, -1];
      const end = () => {
        if (start >= 0) put.push({ from: pin(this.text, start, 0), to: pin(this.text, at, -1) });
        start = -1;
      };
      for (const d of event.delta) {
        if (d.insert === undefined && d.retain) end();
        else if (d.insert !== undefined && start < 0) start = at;
        at += d.retain ?? (typeof d.insert === 'string' ? d.insert.length : d.insert ? 1 : 0);
      }
      end();
    };
    this.text.observe(watch);
    try {
      Y.applyUpdate(this.doc, update, origin);
    } finally {
      this.text.unobserve(watch);
    }
    const extra = put.length ? this.secondCopies(update, before, put, live) : [];
    // Someone took their decision back, so the suggestion stands again. What the other one put back goes.
    for (const [id, b] of this.back) if (map.has(id)) (extra.push(b), this.back.delete(id));
    for (const e of extra) {
      const [from, to] = [placeOf(this.doc, e.from), placeOf(this.doc, e.to)];
      const at = this.text.toString().slice(from, to).indexOf(e.text);
      if (at >= 0) this.doc.transact(() => takeOut(this.text, from + at, e.text.length), 'server');
    }
    for (const [id, del] of before) if (!map.has(id)) this.remember(id, del, put);
  }

  /** What this update put back although it was back already. The update itself says which suggestions it settled. */
  private secondCopies(update: Uint8Array, before: Map<string, Deletion>, put: { from: unknown; to: unknown }[], live: boolean) {
    const known = [...this.back].filter(([id]) => !before.has(id));
    if (!known.length) return [];
    const settled = Y.decodeUpdate(update).ds.clients;
    const entries = (deletionMap(this.doc) as unknown as { _map: Map<string, { id: { client: number; clock: number } }> })._map;
    const out: { text: string; from: unknown; to: unknown }[] = [];
    for (const [id, b] of known) {
      const item = entries.get(id)?.id;
      if (!item || !settled.get(item.client)?.some((d) => d.clock <= item.clock && item.clock < d.clock + d.len)) continue;
      const [from, to] = [placeOf(this.doc, b.from), placeOf(this.doc, b.to)];
      for (const p of put) {
        const [a, z] = [placeOf(this.doc, p.from), placeOf(this.doc, p.to)];
        // Whoever comes back after a while may know of the first decision and have typed the same words elsewhere.
        if (!live && a !== to && z !== from) continue;
        const now = this.text.toString();
        const at = now.slice(a, z).indexOf(b.text);
        if (at < 0) continue;
        // The copy further up stays, so that what either of them typed after it still comes after it.
        if (a + at < from && now.slice(from, to) === b.text) {
          out.push(b);
          this.back.set(id, { text: b.text, from: pin(this.text, a + at, 0), to: pin(this.text, a + at + b.text.length, -1) });
        } else out.push({ text: b.text, ...p });
        break;
      }
    }
    return out;
  }

  private remember(id: string, del: Deletion, put: { from: unknown; to: unknown }[]) {
    if (!Array.isArray(del?.runs) || this.back.has(id)) return;
    const now = this.text.toString();
    const at = placeOf(this.doc, del.pos);
    // An insertion inside it may have been rejected along with it.
    for (const text of new Set([del.runs, del.runs.filter((r) => !r.ins)].map((runs) => runs.map((r) => r.s).join('')))) {
      if (!text) continue;
      const from = now.indexOf(text, at);
      if (from < 0 || !put.some((p) => placeOf(this.doc, p.from) <= from && from + text.length <= placeOf(this.doc, p.to))) continue;
      if (this.back.size >= MOST) this.back.delete(this.back.keys().next().value!);
      this.back.set(id, { text, from: pin(this.text, from, 0), to: pin(this.text, from + text.length, -1) });
      return;
    }
  }
}
