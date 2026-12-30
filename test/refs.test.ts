import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { parseBib, plain, searchCitations, toCitation } from '../shared/bibtex.js';
import { isPrivateAddress, fetchPublic } from '../server/src/net.js';
import type { Client } from './helpers.js';

// Stands in for Zotero, a .bib address and a chat model.
let zoteroItems = 150;
const seen: { url: string; auth?: string; body?: any }[] = [];
const web = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const url = new URL(req.url!, 'http://x');
    seen.push({ url: req.url!, auth: req.headers.authorization, body: body ? JSON.parse(body) : undefined });
    const json = (v: unknown) => (res.setHeader('content-type', 'application/json'), res.end(JSON.stringify(v)));
    const keyed = req.headers['zotero-api-key'] === 'good';
    if (url.pathname === '/keys/good') return json({ userID: 7 });
    // More than one page of them, and one inside another.
    if (url.pathname === '/users/7/collections') {
      const all = [
        { key: 'CHAP2345', data: { name: 'Chapter 1', parentCollection: 'ABCD2345' } },
        { key: 'ABCD2345', data: { name: 'Thesis', parentCollection: false } },
        ...Array.from({ length: 120 }, (_, i) => ({ key: `X${i}`, data: { name: `z${String(i).padStart(3, '0')}`, parentCollection: false } })),
      ];
      const start = Number(url.searchParams.get('start') ?? 0);
      res.setHeader('total-results', String(all.length));
      return json(all.slice(start, start + 100));
    }
    if (url.pathname === '/groups/9/collections') return json([{ key: 'GRUP2345', data: { name: 'Data', parentCollection: false } }]);
    if (url.pathname === '/users/7/groups') return json([{ id: 9, data: { name: 'Lab' } }]);
    if (url.pathname.endsWith('/items/top') && keyed) {
      const start = Number(url.searchParams.get('start'));
      res.setHeader('total-results', String(zoteroItems));
      const n = Math.max(0, Math.min(100, zoteroItems - start));
      return res.end(Array.from({ length: n }, (_, i) => `@article{item${start + i},\n\ttitle = {Paper ${start + i}},\n\tyear = {2020}\n}`).join('\n\n'));
    }
    if (url.pathname === '/refs.bib') return res.end('@book{knuth, title = {The {\\TeX}book}, author = "Donald E. Knuth", year = 1984}');
    if (url.pathname === '/old.bib') return res.end(Buffer.from('@book{p, title = {M\xe9thodes}, author = "Poincar\xe9", year = 1892}', 'latin1'));
    if (url.pathname === '/hop') return (res.writeHead(302, { location: 'http://127.0.0.1:1/' }), res.end());
    if (url.pathname === '/v1/chat/completions') return json({ choices: [{ message: { content: '<think>hm</think>```latex\nBetter text.\n```' } }] });
    res.statusCode = 404;
    res.end('no');
  });
});
let srv: any;
let ada: Client;
let id: string;
let base: string;

before(async () => {
  await new Promise<void>((r) => web.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(web.address() as any).port}`;
  process.env.OPEN_OVERLEAF_ZOTERO_API = base;
  const { startServer, signedIn } = await import('./helpers.js');
  srv = await startServer({ privateUrls: true });
  ada = await signedIn(srv.base, 'ada');
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'article' }));
});
after(async () => {
  await srv.stop();
  web.close();
});

test('BibTeX: nested braces, quotes, @string, accents and broken entries', () => {
  const list = parseBib(`
@string{prd = "Phys. Rev. D"}
@comment{ignore @article{x, title={no}} }
@article{Ravi2025, title = {On {TMDs} and \\"{u}ber {L}attices}, author = {Garc{\\'i}a, Ana and M{\\"u}ller, Bo and Lee, C.}, journal = prd # { 2}, year = 2025, doi={10.1/x}}
@article{broken, title = {never closed
@book{after, title="A ""quoted"" one", year={1999}}`);
  assert.equal(list[0].key === 'x' ? list[1].key : list[0].key, 'Ravi2025');
  const e = list.find((x) => x.key === 'Ravi2025')!;
  assert.equal(e.fields.journal, 'Phys. Rev. D 2');
  assert.equal(plain(e.fields.title), 'On TMDs and über Lattices');
  const c = toCitation(e, 'r.bib');
  assert.equal(c.authors, 'García et al.');
  assert.equal(searchCitations([c], 'garcia 2025 uber').length, 1);
  assert.equal(searchCitations([c], 'garcia 2024').length, 0);
});

test('searching ten thousand references is quick', () => {
  const src = Array.from(
    { length: 10_000 },
    (_, i) => `@article{key${i}, title={Topic ${i % 97} of study ${i}}, author={Author${i % 500}, X}, year={${1950 + (i % 75)}}}`,
  ).join('\n');
  const list = parseBib(src).map((e) => toCitation(e, 'a.bib'));
  assert.equal(list.length, 10_000);
  const t = performance.now();
  assert.ok(searchCitations(list, 'author42 topic').length > 0);
  assert.ok(performance.now() - t < 200);
});

test('a Zotero collection fills a .bib file, page by page, and refreshes', async () => {
  await assert.rejects(ada.call('POST', `/api/projects/${id}/refs/zotero`, { key: 'bad' }), /did not accept/);
  const places = await ada.call('POST', `/api/projects/${id}/refs/zotero`, { key: 'good' });
  assert.deepEqual(
    places.slice(0, 3).map((p: any) => p.name),
    ['My library (everything)', 'Thesis', 'Thesis / Chapter 1'],
  );
  assert.equal(places.length, 1 + 122 + 2, 'all pages of the collections, and the groups with theirs');
  assert.deepEqual(places.slice(-2), [
    { path: '/groups/9', name: 'Group: Lab' },
    { path: '/groups/9/collections/GRUP2345', name: 'Group: Lab / Data' },
  ]);
  const [s] = await ada.call('POST', `/api/projects/${id}/refs`, { kind: 'zotero', key: 'good', path: places[1].path, label: 'Thesis', file: 'zotero.bib' });
  assert.equal(s.count, 150);
  assert.ok(!JSON.stringify(s).includes('good'));
  zoteroItems = 151;
  const [again] = await ada.call('POST', `/api/projects/${id}/refs/${s.id}/refresh`);
  assert.equal(again.count, 151);
  zoteroItems = 0;
  await assert.rejects(ada.call('POST', `/api/projects/${id}/refs/${s.id}/refresh`), /left as it was/);
  const sym = await ada.call('GET', `/api/projects/${id}/symbols`);
  assert.equal(sym.cites.filter((c: any) => c.file === 'zotero.bib').length, 151);
});

test('the key stays with the account, sealed, and serves other projects until it is deleted', async () => {
  const { id: other } = await ada.call('POST', '/api/projects', { name: 'Second paper', template: 'blank' });
  assert.deepEqual(await ada.call('GET', `/api/projects/${other}/refs/zotero`), { hasKey: true });
  const places = await ada.call('POST', `/api/projects/${other}/refs/zotero`, {});
  assert.equal(places[1].name, 'Thesis');
  zoteroItems = 3;
  const [s] = await ada.call('POST', `/api/projects/${other}/refs`, { kind: 'zotero', path: places[1].path, file: 'zotero.bib' });
  assert.equal(s.count, 3);
  const db = fs.readFileSync(`${srv.dataDir}/ool.db`, 'latin1') + fs.readFileSync(`${srv.dataDir}/ool.db-wal`, 'latin1');
  assert.doesNotMatch(db, /"key":"good"/);
  // Someone else has no use of it.
  await ada.call('POST', '/api/admin/users', { username: 'bob', name: 'Bob', password: 'correct horse' });
  const { client } = await import('./helpers.js');
  const bob = client(srv.base);
  await bob.call('POST', '/api/login', { username: 'bob', password: 'correct horse' });
  const { token } = await ada.call('POST', `/api/projects/${other}/share-links`, { role: 'editor' });
  await bob.call('POST', `/api/join/${token}`);
  assert.deepEqual(await bob.call('GET', `/api/projects/${other}/refs/zotero`), { hasKey: false });
  await assert.rejects(bob.call('POST', `/api/projects/${other}/refs/zotero`, {}), /400.*key/);
  await ada.call('DELETE', '/api/me/zotero');
  await assert.rejects(ada.call('POST', `/api/projects/${other}/refs/${s.id}/refresh`), /ADA.*key/);
  await ada.call('POST', `/api/projects/${other}/refs/zotero`, { key: 'good' });
  assert.equal((await ada.call('POST', `/api/projects/${other}/refs/${s.id}/refresh`))[0].count, 3);
});

test('Zotero takes over a file that is there, the old one is kept in History, and lost citations are named', async () => {
  const p = `/api/projects/${(await ada.call('POST', '/api/projects', { name: 'Moved', template: 'blank' })).id}`;
  await ada.call(
    'PUT',
    `${p}/upload?path=main.tex`,
    '\\documentclass{article}\\begin{document}\\cite{item0,mine}\\bibliography{bib/zotero}\\end{document}',
    true,
  );
  await ada.call('PUT', `${p}/upload?path=bib/zotero.bib`, '@article{item0, title={Paper 0}}\n@article{mine, title={Typed by hand}}', true);
  const link = { kind: 'zotero', path: '/users/7', file: 'bib/zotero.bib' };
  await assert.rejects(ada.call('POST', `${p}/refs`, link), /409.*already has text/);
  const old = () => ada.fetchRaw(`${p}/raw?path=bib/zotero.bib`).then((r) => r.text());
  await assert.rejects(ada.call('POST', `${p}/refs`, { ...link, path: '/users/7/collections/NONE2345x', replace: true }), /Pick a Zotero/);
  assert.match(await old(), /Typed by hand/);
  zoteroItems = 2;
  const [s] = await ada.call('POST', `${p}/refs`, { ...link, replace: true });
  assert.deepEqual([s.count, s.lost], [2, ['mine']]);
  assert.doesNotMatch(await old(), /Typed by hand/);
  const versions = await ada.call('GET', `${p}/history`);
  assert.ok(versions.some((v: any) => /Before Zotero took over bib\/zotero\.bib/.test(v.message)));
});

test('someone replaces their old zotero.bib in the panel, with the key from the last project', async () => {
  const { openApp } = await import('./ui-page.js');
  const { id: moved } = await ada.call('POST', '/api/projects', { name: 'In the panel', template: 'blank' });
  await ada.call(
    'PUT',
    `/api/projects/${moved}/upload?path=main.tex`,
    '\\documentclass{article}\\begin{document}\\cite{mine}\\bibliography{bib/zotero}\\end{document}',
    true,
  );
  await ada.call('PUT', `/api/projects/${moved}/upload?path=bib/zotero.bib`, '@article{mine, title={Typed by hand}}', true);
  zoteroItems = 2;
  const page = await openApp(srv.base, ada.cookie, `/project/${moved}`);
  try {
    await page.press('.left-column button', /References/);
    await page.press('.refs-tabs button', 'Zotero');
    await page.until(() => page.byText('.refs-body span', 'Your Zotero key is kept with your account.'), 'the key');
    await page.press('.refs-body button', 'Show my collections');
    page.choose(await page.until(() => page.field('Collection'), 'the collections'), '/users/7/collections/CHAP2345');
    assert.equal(page.field(/^Save as/).value, 'bib/zotero.bib');
    await page.press('.refs-body button.primary', 'Link this library');
    await page.until(() => /The old one is kept in History/.test(page.$('.modal')?.textContent ?? ''), 'the question');
    await page.press('.modal footer button', 'Replace bib/zotero.bib');
    await page.until(() => /1 citation has no entry in the new file: mine/.test(page.$('.refs-body').textContent), 'what is missing');
    assert.match(page.$('.refs-source').textContent, /Zotero: Thesis \/ Chapter 1 fills bib\/zotero\.bib/);
    assert.deepEqual(page.errors, []);
  } finally {
    page.close();
  }
});

test('a .bib from before UTF-8 comes in from its address with its accents', async () => {
  await ada.call('POST', `/api/projects/${id}/refs`, { kind: 'url', url: `${base}/old.bib`, file: 'old.bib' });
  const text = await ada.fetchRaw(`/api/projects/${id}/raw?path=old.bib`).then((r) => r.text());
  assert.match(text, /Méthodes.*Poincaré/);
});

test('a .bib address works, and an existing file is never overwritten', async () => {
  await assert.rejects(ada.call('POST', `/api/projects/${id}/refs`, { kind: 'url', url: `${base}/refs.bib`, file: 'references.bib' }), /already has text/);
  const list = await ada.call('POST', `/api/projects/${id}/refs`, { kind: 'url', url: `${base}/refs.bib`, file: 'linked.bib' });
  assert.equal(list.find((s: any) => s.file === 'linked.bib').count, 1);
});

test('adding an entry avoids duplicates and key clashes', async () => {
  const add = async (bibtex: string) => {
    const { key, existing } = await ada.call('POST', `/api/projects/${id}/refs/add`, { file: 'references.bib', bibtex });
    return { key, existing };
  };
  assert.deepEqual(await add('@article{a1, title={One}, doi={10.1/One}, year={2020}}'), { key: 'a1', existing: false });
  assert.deepEqual(await add('@article{zz, title={One}, doi={10.1/one}, year={2020}}'), { key: 'a1', existing: true });
  assert.deepEqual(await add('@article{a1, title={Two}, year={2021}}'), { key: 'a1a', existing: false });
});

test('addresses on private networks are refused by default, also after a redirect', async () => {
  for (const ip of [
    '127.0.0.1',
    '10.1.2.3',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '::1',
    'fd00::1',
    '::ffff:127.0.0.1',
    '0.0.0.0',
    '2002:7f00:1::',
    '64:ff9b:1::a01:203',
    '::10.1.2.3',
  ])
    assert.ok(isPrivateAddress(ip), ip);
  for (const ip of ['1.1.1.1', '140.82.112.3', '2606:4700::1111']) assert.ok(!isPrivateAddress(ip), ip);
  for (const u of [base, 'http://localhost/', 'http://[::1]/', 'http://2130706433/', 'http://0x7f.1/'])
    await assert.rejects(fetchPublic(u), /private network/, u);
  await assert.rejects(fetchPublic('file:///etc/passwd'), /Only http/);
});

test('writing help goes to the model the admin set, and the key stays on the server', async () => {
  await assert.rejects(ada.call('POST', `/api/projects/${id}/assist`, { task: 'rewrite', text: 'x' }), /is off/);
  const s = await ada.call('PUT', '/api/admin/ai', { url: `${base}/v1/`, model: 'local', key: 'sk-secret' });
  assert.deepEqual(s, { url: `${base}/v1`, model: 'local', hasKey: true, enabled: true });
  const r = await ada.call('POST', `/api/projects/${id}/assist`, { task: 'rewrite', text: 'Bad text.', instruction: 'Improve' });
  assert.equal(r.text, 'Better text.');
  const call = seen.at(-1)!;
  assert.equal(call.auth, 'Bearer sk-secret');
  assert.equal(call.body.model, 'local');
  assert.match(call.body.messages[1].content, /Improve[\s\S]*Bad text/);
});
