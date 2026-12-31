import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  conflictName,
  FolderEmptied,
  leftBehind,
  newsOf,
  plan,
  stillHas,
  syncRound,
  type Base,
  type FolderSide,
  type Look,
  type Past,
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
  /** The versions that were saved. */
  const versions: Record<string, string>[] = [];
  const pasts = new Map<string, Past>();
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
    keep: async (paths) => (said.push('version'), assert.ok(paths.length), void versions.push(Object.fromEntries(ours))),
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
      past: async (p) => pasts.get(p) ?? null,
      agree: async (p, data, h, past) => {
        if (past) pasts.set(p, past);
        else pasts.delete(p);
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
  return { ours, theirs, base, said, versions, look, folder, project, run };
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
    // Whatever the folder takes away is in a version first.
    assert.deepEqual(p.said, ['in', 'remove in'].includes(what) || want['a.tex']?.includes('THREE') ? ['version'] : [], what);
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

test('what the folder takes away is in a version first, and people hear of it when they wrote it here', async () => {
  const old = 'one\ntwo\n';
  const p = pair({ 'a.tex': old, 'b.tex': 'b\n' });
  p.ours.set('a.tex', `typed here\n${old}`);
  assert.deepEqual((await p.run()).out, ['a.tex']);
  // The old file comes back, an editor saves the old text with a line more, or the file is empty.
  for (const text of [old, `${old}from nano\n`, '']) {
    const q = pair({ 'a.tex': old, 'b.tex': 'b\n' });
    q.ours.set('a.tex', `typed here\n${old}`);
    await q.run();
    q.theirs.set('a.tex', text);
    const r = await q.run();
    assert.equal(q.ours.get('a.tex'), text);
    assert.equal(q.versions.at(-1)?.['a.tex'], `typed here\n${old}`, JSON.stringify(text));
    assert.deepEqual(r.lost, ['a.tex']);
    assert.match(newsOf(r).join(), /The folder replaced text in a\.tex\. What was here before is in History\./);
  }
  // The same when both sides changed and the lines merge.
  p.ours.set('a.tex', `typed here\n${old}more here\n`);
  p.theirs.set('a.tex', old);
  const r = await p.run();
  assert.equal(p.ours.get('a.tex'), `${old}more here\n`);
  assert.match(p.versions.at(-1)!['a.tex'], /typed here/);
  assert.deepEqual(r.lost, ['a.tex']);
});

test('an editor that adds text leaves no version, and one that knows the text may change it without a message', async () => {
  const p = pair({ 'a.tex': 'one\ntwo\n' });
  p.ours.set('a.tex', 'one\ntyped\ntwo\n');
  await p.run();
  for (const text of ['one\ntyped\ntwo\nthree', 'zero\none\ntyped\ntwo\nthree\nfour']) {
    p.theirs.set('a.tex', text);
    assert.deepEqual((await p.run()).lost, []);
  }
  assert.deepEqual(p.said, []);
  p.theirs.set('a.tex', 'zero\none\ntwo\nthree\nfour');
  assert.deepEqual((await p.run()).lost, []);
  assert.equal(p.versions[0]['a.tex'], 'zero\none\ntyped\ntwo\nthree\nfour');
});

test('a file that goes back to a text from long ago is said, and an undo in an editor is not', async () => {
  const p = pair({ 'a.tex': 'first\n' });
  let time = 1e12;
  const run = () => p.run({ now: () => new Date(time) });
  p.theirs.set('a.tex', 'second\n');
  await run();
  time += 5000;
  p.theirs.set('a.tex', 'first\n');
  assert.deepEqual((await run()).lost, []);
  p.theirs.set('a.tex', 'third\n');
  await run();
  time += 3e6;
  p.theirs.set('a.tex', 'first\n');
  assert.deepEqual((await run()).lost, ['a.tex']);
  assert.deepEqual(
    p.versions.map((v) => v['a.tex']),
    ['first\n', 'second\n', 'first\n', 'third\n'],
  );
});

test('when no version can be saved, the folder takes nothing away', async () => {
  const p = pair({ 'a.tex': 'one\n', 'b.tex': 'b\n', 'c.tex': 'c\n' });
  p.project.keep = async () => {
    throw new Error('The disk is full');
  };
  p.theirs.set('a.tex', 'two\n');
  assert.deepEqual((await p.run()).trouble, [{ path: 'a.tex', why: 'The disk is full' }]);
  p.theirs.delete('b.tex');
  await assert.rejects(p.run(), /The disk is full/);
  assert.deepEqual(Object.fromEntries(p.ours), { 'a.tex': 'one\n', 'b.tex': 'b\n', 'c.tex': 'c\n' });
});

test('whether a text still has all of another', () => {
  const has = (now: string, before: string) => stillHas(Buffer.from(now), Buffer.from(before));
  for (const [now, before] of [
    ['abc', 'ac'],
    ['a\nx\nb\ny\nc', 'a\nb\nc'],
    ['a', ''],
    ['aa', 'a'],
    ['x\na', 'a'],
  ])
    assert.ok(has(now, before), JSON.stringify([now, before]));
  for (const [now, before] of [
    ['', 'a'],
    ['b\na\n', 'a\nb\n'],
    ['p r e c i o u s', 'precious'],
    ['ab\ncd', 'ac\nbd'],
    ['a\nb', 'a\na'],
  ])
    assert.ok(!has(now, before), JSON.stringify([now, before]));
});

test('another disk in the place of the folder deletes nothing', async () => {
  const mine = { 'main.tex': 'main\n', 'ch/one.tex': 'one\n', 'ch/two.tex': 'two\n', 'ch/.gitkeep': '' };
  for (const [what, there, others] of [
    ['a strange file', { 'holiday.txt': 'x' }, true],
    ['a strange file and an empty one', { 'holiday.txt': 'x', 'ch/.gitkeep': '' }, true],
    ['another paper', { 'main.tex': 'of someone else\n', 'refs.bib': 'x' }, true],
    ['what a disk keeps for itself', { '.fseventsd/1': 'x', '.Trashes/501/x': 'x', 'System Volume Information/WPSettings.dat': 'x' }, false],
    ['settings of a sync app', { '.stignore': 'x', '.directory': 'x', 'lost+found/#1': 'x' }, false],
  ] as const) {
    const p = pair(mine);
    p.theirs.clear();
    for (const [f, t] of Object.entries(there)) p.theirs.set(f, t);
    await assert.rejects(p.run(), (e) => e instanceof FolderEmptied && e.others === others, what);
    assert.deepEqual(Object.fromEntries(p.ours), mine, what);
    assert.deepEqual(Object.fromEntries(p.theirs), there, what);
  }
  // All files moved into a folder of their own are still these files.
  const p = pair(mine);
  p.theirs.clear();
  for (const [f, t] of Object.entries(mine)) p.theirs.set(`src/${f}`, t);
  await p.run();
  assert.deepEqual([...p.ours.keys()].sort(), [...p.theirs.keys()].sort());
  // Every file has changed at once and two are gone, but they are still these files.
  const r = pair(mine);
  r.theirs.set('main.tex', 'main\nand more\n');
  r.theirs.delete('ch/one.tex');
  r.theirs.delete('ch/two.tex');
  await r.run();
  assert.deepEqual(Object.fromEntries(r.ours), { 'main.tex': 'main\nand more\n', 'ch/.gitkeep': '' });
  // Another paper of the same template is not, although most of its lines are the same.
  const same = Array.from({ length: 12 }, (_, i) => `\\usepackage{p${i}}\n`).join('');
  const s = pair({ ...mine, 'main.tex': `${same}my own words\n` });
  s.theirs.clear();
  s.theirs.set('main.tex', `${same}words of another paper\n`);
  s.theirs.set('fig.tex', 'x\n');
  const before = Object.fromEntries(s.ours);
  await assert.rejects(s.run(), (e) => e instanceof FolderEmptied && e.others);
  assert.deepEqual(Object.fromEntries(s.ours), before);
  // Nor when they have files in common that come with a template, or that people take from one paper to the next.
  for (const [what, common] of [
    ['a class', { 'revtex.cls': 'the class\n' }],
    ['a class, a style, a logo and the references', { 'revtex.cls': 'c\n', 'my.sty': 's\n', 'refs.bst': 'b\n', 'logo.pdf': 'l\n', 'refs.bib': 'r\n' }],
  ] as const) {
    const here = { ...common, 'main.tex': `${same}my own words\n`, 'ch/two.tex': 'two\n', 'ch/three.tex': 'three\n' };
    const u = pair(here);
    u.theirs.clear();
    for (const [f, t] of Object.entries({ ...common, 'main.tex': `${same}words of another paper\n`, 'fig.tex': 'x\n' })) u.theirs.set(f, t);
    await assert.rejects(u.run({ isText: (p) => !p.endsWith('.pdf') }), (e) => e instanceof FolderEmptied && e.others, what);
    assert.deepEqual(Object.fromEntries(u.ours), here, what);
  }
  // Somebody who tidies up their own paper isn't asked.
  for (const [what, gone, changed] of [
    ['chapters that went into the main file', ['ch/two.tex', 'ch/three.tex'], { 'main.tex': `${same}my own words\ntwo\nthree\n` }],
    ['pictures, while a chapter is as it was', ['a.pdf', 'b.pdf'], { 'main.tex': 'all new\n' }],
    ['pictures, while others are as they were', ['a.pdf', 'b.pdf'], { 'main.tex': 'all new\n', 'ch/two.tex': 'new\n', 'ch/three.tex': 'new too\n' }],
  ] as const) {
    const pics = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((x) => [`${x}.pdf`, `${x}\n`]));
    const u = pair({ ...pics, 'my.cls': 'c\n', 'main.tex': `${same}my own words\n`, 'ch/two.tex': 'two\n', 'ch/three.tex': 'three\n' });
    for (const f of gone) u.theirs.delete(f);
    for (const [f, t] of Object.entries(changed)) u.theirs.set(f, t);
    await u.run();
    for (const f of gone) assert.ok(!u.ours.has(f), what);
  }
  // So are they when all have other names too.
  const t = pair({ 'main.tex': 'one\ntwo\nthree\n' });
  t.theirs.clear();
  t.theirs.set('paper.tex', 'one\ntwo\nthree\nfour\n');
  await t.run();
  assert.deepEqual(Object.fromEntries(t.ours), { 'paper.tex': 'one\ntwo\nthree\nfour\n' });
  // Where it is known to be another folder, what it lacks is written there.
  const q = pair(mine);
  q.theirs.delete('ch/one.tex');
  await q.run({ another: true });
  assert.deepEqual(Object.fromEntries(q.theirs), mine);
});

test('what programs leave behind stays out, and a file of one’s own that only looks like it comes in', async () => {
  const left = [
    ...['main.dvi', 'main.ps', 'main.idx', 'main.ind', 'main.ilg', 'main.glg', 'main.fmt', 'main.synctex.gz(busy)', '_minted-main/a.pygtex', '_minted/b.data'],
    ...['main.lol', 'main-blx.bib', 'fig/a-eps-converted-to.pdf', '#main.tex#', 'ch/.main.tex.kate-swp', '.main.tex.swo', '.~lock.x.odt#', '.#main.tex'],
    ...['.goutputstream-X1', '4913', '.stignore', '.owncloudsync.log.1', '._main.tex', 'Icon\r'],
  ];
  const own = ['fig/plot.ps', 'style.ist', 'proof.thm', 'hash#1.tex', 'x4913', 'index.tex', '.latexmkrc', 'trash/a.tex'];
  const there = new Set(['main.tex', ...left, ...own]);
  assert.deepEqual(
    [...there].filter((f) => leftBehind(f, there)),
    left,
  );
  const p = pair({ 'main.tex': 'x\n' });
  for (const f of [...left, ...own]) p.theirs.set(f, 'x');
  await p.run();
  assert.deepEqual([...p.ours.keys()].sort(), ['main.tex', ...own].sort());
  for (const f of left) p.theirs.delete(f);
  await p.run();
  assert.deepEqual(p.said, []);
});

test('files that a program could run: nothing of them goes out, nothing new comes in, and one’s own change to an old one does', async () => {
  const old = { 'main.tex': 'x\n', 'a.py': 'a\n', 'b.py': 'b\n', 'c.py': 'c\n', 'd.py': 'd\n', 'e.py': 'e\n', 'f.py': 'f\n' };
  const p = pair(old);
  const apart = { apart: (f: string) => f.endsWith('.py') };
  p.ours.set('a.py', 'changed here\n');
  p.ours.delete('b.py');
  p.theirs.set('c.py', 'changed there\n');
  p.theirs.delete('d.py');
  p.ours.set('e.py', 'changed here\n');
  p.theirs.set('e.py', 'and there\n');
  p.ours.set('f.py', 'changed here\n');
  p.theirs.delete('f.py');
  p.ours.set('new here.py', '1\n');
  p.theirs.set('new there.py', '2\n');
  for (const f of [p.ours, p.theirs]) f.set('the same.py', '3\n');
  for (let i = 0; i < 2; i++) {
    const round = await p.run(apart);
    assert.deepEqual(round.apart, ['a.py', 'e.py', 'f.py', 'new here.py']);
    assert.deepEqual(round.outside, ['b.py', 'new there.py']);
  }
  assert.deepEqual(Object.fromEntries(p.ours), {
    ...{ 'main.tex': 'x\n', 'a.py': 'changed here\n', 'c.py': 'changed there\n', 'e.py': 'changed here\n', 'f.py': 'changed here\n' },
    ...{ 'new here.py': '1\n', 'the same.py': '3\n' },
  });
  assert.deepEqual(Object.fromEntries(p.theirs), {
    ...{ 'main.tex': 'x\n', 'a.py': 'a\n', 'b.py': 'b\n', 'c.py': 'changed there\n', 'e.py': 'and there\n' },
    ...{ 'new there.py': '2\n', 'the same.py': '3\n' },
  });
});

test('a name that a project cannot have is said', async () => {
  const p = pair({ 'main.tex': 'x\n' });
  p.theirs.set('back\\slash.tex', 'text\n');
  p.theirs.set('fine.tex', 'text\n');
  for (let i = 0; i < 2; i++)
    assert.deepEqual(
      (await p.run()).trouble.map((t) => t.path),
      ['back\\slash.tex'],
    );
  assert.deepEqual([...p.ours.keys()], ['main.tex', 'fine.tex']);
});
