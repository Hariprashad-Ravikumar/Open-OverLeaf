/** What people take away: whole projects without stopping everybody else, and the package for a journal byte for byte. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { startServer, signedIn, sleep, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
});
after(() => srv.stop());

const P = (id: string, rest: string) => `/api/projects/${id}${rest}`;
const zip = async (url: string) => {
  const r = await ada.fetchRaw(url);
  assert.equal(r.status, 200, url);
  assert.equal(r.headers.get('content-type'), 'application/zip');
  return new Uint8Array(await r.arrayBuffer());
};
const MB = 1024 * 1024;

test('a large project goes out piece by piece, and others get their turn meanwhile', async () => {
  const { id } = await ada.call('POST', '/api/projects', { name: 'Large', template: 'blank' });
  const dir = path.join(srv.dataDir, 'projects', id);
  const noise = crypto.randomBytes(40 * MB);
  const table = '1.234, 5.678, 9.1011\n'.repeat(300_000);
  fs.mkdirSync(path.join(dir, 'fig'));
  fs.writeFileSync(path.join(dir, 'fig/scan.pdf'), noise);
  fs.writeFileSync(path.join(dir, 'fig/scan.dat'), noise.subarray(0, 12 * MB));
  fs.writeFileSync(path.join(dir, 'table.csv'), table);
  fs.writeFileSync(path.join(dir, 'fig/empty.png'), '');
  for (let i = 0; i < 40; i++) fs.writeFileSync(path.join(dir, `fig/s${i}.txt`), `small ${i}`);
  const [{ sha }] = await ada.call('GET', P(id, '/history'));
  for (const url of [P(id, '/download.zip'), P(id, `/history/version.zip?sha=${sha}`), `/api/projects.zip?ids=${id}`]) {
    let [worst, last, on] = [0, performance.now(), true];
    const watch = (async () => {
      while (on) {
        await sleep(5);
        worst = Math.max(worst, performance.now() - last);
        last = performance.now();
      }
    })();
    // The client reads without keeping, so that only the server's memory counts.
    const res = await ada.fetchRaw(url);
    let size = 0;
    for await (const piece of res.body!) size += (piece as Uint8Array).length;
    on = false;
    await watch;
    assert.ok(size > 50 * MB && size < 60 * MB, `${url}: ${size}`);
    assert.ok(worst < 400, `${url} held everybody up for ${Math.round(worst)} ms`);
    await sleep(50);
    const all = unzipSync(await zip(url));
    const got = all['Large.zip'] ? unzipSync(all['Large.zip']) : all;
    assert.equal(Object.keys(got).length, 45);
    assert.ok(noise.equals(got['fig/scan.pdf']) && noise.subarray(0, 12 * MB).equals(got['fig/scan.dat']));
    assert.equal(strFromU8(got['table.csv']), table);
    assert.equal(got['fig/empty.png'].length, 0);
    assert.equal(strFromU8(got['fig/s39.txt']), 'small 39');
    assert.match(strFromU8(got['main.tex']), /documentclass/);
  }
});

test('a project with nothing in it still gives a zip that opens, and a version that is not there gives an answer', async () => {
  const { id } = await ada.call('POST', '/api/projects', { name: 'Empty', template: 'blank' });
  await ada.call('DELETE', P(id, '/files?path=main.tex'));
  assert.deepEqual(Object.keys(unzipSync(await zip(P(id, '/download.zip')))), ['README.txt']);
  await assert.rejects(ada.call('GET', P(id, `/history/version.zip?sha=${'0'.repeat(40)}`)), (e: any) => e.status === 400);
});

const old = (s: string) => Buffer.from(s, 'latin1');
test('the list of references of an old paper keeps its letters in the package', async () => {
  const { id } = await ada.call('POST', '/api/projects', { name: 'Old', template: 'blank' });
  const main =
    '\\documentclass{article}\n\\usepackage[latin1]{inputenc}\n\\usepackage[T1]{fontenc}\n\\begin{document}\nSchrödinger, see \\cite{p}.\n\\bibliographystyle{plain}\\bibliography{refs}\n\\end{document}\n';
  await ada.call('PUT', P(id, '/upload?path=main.tex'), old(main), true);
  await ada.call('PUT', P(id, '/upload?path=fig.png'), crypto.randomBytes(2000), true);
  await ada.call(
    'PUT',
    P(id, '/upload?path=refs.bib'),
    old('@book{p, author={Henri Poincaré}, title={Méthodes nouvelles}, publisher={Gauthier}, year={1892}}\n'),
    true,
  );
  for (const q of ['', '?blind=1', '?all=1']) {
    const files = unzipSync(await zip(P(id, `/submission.zip${q}`)));
    const bbl = Buffer.from(files['main.bbl']);
    assert.ok(bbl.includes(old('Poincaré')) && bbl.includes(old('Méthodes')), `${q}: ${bbl.toString('latin1')}`);
    assert.ok(Buffer.from(files['main.tex']).includes(old('Schrödinger')));
    if (q === '?all=1') assert.equal(files['fig.png'].length, 2000);
  }
});
