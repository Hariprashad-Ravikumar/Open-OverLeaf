/** The paper as it is without the suggestions that nobody decided about. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as Y from 'yjs';
import { applyTracked, textBefore } from '../shared/tracking.js';
import { client, signedIn, startServer, tempDir, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let guest: Client;
let id: string;
const url = (p = '') => `/api/projects/${id}${p}`;
const put = (file: string, text: string) => ada.call('PUT', url(`/upload?path=${file}`), Buffer.from(text), true);
const words = async (c: Client, query = '') => {
  const r = await c.fetchRaw(url(`/output.pdf${query}`));
  const data = Buffer.from(await r.arrayBuffer());
  assert.equal(r.status, 200, data.toString('utf8', 0, 400));
  const file = path.join(await tempDir(), 'x.pdf');
  fs.writeFileSync(file, data);
  return execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' }).replace(/\s+/g, ' ');
};
const suggest = async (file: string, line: number, change: (s: string) => string) => {
  const p = await guest.call('GET', url(`/paragraph?file=${file}&line=${line}`));
  await guest.call('POST', url('/paragraph'), { ...p, old: p.text, text: change(p.text) });
};

before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base);
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Tea & more', template: 'blank' }));
  await put('main.tex', '\\documentclass{article}\n\\begin{document}\nTea is always too hot.\n\n\\include{ch/two}\n\\end{document}\n');
  await put('ch/two.tex', 'It cools slowly.\n');
  const { token } = await ada.call('POST', url('/share-links'), { role: 'reviewer', guests: true });
  guest = client(srv.base);
  await guest.call('POST', `/api/join/${token}/guest`, { name: 'Emmy' });
});
after(() => srv.stop());

test('without suggestions it is the paper itself, once there is one', async () => {
  assert.equal((await ada.fetchRaw(url('/output.pdf?clean=1'))).status, 404);
  await ada.call('POST', url('/compile'), {});
  assert.match(await words(guest, '?clean=1'), /Tea is always too hot\./);
});

test('what is suggested stays out, in every file, and nothing in the project changes', async () => {
  await suggest('main.tex', 3, (s) => s.replace('always too', 'far too'));
  await suggest('ch/two.tex', 1, (s) => s.replace(' slowly', ' in an hour'));
  await ada.call('POST', url('/compile'), {});
  assert.match(await words(ada), /far too hot\..*in an hour/);
  const both = await Promise.all([words(ada, '?clean=1&download=1'), words(guest, '?clean=1')]);
  for (const t of both) assert.match(t, /Tea is always too hot\..*It cools slowly\./);
  assert.match(await words(ada), /far too hot\./);
  assert.equal((await ada.call('GET', url('/changes'))).length, 2);
  assert.deepEqual(
    fs.readdirSync(path.join(srv.dataDir, 'builds')).filter((f) => f.includes('clean')),
    [],
  );
  const r = await ada.fetchRaw(url('/output.pdf?clean=1&download=1'));
  assert.match(r.headers.get('content-disposition')!, /^attachment; .*without-suggestions\.pdf$/);
  await r.arrayBuffer();
  assert.equal((await client(srv.base).fetchRaw(url('/output.pdf?clean=1'))).status, 401);
});

test('a paper that only compiles with the suggestion says why there is no PDF', async () => {
  await put('main.tex', '\\documentclass{nowhere}\n\\begin{document}\nTea.\n\\end{document}\n');
  await guest.call('POST', url('/replace'), { query: 'nowhere', replace: 'article', suggest: true });
  const r = await ada.fetchRaw(url('/output.pdf?clean=1'));
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /^Without the undecided suggestions the paper does not compile\. .*nowhere\.cls/);
});

test('suggestions of several people that overlap leave the text of before', () => {
  let seed = 7;
  const some = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
  const text = 'abcdefghijklmnopqrstuvwxyz';
  for (let round = 0; round < 200; round++) {
    const doc = new Y.Doc();
    doc.getText('content').insert(0, text);
    for (let k = 0; k < 4; k++) {
      const length = doc.getText('content').length;
      const from = some(length + 1);
      applyTracked(doc, [{ from, to: from + some(Math.min(8, length - from) + 1), insert: some(2) ? 'XY' : '' }], { id: `u${some(3)}`, name: 'n' }, k);
    }
    assert.equal(textBefore(doc), text, `round ${round}`);
  }
});
