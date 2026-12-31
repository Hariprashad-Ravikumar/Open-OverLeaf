/** Claims in the edition without a server. */
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { Backend, type Compiler } from '../client/src/local/backend';
import { memoryStore } from '../client/src/local/store';
import { applyTracked, settle } from '../shared/tracking.js';

const r = String.raw;
const MAIN = r`\documentclass{article}\begin{document}\begin{abstract}We find $g_A = 1.246(11)$.\end{abstract}
Our fit gives $g_A = 1.246(28)$. Others have $m = 5.5$~kg~\cite{a/b}. They say that all samples were heavier than the others before~\cite{a/b}.
\end{document}`;
const compiler = { stop() {} } as unknown as Compiler;
const template = {
  id: 'blank',
  name: 'Blank',
  description: '',
  group: 'Papers',
  main: 'main.tex',
  files: { 'main.tex': MAIN, 'r.bib': '@article{a/b, title={T}, author={Lee, A.}, year=2020, eprint={2001.00001}, archiveprefix={arXiv}}' },
};
const PAGES = ['Some words about samples. '.repeat(12), 'All samples were lighter than the others before. The mass is 5.5 g here. '.repeat(3)];

test('numbers are compared, and a PDF brings the text of a paper that stays after a reload', async () => {
  const store = memoryStore();
  let b = await Backend.start(store, compiler, [template], '1');
  const { id } = (await b.handle('POST', '/api/projects', { name: 'P', template: 'blank' })) as any;
  const p = `/api/projects/${id}`;
  const check = async () => (await b.handle('GET', `${p}/claims`)) as any;
  let s = await check();
  assert.match(s.own.rows[0].message, /^The abstract gives 1\.246\(11\)\. The text gives 1\.246\(28\)/);
  assert.deepEqual([s.fetching, s.model, s.papers[0].state], [null, null, 'needs a PDF'], 'a page can not read papers of arXiv');
  await assert.rejects(b.handle('POST', `${p}/claims/papers`, { keys: ['a/b'] }), /needs a server/);
  await assert.rejects(b.handle('PUT', `${p}/claims/paper?key=a%2Fb`, { pages: ['x'] }), /may be a scan/);
  await b.handle('PUT', `${p}/claims/paper?key=a%2Fb`, { pages: PAGES });
  b = await Backend.start(store, compiler, [template], '1');
  s = await check();
  assert.equal(s.papers[0].state, 'read');
  assert.equal(s.cited.rows[0].level, 'look');
  assert.equal(s.cited.rows[0].source.page, 2);
  assert.ok(!JSON.stringify(await b.handle('GET', `${p}/tree`)).includes('cited'));
  // Suggestions are read as if they were accepted, and it says how many there are.
  assert.equal(s.suggestions, 0);
  await b.handle('POST', `${p}/replace`, { query: '1.246(11)', replacement: '1.246(12)', suggest: true });
  s = await check();
  assert.equal(s.suggestions, 1);
  assert.match(s.own.rows[0].message, /^The abstract gives 1\.246\(12\)\./);
  // Accepted ones wait for nobody, and those that the text no longer has neither.
  const doc = await b.doc(id, 'main.tex');
  settle(doc, null, true);
  s = await check();
  assert.equal(s.suggestions, 0);
  assert.match(s.own.rows[0].message, /^The abstract gives 1\.246\(12\)\./);
  applyTracked(doc, [{ from: MAIN.indexOf('Others'), to: MAIN.indexOf('Others') + 6, insert: 'Some' }], { id: 'g', name: 'Emmy' });
  assert.equal((await check()).suggestions, 1);
  settle(doc, null, false);
  assert.equal((await check()).suggestions, 0);

  assert.equal(((await b.handle('GET', p)) as any).ai, false);
  await assert.rejects(b.handle('POST', `${p}/assist`, { task: 'rewrite', text: 'x' }), /under This browser/);
  await b.handle('DELETE', p);
  assert.deepEqual(await store.keys('cited/'), []);
});

test('the model of the person is asked by the page itself', async () => {
  const asked: any[] = [];
  const web = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      asked.push({ key: req.headers.authorization, body: JSON.parse(body) });
      const content = /compare one sentence/.test(body) ? '{"answer":"says otherwise","quote":"All samples were lighter than the others"}' : 'Better.';
      res.setHeader('content-type', 'application/json').end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
  });
  await new Promise<void>((go) => web.listen(0, '127.0.0.1', go));
  try {
    const store = memoryStore();
    let b = await Backend.start(store, compiler, [template], '1');
    const url = `http://127.0.0.1:${(web.address() as any).port}/v1`;
    await assert.rejects(b.handle('PUT', '/api/admin/ai', { url: 'ftp://x' }), /must start with http/);
    assert.deepEqual(await b.handle('PUT', '/api/admin/ai', { url: `${url}/`, model: 'small', key: 'k' }), {
      url,
      model: 'small',
      hasKey: true,
      enabled: true,
    });
    b = await Backend.start(store, compiler, [template], '1');
    const { id } = (await b.handle('POST', '/api/projects', { name: 'P', template: 'blank' })) as any;
    const p = `/api/projects/${id}`;
    assert.equal(((await b.handle('GET', p)) as any).ai, true);
    assert.deepEqual(await b.handle('POST', `${p}/assist`, { task: 'rewrite', text: 'x' }), { text: 'Better.' });
    assert.equal(asked[0].key, 'Bearer k');
    await b.handle('PUT', `${p}/claims/paper?key=a%2Fb`, { pages: PAGES });
    assert.equal(((await b.handle('GET', `${p}/claims`)) as any).questions, 1);
    let s = (await b.handle('POST', `${p}/claims/model`)) as any;
    while (s.running) (await new Promise((go) => setTimeout(go, 10)), (s = await b.handle('GET', `${p}/claims/model`)));
    assert.deepEqual([s.rows[0].answer, s.rows[0].page], ['says otherwise', 2]);
    await b.handle('PUT', '/api/admin/ai', { url: '', model: '', key: '' });
    assert.deepEqual(await store.keys('ai'), []);
  } finally {
    web.close();
  }
});
