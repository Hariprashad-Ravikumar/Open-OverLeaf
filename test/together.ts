/** Several people in one text with suggestions, on a server or without one, and what a simple model says of the same steps. */
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { Trial } from '../server/src/reviewer.js';
import { adopt } from '../shared/adopt.js';
import { mend } from '../shared/letters.js';
import { applyPlain, applyTracked, listChanges, readRuns, settle, textBefore } from '../shared/tracking.js';
import { Undo } from '../shared/undo.js';

export const seeded = (seed: number) => (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 9) % n;
export const textOf = (d: Y.Doc) => d.getText('content').toString();
export const LINE = 'a b c d e f g h i j ';

type Edited = { who: number; do: 'strike' | 'write'; from: number; to: number; insert: string };
type Decided = { who: number; do: 'accept' | 'reject'; whose: number; deleted: string; inserted: string };
export type Step = Edited | Decided | { who: number; do: 'undo' | 'redo' };

interface Person {
  name: string;
  /** May only suggest, and the server looks at what they send. */
  reviewer: boolean;
  doc: Y.Doc;
  undo: Undo;
  out: Uint8Array[];
}

/** `server`: one document in the middle that puts things right. `relay`: everybody gets everything and does that themselves. */
export class Table {
  people: Person[];
  hub = new Y.Doc();
  refused = 0;
  private trial = new Trial(this.hub);
  private ids = 10;

  constructor(
    readonly mode: 'server' | 'relay',
    roles: ('editor' | 'reviewer')[],
    line = LINE,
  ) {
    this.hub.clientID = 1;
    this.hub.getText('content').insert(0, line);
    this.hub.on('update', (u: Uint8Array) => this.trial.hear(u));
    this.people = roles.map((r, i) => this.sit({ name: `u${i}`, reviewer: r === 'reviewer' } as Person));
  }

  /** Opens the text in a new window. */
  private sit(p: Person): Person {
    p.doc = new Y.Doc();
    p.doc.clientID = this.ids++;
    Y.applyUpdate(p.doc, Y.encodeStateAsUpdate(this.hub), 'net');
    p.undo = new Undo(p.doc, { captureTimeout: 0, trackedOrigins: new Set(['me']) });
    p.out = [];
    p.doc.on('update', (u: Uint8Array, origin: unknown) => origin !== 'net' && p.out.push(u));
    return p;
  }

  /** What one did reaches the middle, one after the other. */
  send(who: number) {
    const p = this.people[who];
    for (const u of p.out.splice(0)) {
      if (p.reviewer) {
        const next = this.trial.take(u, p.name);
        if (!next) {
          this.refused++;
          this.sit(p);
          return;
        }
        Y.applyUpdate(this.hub, next);
      } else Y.applyUpdate(this.hub, u);
      if (this.mode === 'server') {
        adopt(this.hub);
        mend(this.hub, 'server');
      }
    }
  }
  /** One hears of everything that is in the middle. */
  hear(who: number) {
    const { doc } = this.people[who];
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(this.hub, Y.encodeStateVector(doc)), 'net');
    if (this.mode === 'relay') mend(doc, 'here');
  }
  meet() {
    for (let i = 0; i < 6; i++) {
      this.people.forEach((_, w) => this.send(w));
      this.people.forEach((_, w) => this.hear(w));
      if (!this.people.some((p) => p.out.length)) break;
    }
    for (const p of this.people) assert.equal(textOf(p.doc), textOf(this.hub), 'everybody has the same text');
  }

  /** Does a step as the editor does. False when there is nothing to do. */
  act(s: Step): boolean {
    const p = this.people[s.who];
    const { doc } = p;
    if (s.do === 'undo' || s.do === 'redo') return !!p.undo[s.do]();
    if (s.do === 'strike' || s.do === 'write') {
      const edit = [{ from: s.from, to: s.to, insert: s.insert }];
      doc.transact(() => (s.do === 'strike' ? applyTracked(doc, edit, { id: p.name, name: p.name }) : applyPlain(doc, edit, true)), 'me');
      return true;
    }
    const { whose, deleted, inserted } = s as Decided;
    const c = listChanges(doc).find((x) => x.user === `u${whose}` && x.deleted === deleted && x.inserted === inserted);
    if (!c) return false;
    doc.transact(() => settle(doc, c.ids, s.do === 'accept'), 'me');
    return true;
  }

  /** Something that this person could do now. */
  choose(who: number, k: number, rnd: (n: number) => number, { undo = true, write = true, accept = true } = {}): Step {
    const { doc, reviewer, name } = this.people[who];
    const what = rnd(10);
    if (undo && what < 3) return { who, do: what < 2 ? 'undo' : 'redo' };
    const list = listChanges(doc).filter((c) => !reviewer || c.user === name);
    if (what < 6 && list.length) {
      const c = list[rnd(list.length)];
      return { who, do: accept && !reviewer && rnd(2) ? 'accept' : 'reject', whose: Number(c.user.slice(1)), deleted: c.deleted, inserted: c.inserted };
    }
    const words = [...textOf(doc).matchAll(/\S+ /g)];
    const plain = write && !reviewer && !rnd(4);
    const insert = rnd(2) ? `X${k}u${who} ` : '';
    if (!words.length) return { who, do: plain ? 'write' : 'strike', from: 0, to: 0, insert: insert || `X${k}u${who} ` };
    const i = rnd(words.length);
    const last = words[Math.min(words.length - 1, i + rnd(3))];
    const to = insert && !rnd(3) ? words[i].index : last.index + last[0].length;
    return { who, do: plain ? 'write' : 'strike', from: words[i].index, to, insert };
  }
}

// ---------------------------------------------------------------- the model
/** One word. Struck by `by`, each a person and the number of a strike, or in the text, or gone. `back` counts how often it came back. */
interface Word {
  s: string;
  is: 'none' | 'there' | 'struck' | 'gone';
  by: string[];
  mark?: string;
  back: number;
}
const whose = (by: string) => by.split('#')[0];
type State = Omit<Word, 's'>;
type Diff = Map<Word, { was: State; now: State }>;

/** What should come out: a list of words, and rules for each word alone. It holds while everybody hears of each step at once. */
export class Model {
  words: Word[];
  private marks = 0;
  private strikes = 0;
  private stacks: { undo: Diff[]; redo: Diff[] }[];
  /** Whose words a mark says it are. */
  private author = new Map<string, string>();
  /** What each wrote last, as long as they took nothing out since. The next words go on from there. */
  private last: ({ word: Word; back: number } | undefined)[] = [];

  constructor(people: number, line = LINE) {
    this.words = line.match(/\S+ /g)!.map((s) => ({ s, is: 'there', by: [], back: 0 }));
    this.stacks = Array.from({ length: people }, () => ({ undo: [], redo: [] }));
  }

  private change(fn: () => void): Diff {
    const copy = ({ is, by, mark, back }: Word): State => ({ is, by: [...by], mark, back });
    const before = new Map(this.words.map((w) => [w, copy(w)]));
    fn();
    const out: Diff = new Map();
    for (const w of this.words) {
      const [was, now] = [before.get(w) ?? { is: 'none' as const, by: [], back: 0 }, copy(w)];
      if (JSON.stringify([was, was.mark]) !== JSON.stringify([now, now.mark])) out.set(w, { was, now });
    }
    return out;
  }
  private comeBack = (w: Word) => ((w.is = 'there'), w.back++);
  private free(w: Word, by: string, gone: boolean) {
    w.by = w.by.filter((b) => b !== by);
    if (w.by.length) return;
    if (gone) w.is = 'gone';
    else this.comeBack(w);
  }

  /** The same step as `Table.act`. */
  act(s: Step): boolean {
    const me = `u${s.who}`;
    const stack = this.stacks[s.who];
    if (s.do === 'undo' || s.do === 'redo') {
      const [from, to] = s.do === 'undo' ? [stack.undo, stack.redo] : [stack.redo, stack.undo];
      for (let step; (step = from.pop());) {
        const done = this.change(() => step.forEach((d, w) => this.turnRound(w, d)));
        if (!done.size) continue;
        to.push(done);
        return true;
      }
      return false;
    }
    const done = this.change(() => (s.do === 'strike' || s.do === 'write' ? this.edit(s, me) : this.decide(s as Decided)));
    if (!done.size) return false;
    stack.undo.push(done);
    stack.redo = [];
    return true;
  }

  private edit(s: Edited, me: string) {
    const { words } = this;
    const live = words.filter((w) => w.is === 'there');
    let at = 0;
    const [left, right, hit]: [Word | undefined, Word | undefined, Word[]] = [undefined, undefined, []];
    const spot = { left: left as Word | undefined, right: right as Word | undefined };
    for (const w of live) {
      if (at < s.from) spot.left = w;
      else if (at < s.to) hit.push(w);
      else spot.right ??= w;
      at += w.s.length;
    }
    const mine = (w?: Word) => !!w?.mark && this.author.get(w.mark) === me;
    let mark: string | undefined;
    if (s.do === 'strike') mark = mine(spot.left) ? spot.left!.mark : mine(spot.right) ? spot.right!.mark : `m${this.marks++}`;
    else if (spot.left?.mark === spot.right?.mark) mark = spot.left?.mark;
    // In the place of what it takes away, right behind what the same person typed just before, or behind what is struck there.
    let i = words.indexOf((hit.at(-1) ?? spot.left)!);
    const last = this.last[s.who];
    const goesOn = !hit.length && last && last.word === spot.left && last.back === last.word.back;
    if (!hit.length && !goesOn) for (let k = i + 1; words[k] && words[k].is !== 'there'; k++) if (words[k].is === 'struck') i = k;
    this.last[s.who] = undefined;
    if (s.insert) {
      if (mark && !this.author.has(mark)) this.author.set(mark, me);
      const word: Word = { s: s.insert, is: 'there', by: [], mark, back: 0 };
      words.splice(i + 1, 0, word);
      this.last[s.who] = { word, back: 0 };
    }
    const by = `${me}#${this.strikes++}`;
    for (const w of hit)
      if (s.do === 'write' || mine(w)) w.is = 'gone';
      else [w.is, w.by] = ['struck', [by]];
  }

  private decide(s: Decided) {
    const [u, accept] = [`u${s.whose}`, s.do === 'accept'];
    const [deleted, inserted] = [s.deleted, s.inserted].map((x) => new Set(x.match(/\S+ /g) ?? []));
    const marks = new Set(this.words.filter((w) => w.is === 'there' && inserted.has(w.s)).map((w) => w.mark));
    for (const w of this.words) {
      if (w.is === 'there' && w.mark && marks.has(w.mark)) accept ? (w.mark = undefined) : (w.is = 'gone');
      else if (w.is === 'struck' && deleted.has(w.s)) for (const b of w.by) if (whose(b) === u) this.free(w, b, accept || (!!w.mark && marks.has(w.mark)));
    }
  }

  private turnRound(w: Word, { was, now }: { was: State; now: State }) {
    for (const u of was.by) {
      if (now.by.includes(u) || w.by.some((b) => whose(b) === whose(u))) continue;
      if (w.is === 'gone' && (now.is !== 'gone' || w.back !== now.back)) continue;
      if (w.is === 'there' && w.mark !== was.mark) continue;
      [w.is, w.by] = ['struck', [...w.by, u]];
    }
    for (const u of now.by) if (!was.by.includes(u) && w.by.includes(u)) this.free(w, u, was.is === 'gone');
    if (was.by.length || now.by.length) return;
    if (was.is !== 'there' && now.is === 'there' && w.is === 'there' && w.mark === now.mark) w.is = 'gone';
    else if (was.is === 'there' && now.is === 'gone' && w.is === 'gone' && w.back === now.back) (this.comeBack(w), (w.mark = was.mark));
    else if (was.is === 'there' && now.is === 'there' && w.is === 'there' && w.mark === now.mark) w.mark = was.mark;
  }

  private say = (fn: (w: Word) => boolean) => this.words.map((w) => (fn(w) ? w.s : '')).join('');
  /** What stands in the paper, which is the same as with every suggestion accepted. */
  text = () => this.say((w) => w.is === 'there');
  before = () => this.say((w) => (w.is === 'there' || w.is === 'struck') && !w.mark);
  struck = () => this.words.flatMap((w) => w.by.map((b) => `${whose(b)} ${w.s}`)).sort();
  suggested = () => this.words.flatMap((w) => (w.is === 'there' && w.mark ? [`${this.author.get(w.mark)} ${w.s}`] : [])).sort();
}

/** What the program says of a text: in the paper, after accepting all, after rejecting all, and what is suggested. */
export function look(d: Y.Doc) {
  const after = (accept: boolean) => {
    const c = new Y.Doc();
    Y.applyUpdate(c, Y.encodeStateAsUpdate(d));
    settle(c, null, accept);
    assert.deepEqual(listChanges(c), [], 'nothing is left to decide');
    return textOf(c);
  };
  const words = (u: string, s: string) => (s.match(/\S+ /g) ?? []).map((w) => `${u} ${w}`);
  const list = listChanges(d);
  const before = textBefore(d);
  const rejected = after(false);
  assert.equal(before, rejected, 'the text before the suggestions is what rejecting all of them gives');
  return {
    text: textOf(d),
    accepted: after(true),
    rejected,
    struck: list.flatMap((c) => words(c.user, c.deleted)).sort(),
    suggested: readRuns(d)
      .flatMap((r) => (r.ins ? words(r.ins.u, r.s) : []))
      .sort(),
  };
}
export const expected = (m: Model) => ({ text: m.text(), accepted: m.text(), rejected: m.before(), struck: m.struck(), suggested: m.suggested() });

/**
 * Steps that people do without hearing of each other at once. There is no single right answer to those, but no word may be
 * lost, be there twice, stand in another place, or belong to a suggestion that isn't its own.
 */
export function apart(t: Table, seed: number, { steps = 16, late = 4, undo = true, write = true, accept = true } = {}, log: string[] = []) {
  const rnd = seeded(seed * 7919);
  const [gone, yes] = [new Set<string>(), new Set<string>()];
  const words = (s: string): string[] => s.match(/\S+ /g) ?? [];
  for (let k = 0; k < steps; k++) {
    const who = rnd(t.people.length);
    const s = t.choose(who, k, rnd, { undo, write, accept });
    const { doc } = t.people[who];
    if (s.do === 'write') for (const w of words(textOf(doc).slice(s.from, s.to))) gone.add(w);
    if (s.do === 'write') for (const w of words(s.insert)) yes.add(w);
    if (s.do === 'accept') for (const w of words(s.deleted)) gone.add(w);
    if (s.do === 'accept') for (const w of words(s.inserted)) yes.add(w);
    const did = t.act(s);
    log.push(
      `${did ? '' : '(nothing) '}${JSON.stringify(s)} -> ${JSON.stringify(textOf(doc))} ${listChanges(doc)
        .map((c) => `${c.user}:-"${c.deleted}"+"${c.inserted}"`)
        .join(' ')}`,
    );
    if (!rnd(late)) (t.meet(), log.push(`all: ${JSON.stringify(textOf(t.hub))}`));
    else for (let i = rnd(4); i > 0; i--) rnd(2) ? t.send(rnd(t.people.length)) : t.hear(rnd(t.people.length));
  }
  t.meet();
  const all = look(t.hub);
  log.push(`end: ${JSON.stringify(all)}`);
  for (const p of t.people) assert.deepEqual(look(p.doc), all, 'everybody sees the same');
  const first = words(LINE);
  const struck = all.struck.map((x) => x.slice(3));
  for (const [name, text] of Object.entries({ paper: all.text, accepted: all.accepted, rejected: all.rejected })) {
    const list = words(text);
    assert.equal(new Set(list).size, list.length, `${name}: a word is there twice`);
    const old = list.filter((w) => first.includes(w));
    assert.deepEqual(
      old,
      first.filter((w) => old.includes(w)),
      `${name}: the words are in their order`,
    );
    for (const w of first) if (!old.includes(w)) assert.ok(gone.has(w) || (name !== 'rejected' && struck.includes(w)), `${name}: "${w}" is lost`);
    if (name === 'rejected') for (const w of list) assert.ok(first.includes(w) || yes.has(w), `"${w}" was only suggested`);
  }
  for (const x of all.suggested) assert.ok(x.slice(3).startsWith('X'), `the mark of a suggestion is on ${x}`);
  // One after the other comes to the same as all at once.
  const one = new Y.Doc();
  Y.applyUpdate(one, Y.encodeStateAsUpdate(t.hub));
  for (let list; (list = listChanges(one)).length;) settle(one, list[rnd(list.length)].ids, false);
  // A new word can be struck by one as a suggestion, and by another as an accepted one, while a third takes the acceptance back.
  const [left, right] = [textOf(one), all.rejected].map((x) => words(x).filter((w) => !yes.has(w)));
  assert.deepEqual(left, right, 'rejected one by one');
}
