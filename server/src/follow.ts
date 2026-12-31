import type * as Y from 'yjs';
import type { Kept } from '../../shared/outcome.js';

interface Spot {
  kept: Kept;
  from: number;
  to: number;
  /** Someone typed in what stood behind the struck words. */
  moved: boolean;
}

/**
 * Notices from the edits alone when a suggestion came or went. Looking through all of them takes far too long to do it
 * for each letter that somebody types, so that happens after such an edit only, and every now and then.
 */
export class Follow {
  /** A suggestion came or went since `from`. */
  news = false;
  /** One suggestion became two, and somebody could decide on them one by one. */
  parted = false;
  private known = new Set<string>();
  private spots: Spot[] = [];

  constructor(private text: Y.Text) {
    text.observe((e) => this.edited(e));
  }

  /** Starts again from the suggestions as they are now. */
  start(kept: Kept[]) {
    this.news = this.parted = false;
    this.known = new Set(kept.flatMap((k) => k.change.ids));
    this.spots = kept.map((k) => ({ kept: k, from: k.change.from, to: k.change.inserted ? k.change.to : k.change.from + k.after.length, moved: false }));
  }

  /** An entry in the map of deletions was written or taken out. */
  struck(ids: Iterable<string>, there: (id: string) => boolean) {
    for (const id of ids) if (there(id) !== this.known.has(id)) this.news = true;
  }

  private edited(event: Y.YTextEvent) {
    let at = 0;
    for (const d of event.delta) {
      const mark = d.attributes?.ins as { id: string } | null | undefined;
      if (d.retain) {
        // Only accepting changes a mark on letters that stay.
        if (d.attributes && 'ins' in d.attributes) this.news = true;
        at += d.retain;
      } else if (d.delete) {
        const end = at + d.delete;
        for (const s of this.spots) {
          const [from, to] = [s.from, s.to];
          if (to <= at) continue;
          s.from = from > at ? Math.max(at, from - d.delete) : from;
          s.to = to > end ? to - d.delete : at;
          if (from >= end) continue;
          s.moved = true;
          if (s.kept.change.inserted && s.to <= s.from) this.news = true;
        }
      } else if (d.insert !== undefined) {
        const size = typeof d.insert === 'string' ? d.insert.length : 1;
        if (mark && !this.known.has(mark.id)) this.news = true;
        for (const s of this.spots) {
          // A place holds on to a letter, the one before a deletion and the first one of new words.
          const right = !!s.kept.change.inserted || !s.kept.change.from;
          if (s.to < at || (s.to === at && s.from < at)) continue;
          // Between struck words and the ones that take their place: from here on these are two suggestions.
          if (s.from === at && s.kept.change.inserted && s.kept.change.deleted && !(mark && s.kept.change.ids.includes(mark.id)))
            this.news = this.parted = true;
          if (s.from > at || (s.from === at && right)) [s.from, s.to] = [s.from + size, s.to + size];
          else [s.to, s.moved] = [s.to + size, true];
        }
        at += size;
      }
    }
  }

  /** What stands behind a struck word now, where others typed there. It tells later whether the word came back. */
  refresh() {
    let now: string | null = null;
    for (const s of this.spots) {
      if (!s.moved || s.kept.change.inserted) continue;
      now ??= this.text.toString();
      const size = s.kept.change.deleted.length;
      s.kept.after = now.slice(s.from, s.from + size);
      s.to = s.from + s.kept.after.length;
      s.moved = false;
    }
  }
}
