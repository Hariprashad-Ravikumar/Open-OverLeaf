/** Remarks on the page in the edition without a server, with the TeX of this machine in the place of the one in the browser. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { Backend, FileAnswer, type Compiler } from '../client/src/local/backend';
import { memoryStore } from '../client/src/local/store';
import type { Built } from '../client/src/local/tex/latexmk';
import type { Note, NotesAnswer } from '../shared/notes';
import { tempDir } from './helpers';
import { dragged, wordsOf, type Word } from './paper';

class RealTex implements Compiler {
  dir = '';
  async compile(job: Parameters<Compiler['compile']>[0]): Promise<Built> {
    this.dir = await tempDir('ool-local-');
    const put = (f: string, data: Uint8Array) => (
      fs.mkdirSync(path.dirname(path.join(this.dir, f)), { recursive: true }),
      fs.writeFileSync(path.join(this.dir, f), data)
    );
    for (const [f, data] of job.files) put(f, data);
    const base = job.main.replace(/\.tex$/, '');
    for (let i = 0; i < 2; i++) spawnSync('pdflatex', ['-interaction=nonstopmode', '-synctex=1', job.main], { cwd: this.dir, stdio: 'ignore' });
    const read = (f: string) => (fs.existsSync(path.join(this.dir, f)) ? new Uint8Array(fs.readFileSync(path.join(this.dir, f))) : null);
    const sync = read(`${base}.synctex.gz`);
    return {
      pdf: read(`${base}.pdf`),
      synctex: sync && new Uint8Array(gzipSync(gunzipSync(sync).toString('latin1').replaceAll(this.dir.replaceAll('\\', '/'), '/work'))),
      log: fs.readFileSync(path.join(this.dir, `${base}.log`), 'latin1'),
      blg: '',
      output: '',
      aux: new Map([[`${base}.aux`, read(`${base}.aux`)!]]),
      read: [...job.files.keys()],
      part: null,
    };
  }
  stop() {}
}

const main = `\\documentclass{article}
\\begin{document}
\\section{Introduction}
The energy density of a field is what we measure, and the energy density of the
vacuum is small.
\\end{document}
`;

test('one person without a server selects words, rewrites a paragraph and takes the PDF along', async () => {
  const tex = new RealTex();
  const store = memoryStore();
  const b = await Backend.start(store, tex, [{ id: 'blank', name: 'Blank', description: '', group: '', main: 'main.tex', files: { 'main.tex': main } }], '1');
  const call = <T = any>(method: string, url: string, body?: unknown) => b.handle(method, url, body) as Promise<T>;
  const p = `/api/projects/${(await call('POST', '/api/projects', { name: 'Paper', template: 'blank' })).id}`;
  const notes = async () => (await call<NotesAnswer>('GET', `${p}/notes`)).notes;
  assert.deepEqual(await call('GET', `${p}/notes`), { build: null, notes: [] });
  assert.deepEqual(
    (await call<any[]>('GET', `${p}/outline`)).map((o) => [o.number, o.title, o.page]),
    [['1', 'Introduction', null]],
  );
  const { buildId } = await call('POST', `${p}/compile`, {});
  const page: Word[] = wordsOf(path.join(tex.dir, 'main.pdf'));
  assert.equal((await call<any[]>('GET', `${p}/outline`))[0].page, 1);
  // The pages know whether the text has changed since.
  const age = () => call<{ at: number; old: boolean }>('GET', `${p}/pages`);
  assert.deepEqual([(await age()).old, Date.now() - (await age()).at < 60_000], [false, true]);
  await call('PUT', `${p}/upload?path=main.tex`, new TextEncoder().encode(`${main}% later\n`));
  assert.equal((await age()).old, true);
  await call('PUT', `${p}/upload?path=main.tex`, new TextEncoder().encode(main));
  assert.equal((await age()).old, false);

  const { note, exact } = await call<{ note: Note; exact: boolean }>('POST', `${p}/notes`, { ...dragged(page, 'energy', 'density', 2), body: 'Which?' });
  assert.deepEqual([exact, note.file, note.line, note.words, note.boxes.length > 0], [true, 'main.tex', 4, 'energy density', true]);
  const whole = await call('POST', `${p}/notes`, { body: 'All fine' });
  assert.equal(whole.note.file, null);
  assert.equal((await call('GET', `${p}/notes`)).build, buildId);
  await assert.rejects(call('POST', `${p}/notes`, { body: '' }), /Write a comment/);
  await assert.rejects(call('POST', `${p}/comments`, { body: 'x', file: 'main.tex' }), /anchor/);
  await call('POST', `${p}/comments`, { threadId: note.id, body: 'This one.' });
  assert.deepEqual(
    (await notes()).map((n) => [n.file, n.replies!.length]),
    [
      [null, 0],
      ['main.tex', 1],
    ],
  );

  const para = await call('GET', `${p}/paragraph?${new URLSearchParams({ page: '1', x: String(page.at(-3)!.x), y: String(page.at(-3)!.y) })}`);
  assert.match(para.text, /^The energy[^]*small\.$/);
  const text = para.text.replace('small', 'tiny');
  const done = await call('POST', `${p}/paragraph`, { ...para, old: para.text, text });
  assert.deepEqual([done.suggested, done.text], [false, text]);
  await assert.rejects(call('POST', `${p}/paragraph`, { ...para, old: para.text, text }), (e: any) => e.status === 409);
  const more = await call('POST', `${p}/paragraph`, { ...done, old: text, text: `${text} Yes.` });
  await call('POST', `${p}/paragraph`, { ...more, old: more.text, text });
  assert.ok((await call<any[]>('GET', `${p}/history`)).some((v) => v.message === 'Before a change in main.tex'));
  await call('POST', `${p}/paragraph`, { ...done, old: text, text: text.replace('tiny', 'little'), suggest: true });
  assert.deepEqual((await notes()).map((n) => [n.kind, n.deleted, n.inserted]).at(-1), ['suggestion', 'tiny', 'little']);
  assert.deepEqual(await call('GET', `${p}/finished`), []);

  // Two paragraphs with the same words, and the open one changes meanwhile.
  await call('POST', `${p}/files`, { path: 'twins.tex', content: 'A\n\nThank you.\n\nB\n\nThank you.\n' });
  const [a, z] = [await call('GET', `${p}/paragraph?file=twins.tex&line=3`), await call('GET', `${p}/paragraph?file=twins.tex&line=7`)];
  await call('POST', `${p}/paragraph`, { ...a, old: a.text, text: 'Many thanks.' });
  await assert.rejects(call('POST', `${p}/paragraph`, { ...a, old: a.text, text: 'Thanks.' }), (e: any) => e.status === 409);
  assert.equal((await call('POST', `${p}/paragraph`, { ...z, old: z.text, text: 'Thanks, B.' })).line, 7);

  const clean = await call<FileAnswer>('GET', `${p}/output.pdf?clean=1`);
  fs.writeFileSync(path.join(tex.dir, 'clean.pdf'), clean.data as Uint8Array);
  assert.ok(
    wordsOf(path.join(tex.dir, 'clean.pdf')).some((w) => w.text === 'tiny.'),
    'without the suggestion',
  );
  await call('POST', `${p}/compile`, {});
  const md = await call<FileAnswer>('GET', `${p}/notes.md`);
  assert.match(String(md.data), /2 comments and 1 suggestion/);
  const pdf = await call<FileAnswer>('GET', `${p}/notes.pdf`);
  const doc = await getDocument({ data: new Uint8Array(pdf.data as Uint8Array), verbosity: 0 }).promise;
  assert.equal(doc.numPages, 2);
  const marks = (await (await doc.getPage(1)).getAnnotations()) as { subtype: string; rect: number[]; contentsObj: { str: string } }[];
  assert.deepEqual(marks.map((a) => a.subtype).sort(), ['Highlight', 'Highlight', 'Text']);
  // Without a reader of PDFs nobody knows which words of the line it is, so all of the line is marked.
  const one = marks.find((a) => a.contentsObj.str.startsWith('Which?'))!;
  const word = dragged(page, 'energy', 'energy', 2);
  assert.ok(one.rect[0] < word.x && one.rect[2] > word.x && one.rect[2] - one.rect[0] > 300, `${one.rect} for ${word.x}`);

  // All of it is still there after the page was closed.
  await b.flush();
  const again = await Backend.start(store, tex, [], '1');
  assert.equal(((await again.handle('GET', `${p}/notes`)) as NotesAnswer).notes.length, 3);
});

test('a comment can be corrected without a server too', async () => {
  const nothing = { compile: async () => Promise.reject(new Error('no TeX')), stop() {} } as any;
  const b = await Backend.start(
    memoryStore(),
    nothing,
    [{ id: 'blank', name: 'Blank', description: '', group: '', main: 'main.tex', files: { 'main.tex': 'x' } }],
    '1',
  );
  const p = `/api/projects/${((await b.handle('POST', '/api/projects', { name: 'P', template: 'blank' })) as any).id}`;
  const { note } = (await b.handle('POST', `${p}/notes`, { body: 'Fien' })) as any;
  await b.handle('PATCH', `${p}/comments/${note.id}`, { body: 'Fine' });
  const [c] = (await b.handle('GET', `${p}/comments`)) as any[];
  assert.equal(c.body, 'Fine');
  assert.ok(c.editedAt);
  await assert.rejects(b.handle('PATCH', `${p}/comments/${note.id}`, { body: '' }), /Write a comment/);
  assert.equal(((await b.handle('GET', `${p}/outcome`)) as any).comments.total, 0);
  // An answer to a comment that is dealt with opens it again.
  const states = async () => ((await b.handle('GET', `${p}/comments`)) as any[]).map((x) => x.resolved);
  await b.handle('POST', `${p}/comments/${note.id}/resolve`, { resolved: true });
  assert.deepEqual(await states(), [1]);
  await b.handle('POST', `${p}/comments`, { threadId: note.id, body: 'No, it is not.' });
  assert.deepEqual(await states(), [0, 0]);
});
