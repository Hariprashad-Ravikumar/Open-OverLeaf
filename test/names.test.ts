import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { badName, thingAt, usesOf } from '../shared/names.js';
import { matches, pattern } from '../shared/search.js';
import { client, signedIn, startServer, type Client } from './helpers.js';

const at = (marked: string) => {
  const t = thingAt(marked.replace('|', ''), marked.indexOf('|'));
  return t && [t.kind, t.name, t.defines];
};

test('the name under the cursor is found, in lists and over line breaks', () => {
  assert.deepEqual(at('See \\ref{sec:a|b}.'), ['label', 'sec:ab', false]);
  assert.deepEqual(at('See |\\ref{sec:a}.'), ['label', 'sec:a', false]);
  assert.deepEqual(at('See \\ref{sec:a}| there.'), ['label', 'sec:a', false]);
  assert.equal(at('S|ee \\ref{sec:a}.'), null);
  assert.deepEqual(at('\\cref{a, b|c,d}'), ['label', 'bc', false]);
  assert.deepEqual(at('\\citep[see][p. 3]{one,\n  tw|o}'), ['cite', 'two', false]);
  assert.deepEqual(at('\\label{eq:|x}'), ['label', 'eq:x', true]);
  assert.deepEqual(at('\\hyperref[sec:|a]{the text}'), ['label', 'sec:a', false]);
  assert.deepEqual(at('\\includegraphics[width=1cm]{a/b,|c.pdf}'), ['picture', 'a/b,c.pdf', false]);
  assert.deepEqual(at('\\input{chap|ters/one}'), ['file', 'chapters/one', false]);
  assert.deepEqual(at('  @article{no|ether,\n title={x}}'), ['cite', 'noether', true]);
  assert.equal(at('\\href{http://a|.b}{x}'), null);
  assert.equal(at('\\newcommand{\\x}[1]{\\ref{fig:#|1}}'), null);
});

const uses = (kind: 'label' | 'cite', name: string, text: string) =>
  matches(pattern({ query: usesOf(kind, name), regex: true, matchCase: true })!, text, 'NEW', true).map(
    (m) => text.slice(0, m.from) + '|' + text.slice(m.from),
  );

test('every use of a label counts and lookalikes do not', () => {
  for (const yes of [
    '\\label{a.b}',
    '\\ref{a.b}',
    '\\eqref{ a.b }',
    '\\Cref{x,a.b,y}',
    '\\crefrange{x}{a.b}',
    '\\crefrange{a.b}{x}',
    '\\hyperref[a.b]{text}',
    '\\begin{lstlisting}[caption=x, label={a.b}]',
    '\\ref*{a.b}',
  ])
    assert.equal(uses('label', 'a.b', yes).length, 1, yes);
  for (const no of ['\\ref{a.bc}', '\\ref{xa.b}', '\\ref{axb}', 'a.b', '\\cite{a.b}', '\\href{a.b}{x}', '\\textbf{a.b}', '\\ref{x} (a.b)', '\\ref{A.b}'])
    assert.equal(uses('label', 'a.b', no).length, 0, no);
});

test('every use of a citation key counts, in the text and in the .bib file', () => {
  for (const yes of [
    '\\cite{k-1}',
    '\\citep[see][3]{x, k-1}',
    '\\parencites{x}{k-1}',
    '\\nocite{k-1}',
    '@article{k-1,\n',
    '@Book( k-1 ,',
    '\\bibitem[K]{k-1}',
    'crossref = {k-1}',
    '\\Citet*{k-1,y}',
  ])
    assert.equal(uses('cite', 'k-1', yes).length, 1, yes);
  for (const no of ['\\cite{k-11}', '\\ref{k-1}', 'title={k-1}', '\\cite{x}{\\bf k-1}', '\\label{k-1}']) assert.equal(uses('cite', 'k-1', no).length, 0, no);
  assert.ok(usesOf('cite', 'x'.repeat(150)).length < 1000, 'fits in a search');
});

test('names that would break the text are refused', () => {
  for (const bad of ['', 'a}b', 'a,b', 'a%b', 'a\\b', ' a', 'a$b', '"a"']) assert.ok(badName(bad), bad);
  for (const good of ['sec:one-two_3', 'Noether+1918', 'fig 2', 'größe']) assert.equal(badName(good), null, good);
});

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let id: string;
before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper' }));
  const put = (f: string, text: string) => ada.call('PUT', `/api/projects/${id}/upload?path=${f}`, Buffer.from(text), true);
  await put('main.tex', '\\documentclass{article}\\begin{document}\\section{A}\\label{sec:a} \\ref{sec:a} \\input{b} \\cite{old,older}\\end{document}\n');
  await put('b.tex', 'As in \\cref{sec:a,sec:ab} and sec:a.\n');
  await put('refs.bib', '@article{old, title={old}}\n@article{older, title={x}}\n');
});
after(() => srv.stop());
const text = async (f: string) => (await ada.fetchRaw(`/api/projects/${id}/raw?path=${f}`)).text();

test('a rename reaches every file, with a version saved first', async () => {
  const body = { query: usesOf('label', 'sec:a'), regex: true, matchCase: true };
  const found = await ada.call('POST', `/api/projects/${id}/search`, body);
  assert.deepEqual([found.total, found.files], [3, 2]);
  assert.deepEqual(await ada.call('POST', `/api/projects/${id}/replace`, { ...body, replacement: 'sec:start' }), { replaced: 3, files: 2 });
  assert.match(await text('main.tex'), /\\label\{sec:start\} \\ref\{sec:start\}/);
  assert.equal(await text('b.tex'), 'As in \\cref{sec:start,sec:ab} and sec:a.\n');
  assert.ok((await ada.call('GET', `/api/projects/${id}/history`)).some((v: { message: string }) => /^Before replacing/.test(v.message)));
  await ada.call('POST', `/api/projects/${id}/replace`, { query: usesOf('cite', 'old'), regex: true, matchCase: true, replacement: 'new' });
  assert.match(await text('main.tex'), /\\cite\{new,older\}/);
  assert.equal(await text('refs.bib'), '@article{new, title={old}}\n@article{older, title={x}}\n');
});

test('a reviewer renames as suggestions, and a viewer cannot', async () => {
  const join = async (username: string, role: string) => {
    await ada.call('POST', '/api/admin/users', { username, name: username, password: 'correct horse' });
    const c = client(srv.base);
    await c.call('POST', '/api/login', { username, password: 'correct horse' });
    await ada.call('POST', `/api/projects/${id}/members`, { username, role });
    return c;
  };
  const body = { query: usesOf('label', 'sec:ab'), regex: true, matchCase: true, replacement: 'sec:b' };
  await assert.rejects((await join('vic', 'viewer')).call('POST', `/api/projects/${id}/replace`, body), /403/);
  assert.equal((await (await join('rev', 'reviewer')).call('POST', `/api/projects/${id}/replace`, body)).replaced, 1);
  const changes = await ada.call('GET', `/api/projects/${id}/changes`);
  assert.deepEqual(
    changes.map((c: { path: string }) => c.path),
    ['b.tex'],
  );
});
