/** The part of the server that lives in the page, in the edition that has no server. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
import { Backend, FileAnswer, type Compiler, type TemplateSource } from '../client/src/local/backend';
import { memoryStore, type Store } from '../client/src/local/store';
import type { Built } from '../client/src/local/tex/latexmk';
import { unifiedDiff } from '../shared/textdiff';

const templates: TemplateSource[] = [
  { id: 'blank', name: 'Blank', description: '', main: 'main.tex', files: { 'main.tex': '\\title{{{TITLE}}}\\author{{{AUTHOR}}}' } },
  { id: 'two', name: 'Two', description: '', main: 'main.tex', files: { 'main.tex': '\\label{a}\\input{ch/one}\n', 'ch/one.tex': 'One two three\n' } },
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
async function start(store: Store = memoryStore()) {
  const tex = new Fake();
  const b = await Backend.start(store, tex, templates, '1');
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
  await s.call('PUT', `${p}/history/name`, { sha: first.sha, name: 'Draft' });
  await s.call('DELETE', `${p}/files?path=ch`);
  await s.call('POST', `${p}/history/restore`, { sha: first.sha });
  assert.equal(doc.getText('content').toString(), '\\label{a}\\input{ch/one}\n');
  assert.equal(await text(s, p, 'ch/one.tex'), 'One two three\n');
  const list = await s.call('GET', `${p}/history`);
  assert.equal(list.at(-1).name, 'Draft');
  assert.equal(list[0].message, 'Restored an older version');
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
  assert.deepEqual((await s.call('GET', `${p}/symbols`)).labels, [{ name: 'a', file: 'main.tex', line: 1 }]);
  assert.equal((await s.call('GET', `${p}/wordcount`)).words, 3);
  assert.ok((await s.call('GET', `${p}/submission`)).used.includes('main.tex'));
  const zip = unzipSync((await s.call<FileAnswer>('GET', `${p}/submission.zip`)).data as Uint8Array);
  assert.ok(zip['main.tex']);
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
