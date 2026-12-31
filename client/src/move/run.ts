import type { LogEntry } from '../../../shared/logparser.js';
import { verdict, type Verdict } from '../../../shared/moving.js';
import { listZip, printOf, unpackDrop, type Parcel, type Source } from '../../../shared/zip.js';

export interface MoveItem {
  key: number;
  name: string;
  size: number;
  state: 'waiting' | 'sending' | 'queued' | 'compiling' | 'done' | 'skipped' | 'failed';
  /** From 0 to 1, while it is sent. */
  sent: number;
  /** The project, once it is here. */
  id?: string;
  verdict?: Verdict;
  /** The address of a picture of its first page, once there is a PDF. */
  picture?: string;
  why?: string;
  /** It was here before this move began, under this name. The person can bring it over once more. */
  before?: string;
}

interface Result {
  status: string;
  pdf: boolean;
  pages?: number;
  entries: LogEntry[];
}

export interface MoveDeps {
  /** The project that came from this very zip on an earlier day. */
  arrived?(print: string): Promise<{ id: string; name: string } | null>;
  send(name: string, zip: Source, progress: (part: number) => void): Promise<{ id: string }>;
  compile(id: string): Promise<Result>;
  /** Draws the first page of the PDF. Null where that is not possible. */
  picture?(id: string): Promise<string | null>;
}

/**
 * Brings projects over one after another and makes their PDFs behind that. It is not part of any page, so it goes on
 * while the person opens a project that has already arrived.
 */
export class MoveRun {
  items: MoveItem[] = [];
  /** Goes up with every change, for the page to notice. */
  version = 0;
  /** Reading the dropped file's list of contents. */
  looking = false;
  private parcels = new Map<number, Parcel>();
  private files = new Map<number, string[]>();
  private known = new Map<string, MoveItem>();
  /** Those that someone wants a second time. */
  private twice = new Set<number>();
  private sending = false;
  private compiling = false;
  private next = 0;
  private listeners = new Set<() => void>();

  constructor(private deps: MoveDeps) {}

  watch = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  private tell(item?: MoveItem, change?: Partial<MoveItem>) {
    if (item) Object.assign(item, change);
    this.version++;
    for (const fn of this.listeners) fn();
  }

  /** Whether projects are still on their way in. Closing the page now would lose them. */
  get arriving() {
    return this.looking || this.items.some((i) => i.state === 'waiting' || i.state === 'sending');
  }
  get busy() {
    return this.arriving || this.items.some((i) => i.state === 'queued' || i.state === 'compiling');
  }

  sum() {
    const n = (keep: (i: MoveItem) => boolean) => this.items.filter(keep).length;
    return {
      all: this.items.length,
      here: n((i) => !!i.id && i.state !== 'skipped'),
      made: n((i) => i.state === 'done' && i.verdict?.kind === 'ok'),
      look: n((i) => i.state === 'done' && i.verdict?.kind !== 'ok'),
      skipped: n((i) => i.state === 'skipped'),
      failed: n((i) => i.state === 'failed'),
    };
  }

  async add(files: { name: string; data: Source }[], refused: { name: string; why: string }[] = []) {
    this.looking = true;
    this.tell();
    try {
      const drop = await unpackDrop(files);
      for (const p of drop.parcels) {
        const item: MoveItem = { key: this.next++, name: p.name, size: p.size, state: 'waiting', sent: 0 };
        this.parcels.set(item.key, p);
        this.items.push(item);
      }
      for (const r of [...refused, ...drop.refused]) this.items.push({ key: this.next++, size: 0, sent: 0, state: 'failed', ...r });
    } finally {
      this.looking = false;
      this.tell();
    }
    void this.send();
  }

  retry(item: MoveItem) {
    if (item.state !== 'failed' || !this.parcels.has(item.key)) return;
    this.tell(item, { state: 'waiting', sent: 0, why: undefined });
    void this.send();
  }
  canRetry = (item: MoveItem) => item.state === 'failed' && this.parcels.has(item.key);

  /** Projects that were here already and were left out. */
  get before() {
    return this.items.filter((i) => i.state === 'skipped' && i.before !== undefined);
  }
  /** Brings projects over once more, next to the ones that are here. */
  bringAgain(items: MoveItem[]) {
    for (const item of items) {
      if (item.state !== 'skipped' || !this.parcels.has(item.key)) continue;
      this.twice.add(item.key);
      this.tell(item, { state: 'waiting', sent: 0, id: undefined, before: undefined });
    }
    void this.send();
  }

  /** Forgets the projects that have not started. */
  callOff() {
    this.items = this.items.filter((i) => i.state !== 'waiting');
    this.tell();
  }

  /** Empties the list for a new start. */
  clear() {
    if (this.busy) return;
    this.items = [];
    this.parcels.clear();
    this.files.clear();
    this.known.clear();
    this.twice.clear();
    this.tell();
  }

  private async send() {
    if (this.sending) return;
    this.sending = true;
    try {
      for (let item; (item = this.items.find((i) => i.state === 'waiting'));) {
        this.tell(item, { state: 'sending' });
        try {
          const zip = await this.parcels.get(item.key)!.open();
          const list = await listZip(zip);
          const print = printOf(item.name, list);
          const twin = this.known.get(print);
          if (twin?.id) {
            this.tell(item, { state: 'skipped', id: twin.id });
            continue;
          }
          // When this can't be found out, the project comes over. A double is better than a gap.
          const old = this.twice.has(item.key) ? null : await this.deps.arrived?.(print).catch(() => null);
          if (old) {
            this.tell(item, { state: 'skipped', id: old.id, before: old.name });
            continue;
          }
          const now = item;
          const { id } = await this.deps.send(item.name, zip, (sent) => this.tell(now, { sent }));
          this.known.set(print, item);
          this.files.set(
            item.key,
            list.map((e) => e.name),
          );
          this.parcels.delete(item.key);
          this.tell(item, { state: 'queued', id, sent: 1 });
          void this.compile();
        } catch (e) {
          this.tell(item, { state: 'failed', why: (e as Error).message });
        }
      }
    } finally {
      this.sending = false;
    }
  }

  /** The next PDF is made while this one is drawn. */
  private draw(item: MoveItem) {
    void this.deps.picture?.(item.id!).then(
      (picture) => picture && this.tell(item, { picture }),
      () => {
        // A project without a picture is as good as one with it.
      },
    );
  }

  private async compile() {
    if (this.compiling) return;
    this.compiling = true;
    try {
      for (let item; (item = this.items.find((i) => i.state === 'queued'));) {
        this.tell(item, { state: 'compiling' });
        try {
          const result = await this.deps.compile(item.id!);
          this.tell(item, { state: 'done', verdict: verdict(result, this.files.get(item.key)) });
          if (result.pdf) this.draw(item);
        } catch (e) {
          this.tell(item, {
            state: 'done',
            verdict: { kind: 'bad', text: (e as Error).message, todo: 'The files are here. Open the project and compile it again.' },
          });
        }
      }
    } finally {
      this.compiling = false;
    }
  }
}
