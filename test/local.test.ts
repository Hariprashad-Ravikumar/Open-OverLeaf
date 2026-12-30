/** The part of the server that lives in the page, in the edition that has no server. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as Y from 'yjs';
import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
import { Backend, FileAnswer, type Compiler, type Others, type TemplateSource } from '../client/src/local/backend';
import { memoryStore, type Store } from '../client/src/local/store';
import type { Built } from '../client/src/local/tex/latexmk';
import { usesOf } from '../shared/names';
import { listChanges } from '../shared/tracking';
import { unifiedDiff } from '../shared/textdiff';
import { MoveRun } from '../client/src/move/run';
import { splitLetter } from '../shared/reply';
import { fromBytes } from '../shared/zip';

const templates: TemplateSource[] = [
  { id: 'blank', name: 'Blank', description: '', group: 'Papers', main: 'main.tex', files: { 'main.tex': '\\title{{{TITLE}}}\\author{{{AUTHOR}}}' } },
  {
    id: 'two',
    name: 'Two',
    description: '',
    group: 'Papers',
    main: 'main.tex',
    files: { 'main.tex': '\\label{a}\\input{ch/one}\n', 'ch/one.tex': 'One two three\n' },
  },
  {
    id: 'example',
    name: 'Example',
    description: '',
    group: 'More',
    main: 'main.tex',
    example: true,
    files: { 'main.tex': readFileSync('templates/example/main.tex', 'utf8') },
  },
];
const pdf = strToU8('%PDF-1.5');
class Fake implements Compiler {
  jobs: Parameters<Compiler['compile']>[0][] = [];
  answer: Partial<Built> = {};
  async compile(job: Parameters<Compiler['compile']>[0]): Promise<Built> {
    this.jobs.push(job);
    await new Promise((r) => setTimeout(r, 5));
    return {
      pdf,
      synctex: null,
      log: 'Output written on main.pdf (2 pages, 100 bytes).',
      blg: '',
      output: '',
      aux: new Map([['main.aux', strToU8('x')]]),
      read: ['main.tex'],
      part: null,
      ...this.answer,
    };
  }
  stop() {}
}
async function start(store: Store = memoryStore(), others?: Others) {
  const tex = new Fake();
  const b = await Backend.start(store, tex, templates, '1', others);
  const call = <T = any>(method: string, url: string, body?: unknown) => b.handle(method, url, body) as Promise<T>;
  return { b, tex, call, store };
}
const make = async (s: Awaited<ReturnType<typeof start>>, template = 'two') =>
  `/api/projects/${(await s.call('POST', '/api/projects', { name: 'Paper & co', template })).id}`;
const text = async (s: Awaited<ReturnType<typeof start>>, p: string, file: string) =>
  String((await s.call<FileAnswer>('GET', `${p}/raw?path=${encodeURIComponent(file)}`)).data);

test('a project made from a template is still there after the page is closed', async () => {
  const s = await start();
  await s.call('PATCH', '/api/me', { name: 'Ada' });
  const p = await make(s, 'blank');
  assert.equal(await text(s, p, 'main.tex'), '\\title{Paper \\& co}\\author{Ada}');
  const again = await start(s.store);
  assert.equal((await again.call('GET', p)).name, 'Paper & co');
  assert.equal((await again.call('GET', '/api/me')).user.name, 'Ada');
  assert.equal(await text(again, p, 'main.tex'), '\\title{Paper \\& co}\\author{Ada}');
});

test('typing is kept, with suggestions and all, and reaches a second view of the same file', async () => {
  const s = await start();
  const p = await make(s);
  const id = p.split('/').pop()!;
  const doc = await s.b.doc(id, 'ch/one.tex');
  assert.equal(doc, await s.b.doc(id, 'ch/one.tex'));
  doc.transact(() => doc.getText('content').insert(0, 'Zero '), 'editor');
  await s.call('POST', `${p}/replace`, { query: 'three', replacement: '3', suggest: true });
  await s.b.flush();
  const again = await start(s.store);
  const back = await again.b.doc(id, 'ch/one.tex');
  assert.match(back.getText('content').toString(), /^Zero One two /);
  assert.deepEqual(await again.call('GET', `${p}/changes`), await s.call('GET', `${p}/changes`));
  assert.equal((await again.call<{ path: string }[]>('GET', `${p}/changes`))[0].path, 'ch/one.tex');
});

test('files and folders are made, moved and deleted, and the main document and comments move along', async () => {
  const s = await start();
  const p = await make(s);
  await s.call('POST', `${p}/files`, { path: 'figs', type: 'folder' });
  await s.call('PUT', `${p}/upload?path=figs/a.png`, new Uint8Array([1, 2, 3]));
  await s.call('POST', `${p}/comments`, { body: 'Why?', file: 'ch/one.tex', anchor: '{}', quote: 'two' });
  await s.b.doc(p.split('/').pop()!, 'ch/one.tex');
  await s.call('POST', `${p}/rename`, { from: 'ch', to: 'chapters' });
  await s.call('POST', `${p}/rename`, { from: 'main.tex', to: 'paper.tex' });
  const info = await s.call('GET', p);
  assert.equal(info.mainFile, 'paper.tex');
  assert.deepEqual(
    info.tree.map((e: { path: string }) => e.path),
    ['chapters', 'chapters/one.tex', 'figs', 'figs/.gitkeep', 'figs/a.png', 'paper.tex'],
  );
  assert.equal((await s.call('GET', `${p}/comments`))[0].file, 'chapters/one.tex');
  assert.equal(await text(s, p, 'chapters/one.tex'), 'One two three\n');
  await assert.rejects(s.call('POST', `${p}/files`, { path: 'figs' }), /already exists/);
  await assert.rejects(s.call('POST', `${p}/files`, { path: '../x.tex' }), /Invalid path/);
  await s.call('DELETE', `${p}/files?path=figs`);
  assert.equal((await s.call('GET', `${p}/tree`)).length, 3);
});

test('an uploaded zip opens at its main document, and a download gives the same files back', async () => {
  const s = await start();
  const zip = zipSync({ 'thing/notes.tex': strToU8('x'), 'thing/paper.tex': strToU8('\\documentclass{article}'), 'thing/a.bin': new Uint8Array([0, 255]) });
  const { id } = await s.call('POST', '/api/projects/import-zip?name=Thing', zip);
  assert.equal((await s.call('GET', `/api/projects/${id}`)).mainFile, 'paper.tex');
  const out = unzipSync((await s.call<FileAnswer>('GET', `/api/projects/${id}/download.zip`)).data as Uint8Array);
  assert.deepEqual(Object.keys(out).sort(), ['a.bin', 'notes.tex', 'paper.tex']);
  assert.deepEqual([...out['a.bin']], [0, 255]);
  const all = unzipSync((await s.call<FileAnswer>('GET', '/api/backup.zip')).data as Uint8Array);
  assert.equal(strFromU8(unzipSync(all['Thing.zip'])['notes.tex']), 'x');
  await assert.rejects(s.call('POST', '/api/projects/import-zip', strToU8('no')), /not a valid zip/);
});

test('history keeps every version, shows what changed and brings one back', async () => {
  const s = await start();
  const p = await make(s);
  const doc = await s.b.doc(p.split('/').pop()!, 'main.tex');
  doc.transact(() => doc.getText('content').insert(0, 'New first line\n'), 'editor');
  const [now, first] = await s.call('GET', `${p}/history`);
  assert.deepEqual(now.files, [{ status: 'M', path: 'main.tex' }]);
  assert.equal(now.parent, first.sha);
  const diff = await s.call('GET', `${p}/history/diff?from=${first.sha}&to=${now.sha}&path=main.tex`);
  assert.equal(diff, '@@ -1,1 +1,2 @@\n+New first line\n \\label{a}\\input{ch/one}\n');
  assert.match(await s.call('GET', `${p}/history/diff?from=${first.sha}&to=${now.sha}&path=main.tex&whole=1`), /^@@ .*\n\+New first line\n/);
  assert.deepEqual(await s.call('GET', `${p}/history/changed?from=${first.sha}&to=${now.sha}`), [{ status: 'M', path: 'main.tex' }]);
  await assert.rejects(s.call('GET', `${p}/history/changed?from=${first.sha}&to=nothing`), /no such version/);
  const was = await s.call('GET', `${p}/history/file?sha=${first.sha}&path=main.tex`);
  assert.equal(strFromU8(was.data), '\\label{a}\\input{ch/one}\n');
  const zip = unzipSync((await s.call('GET', `${p}/history/version.zip?sha=${first.sha}`)).data);
  assert.equal(strFromU8(zip['main.tex']), '\\label{a}\\input{ch/one}\n');
  await s.call('PUT', `${p}/history/name`, { sha: first.sha, name: 'Draft' });
  await s.call('DELETE', `${p}/files?path=ch`);
  await s.call('POST', `${p}/history/restore`, { sha: first.sha });
  assert.equal(doc.getText('content').toString(), '\\label{a}\\input{ch/one}\n');
  assert.equal(await text(s, p, 'ch/one.tex'), 'One two three\n');
  const list = await s.call('GET', `${p}/history`);
  assert.equal(list.at(-1).name, 'Draft');
  assert.equal(list[0].message, 'Restored an older version');
});

test('a draft without pictures stays beside the paper', async () => {
  const s = await start();
  const { id } = await s.call('POST', '/api/projects', { name: 'Paper', template: 'blank' });
  const p = `/api/projects/${id}`;
  const parts: boolean[] = [];
  s.b.listen(id, (e) => e.type === 'compile' && parts.push(e.part as boolean));
  const whole = await s.call('POST', `${p}/compile`, {});
  const draft = await s.call('POST', `${p}/compile`, { draft: true });
  assert.deepEqual([whole.draft, draft.draft], [false, true]);
  assert.deepEqual(parts, [false, false, true, true]);
  assert.equal((await s.call('GET', `${p}/compile`)).buildId, whole.buildId);
  assert.equal(s.tex.jobs[1].draft, true);
});

test('a compile gives a PDF and its log, hands over what the last one left, and never runs twice at once', async () => {
  const s = await start();
  const p = await make(s);
  const seen: unknown[] = [];
  s.b.listen(p.split('/').pop()!, (e) => e.type === 'compile' && seen.push(e.state));
  const [a, b, c] = await Promise.all([s.call('POST', `${p}/compile`, {}), s.call('POST', `${p}/compile`, {}), s.call('POST', `${p}/compile`, {})]);
  assert.equal(a.status, 'success');
  assert.equal(a.pages, 2);
  assert.ok(b.pdf && c.pdf);
  assert.deepEqual(seen.slice(0, 3), ['running', 'done', 'running']);
  assert.deepEqual([...s.tex.jobs[1].aux.keys()], ['main.aux']);
  assert.equal((await s.call<FileAnswer>('GET', `${p}/output.pdf`)).data, pdf);
  s.tex.answer = { pdf: null, log: 'main.tex:1: Undefined control sequence.\nl.1 \\nope\n' };
  const bad = await s.call('POST', `${p}/compile`, {});
  assert.equal(bad.status, 'error');
  assert.equal(bad.entries[0].line, 1);
  assert.ok(bad.pdf, 'the last good pages stay');
  await s.call('PATCH', p, { compiler: 'xelatex' });
  assert.match((await s.call('POST', `${p}/compile`, {})).entries[0].message, /XeLaTeX does not run in the browser/);
});

test('search, autocomplete, word count and the submission package work without a server', async () => {
  const s = await start();
  const p = await make(s);
  assert.equal((await s.call('POST', `${p}/search`, { query: 'TWO' })).hits[0].file, 'ch/one.tex');
  assert.deepEqual((await s.call('GET', `${p}/symbols`)).labels, [{ name: 'a', file: 'main.tex', line: 1, kind: 'section', text: '' }]);
  assert.equal((await s.call('GET', `${p}/wordcount`)).words, 3);
  assert.ok((await s.call('GET', `${p}/submission`)).used.includes('main.tex'));
  const zip = unzipSync((await s.call<FileAnswer>('GET', `${p}/submission.zip`)).data as Uint8Array);
  assert.ok(zip['main.tex']);
});

test('a word goal is kept, a label is renamed everywhere, and labels know their numbers', async () => {
  const s = await start();
  const p = await make(s);
  await s.call('PATCH', p, { wordGoal: { words: 500, kind: 'limit' } });
  await assert.rejects(s.call('PATCH', p, { wordGoal: { words: -1 } }), /number of words/);
  assert.deepEqual((await (await start(s.store)).call('GET', p)).wordGoal, { words: 500, kind: 'limit' });
  assert.equal((await s.call('GET', `${p}/wordcount`)).each['ch/one.tex'].words, 3);
  s.tex.answer = { aux: new Map([['main.aux', strToU8('\\newlabel{a}{{4.2}{9}}')]]) };
  await s.call('POST', `${p}/compile`, {});
  const [label] = (await s.call('GET', `${p}/symbols`)).labels;
  assert.deepEqual([label.number, label.page], ['4.2', '9']);
  const uses = { query: usesOf('label', 'a'), regex: true, matchCase: true };
  assert.equal((await s.call('POST', `${p}/search`, uses)).total, 1);
  await s.call('POST', `${p}/replace`, { ...uses, replacement: 'b' });
  assert.match(await text(s, p, 'main.tex'), /^\\label\{b\}/);
});

test('the picture of the first page is kept for the projects page', async () => {
  const s = await start();
  const p = await make(s);
  await assert.rejects(s.call('GET', `${p}/thumb`), /No picture/);
  await s.call('PUT', `${p}/thumb`, new Uint8Array([1, 2]));
  const again = await start(s.store);
  assert.ok((await again.call('GET', '/api/projects'))[0].thumb);
  assert.deepEqual((await again.call<FileAnswer>('GET', `${p}/thumb`)).data, new Uint8Array([1, 2]));
});

test('a deleted project leaves nothing behind', async () => {
  const s = await start();
  const p = await make(s);
  await s.b.doc(p.split('/').pop()!, 'main.tex');
  await s.call('PUT', `${p}/thumb`, new Uint8Array([1]));
  await s.call('POST', `${p}/compile`, {});
  await s.call('DELETE', p);
  await s.b.flush();
  assert.deepEqual(await s.store.keys(''), []);
  await assert.rejects(s.call('GET', p), /not in this browser/);
});

test('a save that fails is reported and tried again', async () => {
  const store = memoryStore();
  const s = await start(store);
  const p = await make(s);
  const good = store.save;
  store.save = () => Promise.reject(new Error('full'));
  const told: string[] = [];
  s.b.onSaveError = (e) => told.push(e.message);
  const doc = await s.b.doc(p.split('/').pop()!, 'main.tex');
  doc.transact(() => doc.getText('content').insert(0, 'Kept '), 'editor');
  await assert.rejects(s.b.flush());
  assert.deepEqual(told, ['full']);
  store.save = good;
  await s.b.flush();
  const again = await start(store);
  assert.match(await text(again, p, 'main.tex'), /^Kept /);
});

test('a line diff reads like the one git prints', () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`);
  const a = lines(30);
  const b = [...a];
  b[4] = 'changed';
  b.splice(20, 1);
  assert.equal(
    unifiedDiff(a.join('\n') + '\n', b.join('\n') + '\n'),
    '@@ -2,7 +2,7 @@\n line 2\n line 3\n line 4\n-line 5\n+changed\n line 6\n line 7\n line 8\n@@ -18,7 +18,6 @@\n line 18\n line 19\n line 20\n-line 21\n line 22\n line 23\n line 24\n',
  );
  assert.equal(unifiedDiff('', 'a\n'), '@@ -0,0 +1,1 @@\n+a\n');
  assert.equal(unifiedDiff('a\n', 'a\n'), '');
});

/** A store that refuses anything bigger than this, and can be held back. */
function tight(limit: number) {
  const store = memoryStore();
  const real = store.save;
  const size = (v: unknown): number =>
    typeof v === 'string' || v instanceof Uint8Array ? v.length : v && typeof v === 'object' ? Object.values(v).reduce((n: number, x) => n + size(x), 0) : 0;
  const state = { limit, hold: null as Promise<void> | null };
  store.save = async (changes) => {
    const wait = state.hold;
    if (size(changes) > state.limit) {
      await wait;
      throw new Error('full');
    }
    await real(changes);
  };
  return { store, state };
}
const typeIn = async (s: Awaited<ReturnType<typeof start>>, p: string, file: string, what: string) => {
  const doc = await s.b.doc(p.split('/').pop()!, file);
  doc.transact(() => doc.getText('content').insert(0, what), 'editor');
};

test('a picture that does not fit is refused, and typing goes on being saved', async () => {
  const { store } = tight(5000);
  const s = await start(store);
  const p = await make(s);
  await typeIn(s, p, 'main.tex', 'ONE ');
  await assert.rejects(s.call('PUT', `${p}/upload?path=big.png`, new Uint8Array(6000)), /full/);
  await assert.rejects(s.call('POST', '/api/projects/import-zip?name=x', zipSync({ 'a.png': crypto.getRandomValues(new Uint8Array(6000)) })), /full/);
  assert.equal((await s.call('GET', '/api/projects')).length, 1);
  await typeIn(s, p, 'main.tex', 'TWO ');
  await s.b.flush();
  const again = await start(store);
  assert.match(await text(again, p, 'main.tex'), /^TWO ONE /);
  assert.ok(!(await again.call('GET', `${p}/tree`)).some((e: { path: string }) => e.path === 'big.png'));
});

test('a PDF that does not fit takes nothing with it', async () => {
  const { store } = tight(5000);
  const s = await start(store);
  const p = await make(s);
  s.tex.answer = { pdf: new Uint8Array(6000) };
  await s.call('POST', `${p}/compile`, {});
  await typeIn(s, p, 'main.tex', 'Kept ');
  await s.b.flush();
  assert.match(await text(await start(store), p, 'main.tex'), /^Kept /);
});

test('a save that fails late does not put old text over new text', async () => {
  const { store, state } = tight(1e9);
  const s = await start(store);
  const p = await make(s);
  await typeIn(s, p, 'main.tex', 'ONE ');
  let go = () => {};
  state.hold = new Promise((r) => (go = r));
  state.limit = 0;
  const first = s.b.flush().catch(() => {});
  await typeIn(s, p, 'main.tex', 'TWO ');
  go();
  await first;
  state.limit = 1e9;
  await s.b.flush();
  await s.b.flush();
  assert.match(await text(await start(store), p, 'main.tex'), /^TWO ONE /);
});

test('another tab hears about changes, and never writes an old copy over them', async () => {
  const store = memoryStore();
  const ears: ((id: string) => void)[] = [];
  const tab = (): Others => {
    let own: (id: string) => void;
    return { hear: (fn) => void ears.push((own = fn)), tell: (id) => ears.forEach((fn) => fn !== own && setTimeout(fn, 0, id)) };
  };
  const settle = () => new Promise((r) => setTimeout(r, 20));
  const one = await start(store, tab());
  const p = await make(one);
  const id = p.split('/').pop()!;
  const two = await start(store, tab());
  assert.match(await text(two, p, 'main.tex'), /label/);
  await typeIn(one, p, 'main.tex', 'An hour of work. ');
  await one.call('POST', `${p}/rename`, { from: 'ch/one.tex', to: 'ch/first.tex' });
  await one.call('PATCH', p, { mainFile: 'ch/first.tex' });
  await settle();
  await two.call('PUT', `${p}/tags`, { tags: ['x'] });
  await typeIn(two, p, 'main.tex', 'More. ');
  await two.b.flush();
  await settle();
  const three = await start(store);
  assert.match(await text(three, p, 'main.tex'), /^More\. An hour of work\. /);
  assert.equal((await three.call('GET', p)).mainFile, 'ch/first.tex');
  // Deleted there, gone here, and typing does not bring half of it back.
  const heard: unknown[] = [];
  one.b.listen(id, (e) => heard.push(e.type));
  const doc = await one.b.doc(id, 'main.tex');
  await two.call('DELETE', p);
  await settle();
  assert.ok(heard.includes('gone'));
  doc.transact(() => doc.getText('content').insert(0, 'x'), 'editor');
  await one.b.flush();
  assert.deepEqual(await store.keys(''), []);
});

test('a comment on a file nobody edited still knows its place after a reload', async () => {
  const s = await start();
  const p = await make(s);
  const id = p.split('/').pop()!;
  const words = (await s.b.doc(id, 'ch/one.tex')).getText('content');
  const at = JSON.stringify(Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(words, 4)));
  await s.call('POST', `${p}/comments`, { body: 'Why?', file: 'ch/one.tex', anchor: at, quote: 'two' });
  const again = await start(s.store);
  const doc = await again.b.doc(id, 'ch/one.tex');
  assert.equal(Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(JSON.parse(at)), doc)?.index, 4);
});

test('a file in an old encoding keeps its bytes until someone edits it', async () => {
  const s = await start();
  const p = await make(s);
  const bytes = new Uint8Array([99, 97, 102, 0xe9]);
  await s.call('PUT', `${p}/upload?path=old.tex`, bytes);
  assert.deepEqual((await s.call<FileAnswer>('GET', `${p}/raw?path=old.tex`)).data, bytes);
  assert.equal((await s.b.doc(p.split('/').pop()!, 'old.tex')).getText('content').toString(), 'café');
});

test('nothing goes inside a file', async () => {
  const s = await start();
  await assert.rejects(s.call('POST', `${await make(s)}/files`, { path: 'main.tex/x.tex' }), /is a file/);
});

test('a dropped backup brings every project back, and "compared with now" lists every file that changed', async () => {
  const s = await start();
  const p = await make(s);
  await make(s);
  const zip = (await s.call<FileAnswer>('GET', '/api/backup.zip')).data as Uint8Array;
  const other = await start();
  assert.deepEqual(await other.call('POST', '/api/projects/import-zip?name=backup', zip), { id: null, count: 2 });
  assert.equal((await other.call('GET', '/api/projects')).length, 2);
  const [first] = await s.call('GET', `${p}/history`);
  await typeIn(s, p, 'ch/one.tex', 'New. ');
  await s.call('DELETE', `${p}/files?path=main.tex`);
  assert.deepEqual(await s.call('GET', `${p}/history/changed?from=${first.sha}`), [
    { status: 'M', path: 'ch/one.tex' },
    { status: 'D', path: 'main.tex' },
  ]);
});

test('an older version in an old encoding replaces what is open in the editor', async () => {
  const s = await start();
  const p = await make(s);
  const id = p.split('/').pop()!;
  await s.call('PUT', `${p}/upload?path=old.tex`, new Uint8Array([99, 97, 102, 0xe9]));
  const [v] = await s.call('GET', `${p}/history`);
  await typeIn(s, p, 'old.tex', 'EDIT ');
  await s.call('POST', `${p}/history/restore`, { sha: v.sha, path: 'old.tex' });
  assert.equal((await s.b.doc(id, 'old.tex')).getText('content').toString(), 'café');
});

test('a full browser still lets go of a file', async () => {
  const { store, state } = tight(1e9);
  const s = await start(store);
  const p = await make(s);
  await s.call('PUT', `${p}/upload?path=big.png`, new Uint8Array(6000));
  state.limit = 5000;
  await s.call('DELETE', `${p}/files?path=big.png`);
  assert.ok(!(await s.call('GET', `${p}/tree`)).some((e: { path: string }) => e.path === 'big.png'));
});

test('a project goes into the archive and comes back, and stays there after a reload', async () => {
  const s = await start();
  const p = await make(s);
  assert.equal((await s.call('GET', '/api/projects'))[0].archived, false);
  assert.deepEqual(await s.call('PUT', `${p}/archive`, { archived: true }), { archived: true });
  const again = await start(s.store);
  assert.equal((await again.call('GET', '/api/projects'))[0].archived, true);
  await again.call('PUT', `${p}/archive`, { archived: false });
  assert.equal((await again.call('GET', '/api/projects'))[0].archived, false);
});

test('references: the check, its fixes, new entries and a library, all without a server', async () => {
  let hear: (id: string) => void = () => {};
  const told: string[] = [];
  const s = await start(memoryStore(), { tell: (id) => told.push(id), hear: (fn) => (hear = fn) });
  const p = await make(s, 'blank');
  const put = (file: string, body: string) => s.call('PUT', `${p}/upload?path=${file}`, strToU8(body));
  await put('main.tex', '\\cite{a,gone}\\bibliography{refs}');
  await put('refs.bib', '@article{a, title={One}, author={A, B}, journal={J}, year=2000}\n@article{b, title={Two}, author={A, B}, journal={J}, year=2000}\n');
  const r = await s.call('GET', `${p}/refs/check`);
  assert.deepEqual(
    r.findings.map((f: any) => `${f.kind} ${f.key}`),
    ['missing gone', 'unused b'],
  );
  assert.equal(r.online, null);
  await s.call('POST', `${p}/refs/fix`, { ids: [r.findings[1].id] });
  assert.equal(await text(s, p, 'refs.bib'), '@article{a, title={One}, author={A, B}, journal={J}, year=2000}\n');
  assert.ok((await s.call('GET', `${p}/history`)).some((v: any) => v.message === 'Before fixing references'));
  await assert.rejects(s.call('POST', `${p}/refs/fix`, { ids: [r.findings[1].id] }), /changed since the check/);

  assert.deepEqual(await s.call('POST', '/api/library', { bibtex: '@book{k, title={The TeXbook}, author={Knuth, D}, year=1984}' }), { added: 1, existing: 0 });
  assert.deepEqual(await s.call('POST', '/api/library', { project: p.split('/').pop(), file: 'refs.bib', key: 'a' }), { added: 1, existing: 0 });
  assert.ok(told.includes('library'));
  const again = await start(s.store);
  const { total, entries } = await again.call('GET', '/api/library?q=knuth');
  assert.deepEqual([total, entries.length, entries[0].title], [2, 1, 'The TeXbook']);
  const added = await s.call('POST', `${p}/refs/add`, { library: entries[0].id, suggest: true });
  assert.deepEqual(added, { key: 'k', existing: false, file: 'refs.bib', loaded: true, suggested: true });
  assert.equal((await s.call('GET', `${p}/changes`))[0].path, 'refs.bib');
  assert.equal((await s.call('POST', `${p}/refs/add`, { library: entries[0].id })).existing, true);
  assert.match((await s.call<FileAnswer>('GET', '/api/library.bib')).data as string, /@article\{a[^]*@book\{k/);
  await again.call('DELETE', `/api/library/${entries[0].id}`);
  hear('library');
  assert.equal((await s.call('GET', '/api/library')).total, 1);
  await assert.rejects(s.call('GET', '/api/papers?q=x'), /needs an Open-OverLeaf server/);

  const q = await make(s, 'blank');
  assert.deepEqual((await s.call('POST', `${q}/refs/add`, { bibtex: '@misc{m, title={M}, year=2001}' })).file, 'references.bib');
});

test('everything from Overleaf comes in here too, one project after another', async () => {
  const s = await start();
  const bundle = zipSync({
    'Thesis.zip': zipSync({ 'main.tex': strToU8('\\documentclass{article}') }),
    'Fonts.zip': zipSync({ 'paper.tex': strToU8('\\documentclass{article}\\usepackage{fontspec}') }),
  });
  const run = new MoveRun({
    send: async (name, zip) => s.call('POST', `/api/projects/import-zip?name=${encodeURIComponent(name)}`, await zip.read(0, zip.size)),
    compile: (id) => s.call('POST', `/api/projects/${id}/compile`, {}),
  });
  await run.add([{ name: 'Overleaf Projects (2 items).zip', data: fromBytes(bundle) }]);
  while (run.busy) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(
    run.items.map((i) => [i.name, i.state, i.verdict?.text]),
    [
      ['Thesis', 'done', 'PDF made, 2 pages'],
      ['Fonts', 'done', 'XeLaTeX does not run in the browser.'],
    ],
  );
  const info = await s.call('GET', `/api/projects/${run.items[1].id}`);
  assert.deepEqual([info.mainFile, info.compiler], ['paper.tex', 'xelatex']);
});

test('a file from another project here is a copy that can be fetched again', async () => {
  const s = await start();
  const paper = await make(s, 'blank');
  const shared = await make(s, 'blank');
  const from = shared.split('/').pop();
  await s.call('PUT', `${shared}/upload?path=all.bib`, strToU8('@book{one}'));
  const [link] = await s.call('POST', `${paper}/links`, { kind: 'project', project: from, file: 'all.bib', path: 'refs/all.bib' });
  assert.equal(link.label, 'Paper & co, all.bib');
  assert.equal(await text(s, paper, 'refs/all.bib'), '@book{one}');
  await new Promise((r) => setTimeout(r, 5));
  await s.call('PUT', `${shared}/upload?path=all.bib`, strToU8('@book{two}'));
  assert.equal((await s.call('GET', `${paper}/links`))[0].newer, true);
  await s.call('POST', `${paper}/links/${link.id}/refresh`);
  assert.equal(await text(s, paper, 'refs/all.bib'), '@book{two}');
  await assert.rejects(s.call('PUT', `${paper}/upload?path=refs/all.bib`, strToU8('mine')), /copy/);
  await s.call('POST', `${paper}/rename`, { from: 'refs', to: 'lit' });
  const again = await start(s.store);
  assert.equal((await again.call('GET', `${paper}/links`))[0].path, 'lit/all.bib');
  await again.call('DELETE', shared);
  await assert.rejects(again.call('POST', `${paper}/links/${link.id}/refresh`), /no longer in this browser/);
  assert.equal(await text(again, paper, 'lit/all.bib'), '@book{two}');
  assert.deepEqual(await again.call('DELETE', `${paper}/links/${link.id}`), []);
  await again.call('PUT', `${paper}/upload?path=lit/all.bib`, strToU8('mine'));
  await assert.rejects(again.call('POST', `${paper}/links`, { kind: 'url', url: 'https://example.org/a', path: 'a' }), /server/);
});

test('the check before submitting measures and hides names here too', async () => {
  const s = await start();
  const p = await make(s, 'blank');
  await s.call(
    'PUT',
    `${p}/upload?path=main.tex`,
    strToU8('\\documentclass{article}\\author{Ada Lovelace}\n% Ada\n\\begin{document}\\begin{abstract}A b c.\\end{abstract}Text\\end{document}'),
  );
  s.tex.answer = { log: '[1] (./main.bbl [2])\nOutput written on main.pdf (2 pages, 100 bytes).' };
  const r = await s.call('GET', `${p}/submission`);
  assert.deepEqual(r.measures, { pages: 2, refs: { page: 2, alone: false }, abstract: 3 });
  assert.deepEqual(r.blind.names, ['Ada Lovelace']);
  const blind = await s.call('GET', `${p}/submission?blind=1`);
  assert.equal(blind.anonymous.pdf, true);
  assert.equal(blind.anonymous.measures.pages, 2);
  assert.equal((await s.call<FileAnswer>('GET', `${p}/submission.pdf`)).name, 'anonymous.pdf');
  const zip = await s.call<FileAnswer>('GET', `${p}/submission.zip?blind=1`);
  assert.equal(zip.name, 'anonymous-source.zip');
  const main = strFromU8(unzipSync(zip.data as Uint8Array)['main.tex']);
  assert.match(main, /\\author\{Anonymous authors\}/);
  assert.doesNotMatch(main, /Ada/);
});

test('the package keeps the bytes of an old list of references, and an EPS picture that is not in the PDF is an error', async () => {
  const s = await start();
  const p = await make(s, 'blank');
  await s.call('PUT', `${p}/upload?path=main.tex`, strToU8('\\documentclass{article}\n\\begin{document}\n\\includegraphics{pic.eps}\n\\end{document}'));
  await s.call('PUT', `${p}/upload?path=pic.eps`, strToU8('%!PS'));
  const bbl = Uint8Array.from('\\bibitem{a} Poincar\xe9', (c) => c.charCodeAt(0));
  s.tex.answer = { read: ['main.tex', 'pic.eps'], aux: new Map([['main.bbl', bbl]]) };
  for (const how of ['', '?blind=1'])
    assert.deepEqual(unzipSync((await s.call<FileAnswer>('GET', `${p}/submission.zip${how}`)).data as Uint8Array)['main.bbl'], bbl);
  const r = await s.call('POST', `${p}/compile`, {});
  assert.deepEqual([r.status, r.entries[0].file, r.entries[0].line], ['failure', 'main.tex', 3]);
  assert.equal(r.entries[0].message, 'The picture pic.eps is not in the PDF, because TeX in the browser cannot read EPS files.');
  assert.equal((await s.call('POST', `${p}/compile`, { draft: true })).status, 'success');
});

test('answers to reviewers are kept in the browser, linked to changes and written as a letter', async () => {
  const s = await start();
  const p = await make(s);
  const { points } = await s.call('POST', `${p}/reply`, { points: splitLetter('Reviewer 1\n1. Fix it.\n2. Explain it.').points });
  assert.equal(points.length, 2);
  const [first] = await s.call('GET', `${p}/history`);
  await s.call('POST', `${p}/replace`, { query: 'two', replacement: '2' });
  const [change] = await s.call('GET', `${p}/reply/passages?from=${first.sha}`);
  assert.deepEqual(change, { file: 'ch/one.tex', line: 1, quote: 'One 2 three', was: 'One two three' });
  await s.call('POST', `${p}/replace`, { query: '2', replacement: 'II', suggest: true });
  assert.deepEqual(await s.call('GET', `${p}/reply/changes`), [{ file: 'ch/one.tex', line: 1, quote: 'II', was: '2', by: 'You' }]);
  await s.call('PATCH', `${p}/reply/${points[0].id}`, { version: 1, answer: 'Done.', links: [{ kind: 'version', ...change }] });
  await assert.rejects(s.call('PATCH', `${p}/reply/${points[0].id}`, { version: 1, answer: 'x' }), /changed this point/);
  const again = await start(s.store);
  assert.equal((await again.call('GET', `${p}/reply`)).points[0].answer, 'Done.');
  assert.deepEqual(await again.call('POST', `${p}/reply/export`, { file: 'response.tex' }), { path: 'response.tex', open: 1, stale: ['Reviewer 1, point 1'] });
  assert.match(await text(again, p, 'response.tex'), /One 2 three/);
  assert.equal((await again.call<FileAnswer>('GET', `${p}/reply/letter.pdf`)).type, 'application/pdf');
  assert.match(String((await again.call<FileAnswer>('GET', `${p}/reply/letter.md`)).data), /## Reviewer 1/);
  await again.call('DELETE', p);
  assert.deepEqual(await s.store.keys('reply/'), []);
});

test('the projects page knows words, pages, the last compile and what waits, after a reload too', async () => {
  const s = await start();
  const p = await make(s);
  const id = p.split('/').pop()!;
  const row = async (x = s) => (await x.call('GET', '/api/projects'))[0];
  const first = await row();
  assert.deepEqual([first.words, first.pages, first.compile, first.suggestions, first.remarks, first.visitedAt], [3, null, null, 0, 0, null]);
  const doc = await s.b.doc(id, 'ch/one.tex');
  doc.transact(() => doc.getText('content').insert(0, 'Zero '), 'editor');
  await s.call('POST', `${p}/replace`, { query: 'three', replacement: '3', suggest: true });
  const { threadId } = await s.call('POST', `${p}/comments`, { body: 'Why?', file: 'ch/one.tex', anchor: '{}', quote: 'two' });
  await s.call('POST', `${p}/comments`, { body: 'Because', threadId });
  await s.call('POST', `${p}/compile`, {});
  let now = await row();
  assert.deepEqual([now.words, now.pages, now.suggestions, now.remarks], [4, 2, 1, 1]);
  assert.equal(now.compile.state, 'success');
  await s.call('GET', p);
  await s.b.flush();
  const again = await start(s.store);
  now = await row(again);
  assert.deepEqual([now.words, now.pages, now.suggestions, now.remarks, now.visitedAt > 0], [4, 2, 1, 1, true]);
  await again.call('POST', `${p}/comments/${threadId}/resolve`, {});
  assert.equal((await row(again)).remarks, 0);
  await again.call('POST', `${p}/comments`, { body: 'Not quite', threadId });
  assert.equal((await row(again)).remarks, 1, 'an answer opens it again');
  await again.call('POST', `${p}/comments/${threadId}/resolve`, {});
  again.tex.answer = { pdf: null, log: '! Undefined control sequence.\nl.1 \\x\n' };
  await again.call('POST', `${p}/compile`, {});
  now = await row(again);
  assert.deepEqual([now.compile.state, now.pages], ['error', 2]);
});

test('some projects come as one zip of zips', async () => {
  const s = await start();
  const ids = [await make(s), await make(s), await make(s)].map((p) => p.split('/').pop());
  const out = unzipSync((await s.call<FileAnswer>('GET', `/api/projects.zip?ids=${ids[0]},${ids[2]}`)).data as Uint8Array);
  assert.deepEqual(Object.keys(out), ['Paper _ co.zip', 'Paper _ co 2.zip']);
  assert.ok(unzipSync(out['Paper _ co.zip'])['ch/one.tex']);
  await assert.rejects(s.call('GET', '/api/projects.zip?ids='), /Select a paper/);
  await assert.rejects(s.call('GET', '/api/projects.zip?ids=nothere'), /not in this browser/);
});

test('the example has a suggestion and two remarks in it here too, and they are there after a reload', async () => {
  const s = await start();
  assert.deepEqual(
    (await s.call('GET', '/api/templates')).map((t: { id: string }) => t.id),
    ['blank', 'two'],
  );
  const p = await make(s, 'example');
  const look = async (x: typeof s) => {
    const [row] = await x.call('GET', '/api/projects');
    assert.deepEqual([row.suggestions, row.remarks], [1, 2]);
    const remarks = await x.call('GET', `${p}/comments`);
    assert.deepEqual(
      remarks.map((c: { userName: string }) => c.userName),
      ['Open-OverLeaf', 'Open-OverLeaf'],
    );
    assert.match(await text(x, p, 'main.tex'), /half of its extra warmth/);
  };
  await look(s);
  await s.b.flush();
  await look(await start(s.store));
});

test('files from Windows and from before UTF-8 keep every letter, and change only once someone edits them', async () => {
  const s = await start();
  const main = '\\documentclass{article}\r\n\\usepackage[latin1]{inputenc}\r\nSchrödinger\r\n\\input{two}\r\n';
  const latin1 = (t: string) => new Uint8Array(Buffer.from(t, 'latin1'));
  const { id } = await s.call('POST', '/api/projects/import-zip?name=old', zipSync({ 'main.tex': latin1(main), 'two.tex': latin1('Poincaré\r\n') }));
  const p = `/api/projects/${id}`;
  const heard: any[] = [];
  s.b.listen(id, (e) => heard.push(e));
  const raw = async (f: string) => (await s.call<FileAnswer>('GET', `${p}/raw?path=${f}`)).data;
  const doc = await s.b.doc(id, 'main.tex');
  const content = doc.getText('content');
  assert.equal(content.toString(), main.replaceAll('\r', ''));
  assert.deepEqual(await raw('main.tex'), latin1(main), 'opening changes nothing');
  doc.transact(() => content.insert(content.toString().indexOf('Schr'), 'Dear '), 'editor');
  const now = main.replaceAll('\r', '').replace('Schr', 'Dear Schr').replace('latin1', 'utf8');
  assert.equal(content.toString(), now);
  assert.equal(await raw('main.tex'), now);
  assert.equal(await raw('two.tex'), 'Poincaré\n');
  assert.match(heard.find((e) => e.type === 'notice')?.text, /saved as UTF-8 now.*main\.tex.*History/);
  await s.call('POST', `${p}/compile`, {});
  assert.equal(strFromU8(s.tex.jobs.at(-1)!.files.get('two.tex')!), 'Poincaré\n');
  const history = await s.call('GET', `${p}/history`);
  const first = history.at(-1).sha;
  assert.match(await s.call('GET', `${p}/history/diff?from=${first}&path=main.tex`), /^-Schrödinger$[^]*^\+Dear Schrödinger$/m);
  assert.equal(await s.call('GET', `${p}/history/diff?from=${first}&path=two.tex`), '');
  // One file from back then fits the others as they are now. All of them are as they were.
  await s.call('POST', `${p}/history/restore`, { sha: first, path: 'two.tex' });
  assert.equal(await raw('two.tex'), 'Poincaré\n');
  await s.call('POST', `${p}/history/restore`, { sha: first });
  assert.deepEqual([await raw('main.tex'), await raw('two.tex')], [latin1(main), latin1('Poincaré\r\n')]);
  await s.b.flush();
  const again = await start(s.store);
  assert.equal((await again.b.doc(id, 'main.tex')).getText('content').toString(), main.replaceAll('\r', ''));
});

test('going back to a version takes away the suggestions of the files that change, and of files that go', async () => {
  const s = await start();
  const p = await make(s);
  const id = p.split('/').pop()!;
  const first = (await s.call('GET', `${p}/history`))[0].sha;
  await s.call('POST', `${p}/files`, { path: 'new.tex', content: 'Some words' });
  await s.call('POST', `${p}/replace`, { query: 'two |words', replacement: '', regex: true, suggest: true });
  assert.deepEqual(await s.call('GET', `${p}/changes`), [
    { path: 'ch/one.tex', count: 1 },
    { path: 'new.tex', count: 1 },
  ]);
  await s.b.flush();
  // Nobody has the files open.
  const again = await start(s.store);
  await again.call('POST', `${p}/history/restore`, { sha: first });
  assert.equal(await text(again, p, 'ch/one.tex'), 'One two three\n');
  assert.deepEqual(await again.call('GET', `${p}/changes`), []);
  await again.call('POST', `${p}/files`, { path: 'new.tex', content: 'Some words' });
  assert.deepEqual(listChanges(await again.b.doc(id, 'new.tex')), []);
  // A file that stays the same keeps what waits in it.
  await again.call('POST', `${p}/replace`, { query: 'words', replacement: 'things', suggest: true });
  const [now] = await again.call('GET', `${p}/history`);
  await again.call('POST', `${p}/files`, { path: 'more.tex', content: 'x' });
  await again.call('POST', `${p}/history/restore`, { sha: now.sha });
  assert.deepEqual(await again.call('GET', `${p}/changes`), [{ path: 'new.tex', count: 1 }]);
});

test('a copy keeps suggestions as suggestions', async () => {
  const s = await start();
  const p = await make(s);
  await s.call('POST', `${p}/replace`, { query: 'two', replacement: '2', suggest: true });
  const copy = `/api/projects/${(await s.call('POST', `${p}/copy`, {})).id}`;
  assert.deepEqual(await s.call('GET', `${copy}/changes`), [{ path: 'ch/one.tex', count: 1 }]);
  await s.b.flush();
  const again = await start(s.store);
  const second = `/api/projects/${(await again.call('POST', `${copy}/copy`, {})).id}`;
  const [c] = listChanges(await again.b.doc(second.split('/').pop()!, 'ch/one.tex'));
  assert.deepEqual([c.kind, c.deleted, c.inserted], ['replace', 'two', '2']);
  assert.equal((await again.call('GET', '/api/projects')).find((x: any) => second.endsWith(x.id)).suggestions, 1);
});
