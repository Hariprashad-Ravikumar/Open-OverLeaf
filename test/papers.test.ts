/** Checking references against Crossref, finding papers, and each person's library. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { Client } from './helpers.js';

const work = (doi: string, title: string, year: number, family: string, more = {}) => ({
  DOI: doi,
  title: [title],
  author: [{ given: 'A.', family }],
  issued: { 'date-parts': [[year, 4]] },
  type: 'journal-article',
  'container-title': ['Physical Review D'],
  ...more,
});
const works: Record<string, any> = {
  '10.1000/good': work('10.1000/good', 'A good paper', 2001, 'Good'),
  '10.1000/bad': work('10.1000/bad', 'RETRACTED: A bad paper', 2002, 'Bad', {
    'updated-by': [
      { DOI: '10.1000/bad-notice', type: 'retraction', source: 'publisher', label: 'Retraction' },
      { DOI: '10.1000/bad-notice', type: 'retraction', source: 'retraction-watch', label: 'Retraction' },
    ],
  }),
  '10.1000/pre': work('10.1000/pre', 'A preprint paper', 2003, 'Early', {
    type: 'posted-content',
    relation: { 'is-preprint-of': [{ 'id-type': 'doi', id: '10.1000/final', 'asserted-by': 'subject' }] },
  }),
};
const asked: { url: string; agent: string }[] = [];
let busy = 0;
let slow = 0;
const web = http.createServer(async (req, res) => {
  const url = new URL(req.url!, 'http://x');
  asked.push({ url: req.url!, agent: String(req.headers['user-agent']) });
  const json = (message: unknown) => (res.setHeader('content-type', 'application/json'), res.end(JSON.stringify({ status: 'ok', message })));
  if (busy > 0) return (busy--, (res.statusCode = 429), res.end('slow down'));
  if (slow) await new Promise((r) => setTimeout(r, slow));
  if (url.pathname.startsWith('/works/')) {
    const w = works[decodeURIComponent(url.pathname.slice(7)).toLowerCase()];
    if (w) return json(w);
  }
  if (url.pathname === '/works') {
    const q = url.searchParams.get('query.bibliographic') ?? '';
    if (/gravity/.test(q))
      return json({
        items: [work('10.1000/review', 'Waves of gravity', 1999, 'Reviewer'), work('10.1000/waves', 'Waves of <i>gravity</i> &amp; light', 1999, 'Weiss')],
      });
    if (url.searchParams.get('query.author') === 'Good') return json({ items: [works['10.1000/good'], works['10.1000/bad']] });
    return json({ items: [work('10.1000/frogs', 'Frogs', 2000, 'Frog')] });
  }
  if (url.pathname === '/api/query')
    return res.end(`<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom"><title>query</title>
<entry><id>http://arxiv.org/abs/1706.03762v7</id><published>2017-06-12T17:57:34Z</published><title>Attention Is All
  You Need</title><summary>x</summary><author><name>Ashish Vaswani</name></author><author><name>Noam Shazeer</name></author><author><name>Niki Parmar</name></author></entry>
<entry><id>http://arxiv.org/abs/hep-th/9711200v3</id><published>1997-11-27T00:00:00Z</published><title>The Large N Limit &lt;script&gt;</title><author><name>Juan Maldacena</name></author><arxiv:journal_ref>Adv. Theor. 2</arxiv:journal_ref></entry></feed>`);
  if (url.pathname === '/10.1000/good')
    return res.end('@article{Good_2001, title={A good paper}, DOI={10.1000/good}, journal={PRD}, author={Good, A.}, year={2001} }');
  res.statusCode = 404;
  res.end('Resource not found.');
});

let srv: any;
let ada: Client;
let bob: Client;
let id: string;
let p: string;
const read = async (file: string, who = ada) => who.call<string>('GET', `${p}/raw?path=${file}`);
const settle = async () => {
  for (;;) {
    const s = await ada.call('GET', `${p}/refs/online`);
    if (!s.running) return s;
    await new Promise((r) => setTimeout(r, 20));
  }
};
const BIB = `@article{good, title={A good paper}, author={Good, A.}, journal={PRD}, year=2001, doi={10.1000/good}}
@article{bad, title={A bad paper}, author={Bad, A.}, journal={PRD}, year=2002, doi={10.1000/bad}}
@article{pre, title={A preprint paper}, author={Early, A.}, journal={X}, year=2003, doi={10.1000/pre}}
@article{waves, title={Waves of gravity {\\&} light}, author={Weiss, R.}, journal={PRD}, year=1999}
@article{nowhere, title={A title nobody has heard of}, author={Nobody, N.}, journal={PRD}, year=2010}
@article{typo, title={Typed wrong}, author={Nobody, N.}, journal={PRD}, year=2010, doi={10.1000/typo}}
@article{onarxiv, title={Stored in another place}, author={Nobody, N.}, journal={X}, year=2020, doi={10.48550/arXiv.2001.00001}}
`;

before(async () => {
  await new Promise<void>((r) => web.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(web.address() as any).port}`;
  for (const k of ['CROSSREF', 'ARXIV', 'DOI']) process.env[`OPEN_OVERLEAF_${k}_API`] = base;
  const { startServer, signedIn } = await import('./helpers.js');
  srv = await startServer({ privateUrls: true });
  ada = await signedIn(srv.base, 'ada');
  await ada.call('POST', '/api/admin/users', { username: 'bob', name: 'Bob', password: 'correct horse' });
  bob = await signedIn(srv.base, 'bob', false);
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' }));
  p = `/api/projects/${id}`;
  await ada.call('PUT', `${p}/upload?path=main.tex`, '\\cite{good,bad,pre,waves,nowhere,typo,onarxiv,x}\n\\bibliography{refs,more}', true);
  await ada.call('PUT', `${p}/upload?path=refs.bib`, BIB, true);
});
after(async () => {
  await srv.stop();
  web.close();
});

test('the check works without asking anyone', async () => {
  const r = await ada.call('GET', `${p}/refs/check`);
  assert.equal(r.entries, 7);
  assert.deepEqual(
    r.findings.map((f: any) => f.key),
    ['x'],
  );
  assert.equal(r.online.at, null);
  assert.equal(asked.length, 0);
});

test('looking entries up at Crossref, with progress, and only once a week', async () => {
  busy = 1;
  const started = await ada.call('POST', `${p}/refs/online`);
  assert.deepEqual([started.running, started.total], [true, 6]);
  const done = await settle();
  assert.deepEqual([done.done, done.error], [6, null]);
  assert.ok(asked.every((a) => a.agent === 'Open-OverLeaf'));
  assert.ok(!asked.some((a) => a.url.includes('48550')));
  const { findings } = await ada.call('GET', `${p}/refs/check`);
  const of = (key: string) => findings.filter((f: any) => f.key === key);
  assert.deepEqual(of('good'), []);
  assert.equal(of('bad').length, 1);
  assert.deepEqual([of('bad')[0].kind, of('bad')[0].doi, of('bad')[0].file, of('bad')[0].line], ['retracted', '10.1000/bad-notice', 'refs.bib', 2]);
  assert.equal(of('pre')[0].doi, '10.1000/final');
  assert.equal(of('waves')[0].fix, 'Add the DOI 10.1000/waves');
  assert.match(of('nowhere')[0].text, /^Crossref has no record of this title/);
  assert.match(of('typo')[0].text, /^Crossref has no record of this DOI/);
  assert.deepEqual(of('onarxiv'), []);
  const before = asked.length;
  assert.equal((await ada.call('POST', `${p}/refs/online`)).total, 0);
  assert.equal(asked.length, before);
  // After a week the answers are old.
  const file = path.join(srv.dataDir, 'state', id, 'crossref.json');
  const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const k of Object.values(kept) as any[]) k.at -= 8 * 86_400_000;
  fs.writeFileSync(file, JSON.stringify(kept));
  assert.equal((await ada.call('GET', `${p}/refs/check`)).findings.length, 1);
  slow = 30;
  assert.equal((await ada.call('POST', `${p}/refs/online`)).total, 6);
  // It can be stopped, and keeps what it has.
  await new Promise((r) => setTimeout(r, 45));
  await ada.call('DELETE', `${p}/refs/online`);
  const stopped = await settle();
  assert.ok(stopped.done > 0 && stopped.done < 6, String(stopped.done));
  slow = 0;
  await ada.call('POST', `${p}/refs/online`);
  assert.equal((await settle()).done, 6 - stopped.done);
});

test('a server that stays busy ends the look-up with a plain sentence', async () => {
  await ada.call('PUT', `${p}/upload?path=more.bib`, '@article{x, title={One more paper here}, author={A, B}, journal={J}, year=2000}', true);
  busy = 9;
  await ada.call('POST', `${p}/refs/online`);
  assert.match((await settle()).error, /Crossref is busy\. Wait a few minutes/);
  busy = 0;
  await ada.call('DELETE', `${p}/files?path=more.bib`);
});

test('one press adds the DOI, after a point in the history to go back to', async () => {
  const { findings } = await ada.call('GET', `${p}/refs/check`);
  const f = findings.find((x: any) => x.key === 'waves');
  await assert.rejects(bob.call('POST', `${p}/refs/fix`, { ids: [f.id] }), /404/);
  assert.deepEqual(await ada.call('POST', `${p}/refs/fix`, { ids: [f.id] }), { fixed: 1, files: ['refs.bib'], suggested: false });
  assert.match(await read('refs.bib'), /year=1999, doi = \{10\.1000\/waves\}\}/);
  const history = await ada.call('GET', `${p}/history`);
  assert.ok(history.some((h: any) => h.message === 'Before fixing references'));
  await assert.rejects(ada.call('POST', `${p}/refs/fix`, { ids: [f.id] }), /409.*changed since the check/);
});

test('a reviewer’s fixes and new entries wait as suggestions, and a viewer changes nothing', async () => {
  await ada.call('PUT', `${p}/upload?path=refs.bib`, `${await read('refs.bib')}@article{spare, title={Spare}, author={A}, journal={J}, year=2000}\n`, true);
  await ada.call('POST', `${p}/members`, { username: 'bob', role: 'viewer' });
  const spare = (await bob.call('GET', `${p}/refs/check`)).findings.find((f: any) => f.key === 'spare');
  assert.equal(spare.kind, 'unused');
  const bibtex = '@article{new2020, title={A new one}, author={New, A.}, journal={J}, year=2020}';
  for (const [method, url, body] of [
    ['POST', '/refs/fix', { ids: [spare.id] }],
    ['POST', '/refs/online', {}],
    ['DELETE', '/refs/online', undefined],
    ['POST', '/refs/add', { file: 'refs.bib', bibtex }],
    ['POST', '/refs/lookup', { id: '10.1000/good' }],
  ] as const)
    await assert.rejects(bob.call(method, p + url, body), /403/, url);
  const { userId } = { userId: (await ada.call('GET', `${p}/members`)).find((m: any) => m.username === 'bob').id };
  await ada.call('PATCH', `${p}/members/${userId}`, { role: 'reviewer' });
  assert.equal((await bob.call('POST', `${p}/refs/fix`, { ids: [spare.id] })).suggested, true);
  const added = await bob.call('POST', `${p}/refs/add`, { bibtex });
  assert.deepEqual(added, { key: 'new2020', existing: false, file: 'refs.bib', loaded: true, suggested: true });
  assert.equal((await ada.call('GET', `${p}/changes`))[0].path, 'refs.bib');
  assert.ok((await ada.call('GET', `${p}/changes`))[0].count >= 1);
  await assert.rejects(bob.call('POST', `${p}/refs/add`, { file: 'none.bib', bibtex: bibtex.replaceAll('new', 'other') }), /403.*Ask the owner/);
});

test('a new entry goes to the file the paper loads, and never twice into a project', async () => {
  const { id: q } = await ada.call('POST', '/api/projects', { name: 'Two', template: 'blank' });
  const add = (body: object) => ada.call('POST', `/api/projects/${q}/refs/add`, body);
  await ada.call('PUT', `/api/projects/${q}/upload?path=main.tex`, '\\bibliography{lib/mine}', true);
  const one = '@article{a, title={First of all}, author={A, B}, journal={J}, year=2000}';
  assert.deepEqual(await add({ bibtex: one }), { key: 'a', existing: false, file: 'lib/mine.bib', loaded: true, suggested: false });
  assert.equal((await add({ bibtex: one.replace('{a,', '{b,'), file: 'other.bib' })).existing, true);
  assert.deepEqual((await add({ bibtex: one.replace('First', 'Second'), file: 'other.bib' })).key, 'aa');
  await assert.rejects(add({ bibtex: one, file: 'main.tex' }), /Pick a \.bib file/);
  await assert.rejects(add({ bibtex: one, file: '../x.bib' }), /400/);
  await assert.rejects(add({ bibtex: 'hello' }), /not a BibTeX entry/);
  const { files } = await ada.call('GET', `/api/projects/${q}/refs/files`);
  assert.deepEqual(files, [
    { path: 'lib/mine.bib', linked: false, loaded: true },
    { path: 'other.bib', linked: false, loaded: false },
  ]);
});

test('finding papers at Crossref and arXiv', async () => {
  const [a, b] = await ada.call('GET', '/api/papers?source=crossref&author=Good');
  assert.deepEqual(a, { id: '10.1000/good', title: 'A good paper', authors: 'Good', year: '2001', venue: 'Physical Review D', retracted: false });
  assert.equal(b.retracted, true);
  assert.equal((await ada.call('GET', '/api/papers?q=gravity'))[1].title, 'Waves of gravity & light');
  const list = await ada.call('GET', `/api/papers?source=arxiv&q=${encodeURIComponent('attention" OR all:x')}&author=Vaswani`);
  assert.match(asked.at(-1)!.url, /search_query=all:attention\+AND\+all:OR\+AND\+all:all\+AND\+all:x\+AND\+au:Vaswani&/);
  assert.deepEqual(list[0], {
    id: 'arXiv:1706.03762',
    title: 'Attention Is All You Need',
    authors: 'Vaswani et al.',
    year: '2017',
    venue: 'arXiv 1706.03762',
    retracted: false,
  });
  assert.deepEqual([list[1].id, list[1].title, list[1].venue], ['arXiv:hep-th/9711200', 'The Large N Limit <script>', 'Adv. Theor. 2']);
  await assert.rejects(ada.call('GET', '/api/papers?q='), /Type a few words/);
  const { client } = await import('./helpers.js');
  await assert.rejects(client(srv.base).call('GET', '/api/papers?q=x'), /401/);
  await assert.rejects(client(srv.base).call('GET', '/api/library'), /401/);
});

test('each person has a library of their own that works in every project', async () => {
  const lib = (who: Client, q = '') => who.call('GET', `/api/library?q=${q}`);
  assert.deepEqual(
    await ada.call('POST', '/api/library', {
      bibtex:
        '@string{prd = "Phys. Rev. D"} @article{n18, title={Invariante {V}ariationsprobleme}, author={N{\\"o}ther, E}, journal=prd, year=1918} @book{k, title={The TeXbook}, author={Knuth, D}, year=1984}',
    }),
    {
      added: 2,
      existing: 0,
    },
  );
  assert.deepEqual(
    await ada.call('POST', '/api/library', { bibtex: '@article{other, title={Invariante Variationsprobleme}, author={Nöther, E}, year=1918}' }),
    { added: 0, existing: 1 },
  );
  assert.deepEqual(await ada.call('POST', '/api/library', { id: 'https://doi.org/10.1000/good' }), { added: 1, existing: 0 });
  assert.deepEqual(await ada.call('POST', '/api/library', { project: id, file: 'refs.bib', key: 'waves' }), { added: 1, existing: 0 });
  await assert.rejects(ada.call('POST', '/api/library', { bibtex: 'nothing here' }), /no BibTeX entry/);
  const { id: secret } = await ada.call('POST', '/api/projects', { name: 'Secret', template: 'article' });
  await assert.rejects(bob.call('POST', '/api/library', { project: secret, file: 'references.bib', key: 'knuth1984' }), /404/);

  const hits = await lib(ada, 'nother');
  assert.equal(hits.total, 4);
  assert.deepEqual([hits.entries.length, hits.entries[0].key, hits.entries[0].venue], [1, 'n18', 'Phys. Rev. D']);
  assert.equal((await lib(bob)).total, 0);
  await assert.rejects(bob.call('DELETE', `/api/library/${hits.entries[0].id}`), /404/);
  await assert.rejects(bob.call('POST', `${p}/refs/add`, { library: hits.entries[0].id }), /404/);

  const { id: q } = await ada.call('POST', '/api/projects', { name: 'Three', template: 'blank' });
  const add = () => ada.call('POST', `/api/projects/${q}/refs/add`, { library: hits.entries[0].id });
  assert.deepEqual(await add(), { key: 'n18', existing: false, file: 'references.bib', loaded: false, suggested: false });
  assert.equal((await add()).existing, true);
  assert.match(await ada.call('GET', `/api/projects/${q}/raw?path=references.bib`), /journal = \{Phys\. Rev\. D\}/);
  assert.equal((await ada.call<string>('GET', '/api/library.bib')).match(/^@/gm)!.length, 4);
  const { bibtex } = await ada.call('DELETE', `/api/library/${hits.entries[0].id}`);
  assert.match(bibtex, /n18/);
  assert.equal((await lib(ada)).total, 3);
});
