/** Word, Markdown and web pages, in and out, with Pandoc. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { flatten } from '../shared/project.js';
import { client, startServer, tempDir, type Client } from './helpers.js';

const opts = { skip: spawnSync('pandoc', ['--version']).status === 0 ? false : 'pandoc is missing' };
let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let p: string;
const put = (file: string, body: string | Uint8Array) => ada.call('PUT', `${p}/upload?path=${encodeURIComponent(file)}`, body, true);
const get = async (url: string) => {
  const r = await ada.fetchRaw(url);
  return {
    status: r.status,
    type: r.headers.get('content-type')!,
    name: r.headers.get('content-disposition') ?? '',
    data: new Uint8Array(await r.arrayBuffer()),
  };
};

before(async () => {
  srv = await startServer();
  ada = client(srv.base);
  await ada.call('POST', '/api/setup', { username: 'ada', name: 'Ada', password: 'password1' });
  p = `/api/projects/${(await ada.call('POST', '/api/projects', { name: 'My paper', template: 'blank' })).id}`;
  await put(
    'main.tex',
    '\\documentclass{article}\n\\title{Pendulum}\n\\begin{document}\n\\maketitle\n\\section{Start}\nShown by \\cite{k}. \\input{ch/one}\n\\begin{equation} a = b \\end{equation}\n\\bibliography{refs}\n\\end{document}\n',
  );
  await put('ch/one.tex', 'A chapter in \\textbf{bold}.\n');
  await put('refs.bib', '@article{k, author={Huygens, Christiaan}, title={Clocks}, journal={J}, year={1673}}\n');
});
after(() => srv.stop());

test('a paper comes out as Word, with its chapters, formulas and references', opts, async () => {
  const r = await get(`${p}/export?to=docx`);
  assert.equal(r.status, 200, strFromU8(r.data).slice(0, 300));
  assert.match(r.type, /officedocument/);
  assert.match(r.name, /My%20paper\.docx/);
  const xml = strFromU8(unzipSync(r.data)['word/document.xml']);
  for (const part of ['Pendulum', 'Start', 'A chapter in', '<m:oMath', 'Huygens', '1673']) assert.ok(xml.includes(part), part);
});

test('Markdown and a single web page work too, and nothing else does', opts, async () => {
  assert.match(strFromU8((await get(`${p}/export?to=md`)).data), /# Start[^]*\*\*bold\*\*/);
  const html = await get(`${p}/export?to=html`);
  assert.match(strFromU8(html.data), /<h1[^>]*>Start/);
  assert.match(html.name, /^attachment/);
  assert.equal((await get(`${p}/export?to=pdf`)).status, 400);
});

test('a document cannot pull in files from the server', opts, async () => {
  const secret = path.join(await tempDir(), 'secret.tex');
  fs.writeFileSync(secret, 'TOPSECRET');
  await put('ch/one.tex', `\\input{${secret}} \\input{../../../../../../../../${secret}} Still here.\n`);
  const r = await get(`${p}/export?to=md`);
  assert.doesNotMatch(strFromU8(r.data), /TOPSECRET/);
});

test('a Word document becomes a project that compiles, pictures included', opts, async () => {
  const dir = await tempDir();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGP4z8CAB+GTG8HSALfKY52fTcuYAAAAAElFTkSuQmCC', 'base64');
  fs.writeFileSync(path.join(dir, 'a.png'), png);
  fs.writeFileSync(path.join(dir, 'a.md'), '---\ntitle: From Word\n---\n\n# Hello\n\nSome *text* and $x^2$.\n\n![A dot](a.png)\n');
  execFileSync('pandoc', ['a.md', '-o', 'a.docx'], { cwd: dir });
  const { id } = await ada.call('POST', '/api/projects/import-document?name=From%20Word.docx', fs.readFileSync(path.join(dir, 'a.docx')), true);
  const info = await ada.call('GET', `/api/projects/${id}`);
  assert.equal(info.name, 'From Word');
  assert.equal(info.mainFile, 'main.tex');
  assert.ok(
    info.tree.some((e: { path: string }) => /^media\/.*\.png$/.test(e.path)),
    JSON.stringify(info.tree),
  );
  const tex = await (await ada.fetchRaw(`/api/projects/${id}/raw?path=main.tex`)).text();
  assert.match(tex, /\\section\{Hello\}/);
  assert.match(tex, /\\includegraphics\[?.*\{media\//);
  assert.equal((await ada.call('POST', `/api/projects/${id}/compile`, {})).status, 'success');
});

test('a broken document says so', opts, async () => {
  await assert.rejects(ada.call('POST', '/api/projects/import-document?name=x.docx', 'not a document', true), /could not read/i);
  await assert.rejects(ada.call('POST', '/api/projects/import-document?name=x.exe', 'x', true), /Word, OpenDocument or Markdown/);
});

test('a paper in a folder comes out with its chapters', opts, async () => {
  const q = `/api/projects/${(await ada.call('POST', '/api/projects', { name: 'Deep', template: 'blank' })).id}`;
  const upload = (file: string, body: string) => ada.call('PUT', `${q}/upload?path=${encodeURIComponent(file)}`, body, true);
  await upload('paper/main.tex', '\\documentclass{article}\\begin{document}Top. \\input{sec/one}\n% \\input{sec/none}\n\\end{document}');
  await upload('paper/sec/one.tex', 'Chapter one. \\input{sec/two}');
  await upload('paper/sec/two.tex', 'Part two.');
  await ada.call('PATCH', q, { mainFile: 'paper/main.tex' });
  assert.match(strFromU8((await get(`${q}/export?to=md`)).data), /Top\. Chapter one\. Part two\./);
});

test('a document cannot make the server fetch an address', opts, async () => {
  let asked = 0;
  const other = http.createServer((_q, r) => (asked++, r.end('SECRET'))).listen(0, '127.0.0.1');
  await new Promise((r) => other.once('listening', r));
  const url = `http://127.0.0.1:${(other.address() as AddressInfo).port}/a.png`;
  await put('ch/one.tex', `\\includegraphics{${url}} Here.\n`);
  assert.match(strFromU8((await get(`${p}/export?to=html`)).data), /Here\./);
  await ada.call('POST', '/api/projects/import-document?name=a.md', `![x](${url})\n`, true).catch(() => {});
  other.close();
  assert.equal(asked, 0);
});

test('chapters that are documents of their own, and ones that hold each other', () => {
  const files: Record<string, string> = {
    'main.tex': 'Top \\subfile{one} \\input{two} % \\input{three}\n',
    'one.tex': '\\documentclass[main]{subfiles}\\begin{document}One\\end{document}',
    'two.tex': 'Two \\input{main} \\input{two}',
  };
  assert.equal(
    flatten('main.tex', (f) => files[f] ?? null),
    'Top One Two \\input{main} \\input{two} % \\input{three}\n',
  );
  const wide = (f: string) => (/^\d+\.tex$/.test(f) ? `x \\input{${Number.parseInt(f) + 1}}`.repeat(9) : null);
  assert.throws(() => flatten('1.tex', wide), /too long/);
});
