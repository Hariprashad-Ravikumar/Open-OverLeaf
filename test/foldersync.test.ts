import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  conflictName,
  FolderEmptied,
  plan,
  syncRound,
  type Base,
  type FolderSide,
  type Look,
  type ProjectSide,
  type RoundOptions,
} from '../shared/foldersync.js';

const hash = (d: Uint8Array | string) => crypto.createHash('sha1').update(d).digest('hex');

/** Two sides and what they agreed on, in memory. */
function pair(agreed: Record<string, string>) {
  const [ours, theirs] = [new Map(Object.entries(agreed)), new Map(Object.entries(agreed))];
  const texts = new Map(Object.entries(agreed));
  const base: Base = Object.fromEntries(Object.entries(agreed).map(([p, t]) => [p, hash(t)]));
  const said: string[] = [];
  const look: { theirs: Partial<Look>; before: () => void } = { theirs: {}, before: () => {} };
  const side = (files: Map<string, string>) => ({
    look: async () => ({ files: new Map([...files].map(([p, t]) => [p, hash(t)])) }),
    read: async (p: string) => (files.has(p) ? Buffer.from(files.get(p)!) : null),
    write: async (p: string, data: Uint8Array, was?: string) => {
      const now = files.get(p);
      if ((now === undefined ? undefined : hash(now)) !== was) return false;
      files.set(p, Buffer.from(data).toString());
      return true;
    },
    remove: async (p: string, was: string) => files.has(p) && hash(files.get(p)!) === was && files.delete(p),
  });
  const project: ProjectSide = {
    ...side(ours),
    ready: async () => true,
    keep: async () => void said.push('version'),
    rename: async (from, to) => {
      said.push(`${from} > ${to}`);
      ours.set(to, ours.get(from)!);
      return ours.delete(from);
    },
  };
  const there = side(theirs);
  const folder: FolderSide = {
    ...there,
    look: async () => (look.before(), { ...(await there.look()), ...look.theirs }),
    names: async () => new Set(theirs.keys()),
  };
  const options: RoundOptions = {
    project,
    folder,
    hash,
    isText: (p) => p.endsWith('.tex'),
    patience: 1,
    now: () => new Date(2026, 11, 30, 19, 5),
    memory: {
      base,
      text: async (p) => (texts.has(p) ? Buffer.from(texts.get(p)!) : null),
      agree: async (p, data, h) => {
        if (!data) {
          delete base[p];
          texts.delete(p);
        } else {
          base[p] = h!;
          texts.set(p, Buffer.from(data).toString());
        }
      },
    },
  };
  const run = (more: Partial<RoundOptions> = {}) => syncRound({ ...options, ...more });
  return { ours, theirs, base, said, look, folder, project, run };
}
const COPY = 'a (from folder 2026-12-30 19.05).tex';

test('each line of the table: who changed what, and what comes of it', async () => {
  const old = 'one\ntwo\nthree\n';
  // What the project has, what the folder has, and what both have in the end. `null` is no file.
  const rows: [string | null, string | null, string, Record<string, string>][] = [
    [old, old, '', { 'a.tex': old }],
    ['same\n', 'same\n', 'agree', { 'a.tex': 'same\n' }],
    ['new\n', old, 'out', { 'a.tex': 'new\n' }],
    [null, old, 'remove out', {}],
    [old, 'new\n', 'in', { 'a.tex': 'new\n' }],
    [old, null, 'remove in', {}],
    ['ONE\ntwo\nthree\n', 'one\ntwo\nTHREE\n', 'merge', { 'a.tex': 'ONE\ntwo\nTHREE\n' }],
    ['ONE\ntwo\nthree\n', 'EIN\ntwo\nthree\n', 'merge', { 'a.tex': 'ONE\ntwo\nthree\n', [COPY]: 'EIN\ntwo\nthree\n' }],
    ['new\n', null, 'edit wins here', { 'a.tex': 'new\n' }],
    [null, 'new\n', 'edit wins there', { 'a.tex': 'new\n' }],
    [null, null, 'agree', {}],
  ];
  for (const [mine, other, what, want] of rows) {
    const p = pair({ 'a.tex': old, 'b.tex': 'another file\n' });
    for (const [side, text] of [
      [p.ours, mine],
      [p.theirs, other],
    ] as const)
      if (text === null) side.delete('a.tex');
      else side.set('a.tex', text);
    const files = (m: Map<string, string>) => new Map([...m].map(([f, t]) => [f, hash(t)]));
    assert.deepEqual(
      plan(files(p.ours), files(p.theirs), p.base).map((s) => s.do),
      what ? [what] : [],
    );
    await p.run();
    const all = { ...want, 'b.tex': 'another file\n' };
    for (const side of [p.ours, p.theirs]) assert.deepEqual(Object.fromEntries(side), all, what);
    assert.deepEqual(p.said, what === 'remove in' ? ['version'] : []);
    // And then there is nothing left to do.
    assert.deepEqual(plan(files(p.ours), files(p.theirs), p.base), []);
  }
});

test('when all files are gone at once, none of them counts as deleted', async () => {
  const p = pair({ 'a.tex': 'text\n', 'b.tex': 'text\n' });
  p.theirs.clear();
  p.theirs.set('.DS_Store', 'x');
  await assert.rejects(p.run(), FolderEmptied);
  assert.equal(p.ours.size, 2);
});

test('a file that is away for a moment, or that cannot be read, is not deleted', async () => {
  const p = pair({ 'a.tex': 'text\n', 'b.tex': 'text b\n', 'c.tex': 'text c\n' });
  p.theirs.delete('a.tex');
  p.theirs.delete('b.tex');
  p.look.theirs = { unsure: (f) => f === 'b.tex' };
  let looks = 0;
  p.look.before = () => void (++looks === 2 && p.theirs.set('a.tex', 'text\n'));
  await p.run();
  assert.equal(looks, 2);
  assert.deepEqual([...p.ours.keys()], ['a.tex', 'b.tex', 'c.tex']);
});

test('a folder that goes away between two looks takes nothing with it', async () => {
  const p = pair({ 'a.tex': 'text\n', 'b.tex': 'text b\n' });
  p.theirs.delete('a.tex');
  let looks = 0;
  p.look.before = () => {
    if (++looks === 2) throw new Error('gone');
  };
  await assert.rejects(p.run(), /gone/);
  assert.equal(p.ours.size, 2);
});

test('a file that someone is still writing waits for the next round', async () => {
  const p = pair({ 'a.tex': 'a long text\n', 'b.tex': 'b\n' });
  p.theirs.set('a.tex', '');
  p.look.theirs = { fresh: new Set(['a.tex']) };
  await p.run();
  assert.equal(p.ours.get('a.tex'), 'a long text\n');
  p.theirs.set('a.tex', 'a long text with more\n');
  p.look.theirs = {};
  await p.run();
  assert.equal(p.ours.get('a.tex'), 'a long text with more\n');
});

test('what changes between the look and the writing is never written over', async () => {
  for (const side of ['ours', 'theirs'] as const) {
    const p = pair({ 'a.tex': 'one\ntwo\nthree\nfour\nfive\n' });
    p.ours.set('a.tex', 'ONE\ntwo\nthree\nfour\nfive\n');
    p.theirs.set('a.tex', 'one\ntwo\nthree\nfour\nFIVE\n');
    let once = true;
    const late = () => {
      if (once) p[side].set('a.tex', p[side].get('a.tex')!.replace('two\n', 'two\n\nlate\n\n'));
      once = false;
      return Promise.resolve(null);
    };
    // Both have changed, so it merges, and right then somebody goes on writing.
    await p.run({ merge: async (_f, a, b, c) => (await late(), (await import('../shared/merge3.js')).mergeFiles(a, b, c)) });
    await p.run();
    await p.run();
    for (const m of [p.ours, p.theirs]) assert.deepEqual(Object.fromEntries(m), { 'a.tex': 'ONE\ntwo\n\nlate\n\nthree\nfour\nFIVE\n' }, side);
  }
});

test('a second conflict in the same minute gets a name of its own', async () => {
  const p = pair({ 'a.tex': 'old\n' });
  for (const n of [1, 2]) {
    p.ours.set('a.tex', `mine ${n}\n`);
    p.theirs.set('a.tex', `yours ${n}\n`);
    await p.run();
  }
  for (const m of [p.ours, p.theirs])
    assert.deepEqual(Object.fromEntries(m), {
      'a.tex': 'mine 2\n',
      [COPY]: 'yours 1\n',
      'a (from folder 2026-12-30 19.05, 2).tex': 'yours 2\n',
    });
});

test('at the first sync, files that are on both sides and differ both stay', async () => {
  const p = pair({});
  p.ours.set('a.tex', 'mine\n');
  p.theirs.set('a.tex', 'yours\n');
  p.theirs.set('main.aux', 'left behind');
  await p.run();
  assert.deepEqual(Object.fromEntries(p.ours), { 'a.tex': 'mine\n', [COPY]: 'yours\n' });
  assert.deepEqual(Object.fromEntries(p.theirs), { 'a.tex': 'mine\n', [COPY]: 'yours\n', 'main.aux': 'left behind' });
});

test('a folder that is renamed keeps its files, and no version is needed for it', async () => {
  const files = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`old/part${i}.tex`, `part ${i % 7 ? i : 'same'}\n`]));
  const p = pair({ 'main.tex': 'x\n', ...files });
  for (const f of Object.keys(files)) {
    p.theirs.set(f.replace('old/', 'new/'), files[f]);
    p.theirs.delete(f);
  }
  await p.run();
  assert.deepEqual([...p.ours.keys()].sort(), [...p.theirs.keys()].sort());
  assert.equal(p.said.length, 300);
  assert.ok(p.said.every((s) => /^old\/(\S+) > new\/\1$/.test(s)));
});

test('a file that is renamed and saved in one go does not count as deleted before its new name is in', async () => {
  const p = pair({ 'main.tex': 'x\n', 'old.tex': 'text\n' });
  p.theirs.set('new.tex', '');
  p.theirs.delete('old.tex');
  p.look.theirs = { fresh: new Set(['new.tex']) };
  await p.run();
  assert.deepEqual([...p.ours.keys()], ['main.tex', 'old.tex']);
  p.theirs.set('new.tex', 'text\n');
  await p.run();
  assert.deepEqual([...p.ours.keys()], ['main.tex', 'new.tex']);
  assert.deepEqual(p.said, ['old.tex > new.tex']);
});

test('a file somebody edits here while the folder renames it stays under both names', async () => {
  const p = pair({ 'main.tex': 'x\n', 'old.tex': 'text\n' });
  p.theirs.set('new.tex', 'text\n');
  p.theirs.delete('old.tex');
  p.ours.set('old.tex', 'text\nand more\n');
  await p.run();
  for (const m of [p.ours, p.theirs]) assert.deepEqual(Object.fromEntries(m), { 'main.tex': 'x\n', 'old.tex': 'text\nand more\n', 'new.tex': 'text\n' });
});

test('one file that cannot be written does not hold up the others, and a full disk ends the round', async () => {
  const p = pair({});
  for (let i = 0; i < 20; i++) p.ours.set(`f${i}.tex`, `text ${i}\n`);
  let tries = 0;
  const { write } = p.folder;
  p.folder.write = async (f, ...rest) => {
    if (f === 'f3.tex') throw new Error('No');
    return write(f, ...rest);
  };
  assert.deepEqual((await p.run()).trouble, [{ path: 'f3.tex', why: 'No' }]);
  assert.equal(p.theirs.size, 19);
  for (let i = 0; i < 20; i++) p.ours.set(`f${i}.tex`, `newer ${i}\n`);
  p.folder.write = async () => {
    tries++;
    throw new Error('The disk is full');
  };
  await p.run();
  assert.ok(tries < 10);
  p.folder.write = write;
  await p.run();
  assert.equal(p.theirs.get('f3.tex'), 'newer 3\n');
  assert.equal(p.theirs.get('f12.tex'), 'newer 12\n');
});

test('on a disk that takes two names for one, neither file is written over the other or counts as deleted', async () => {
  const p = pair({});
  p.ours.set('Fig.tex', 'large\n');
  p.ours.set('fig.tex', 'small\n');
  const { write, read } = p.folder;
  const real = (f: string) => [...p.theirs.keys()].find((k) => k.toLowerCase() === f.toLowerCase()) ?? f;
  p.folder.write = async (f, data, was) => write(real(f), data, was);
  p.folder.read = async (f) => read(real(f));
  for (let i = 0; i < 3; i++) await p.run();
  assert.deepEqual(Object.fromEntries(p.ours), { 'Fig.tex': 'large\n', 'fig.tex': 'small\n' });
  assert.deepEqual(Object.fromEntries(p.theirs), { 'Fig.tex': 'large\n' });
});

test('a disk that stores the letter é in two parts still has the same file', async () => {
  const p = pair({ 'main.tex': 'x\n' });
  p.ours.set('résumé.tex', 'text\n');
  const { write, read } = p.folder;
  p.folder.write = async (f, ...rest) => write(f.normalize('NFD'), ...rest);
  p.folder.read = async (f) => read(f.normalize('NFD'));
  await p.run();
  assert.deepEqual([...p.theirs.keys()], ['main.tex', 'résumé.tex'.normalize('NFD')]);
  p.theirs.set('résumé.tex'.normalize('NFD'), 'text\nmore\n');
  await p.run();
  assert.deepEqual(Object.fromEntries(p.ours), { 'main.tex': 'x\n', 'résumé.tex': 'text\nmore\n' });
});

test('a conflict name fits on a disk, however long the name was', () => {
  const at = new Date(2026, 0, 2, 3, 4);
  assert.equal(conflictName('a/b.c/main', at), 'a/b.c/main (from folder 2026-01-02 03.04)');
  assert.equal(conflictName('.latexmkrc', at), '.latexmkrc (from folder 2026-01-02 03.04)');
  const long = conflictName(`x/${'é'.repeat(125)}.tex`, at, 3).split('/')[1];
  assert.ok(Buffer.byteLength(long) <= 255 && long.endsWith('(from folder 2026-01-02 03.04, 3).tex'), long);
});
