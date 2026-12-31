/** What runs for a request ends with the server and with the project, and leaves nothing behind. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { start } from '../server/src/index.js';
import { processes, signedIn, sleep, startServer, waitFor, type Client } from './helpers.js';

const LOOP = '\\documentclass{article}\\begin{document}\\def\\x{\\x}\\x\\end{document}';
/** Processes that work in this data folder. */
const running = (what: string, dataDir: string) =>
  processes()
    // Windows writes the programs with .exe and in quotes, and LaTeX turns the strokes of a path around.
    .map((l) => l.replaceAll('\\', '/').replace(/^(\s*\d+) "?([^"\s]*?)(\.exe)?"?(?=\s|$)/i, '$1 $2'))
    .filter((l) => l.includes(dataDir.replaceAll('\\', '/')) && new RegExp(`\\d+ \\S*${what}`).test(l));
const folders = (dataDir: string) => fs.readdirSync(path.join(dataDir, 'builds')).filter((f) => !f.startsWith('.'));

async function project(ada: Client, text: string) {
  const { id } = await ada.call('POST', '/api/projects', { name: 'Loop', template: 'blank' });
  await ada.call('PUT', `/api/projects/${id}/upload?path=main.tex`, Buffer.from(text), true);
  return id as string;
}

test('TeX for a check, a compile and a letter ends when the server stops', async () => {
  const srv = await startServer();
  const ada = await signedIn(srv.base);
  const id = await project(ada, LOOP);
  const asked = [ada.call('GET', `/api/projects/${id}/submission`), ada.call('POST', `/api/projects/${id}/compile`, {})];
  for (const a of asked) a.catch(() => {});
  await waitFor(() => running('pdflatex', srv.dataDir).length === 2, 20_000);
  const begun = Date.now();
  await srv.stop();
  assert.ok(Date.now() - begun < 4000, 'stopping does not wait for TeX');
  assert.deepEqual(running('(pdflatex|perl|sh) ', srv.dataDir), []);
  assert.deepEqual(folders(srv.dataDir), [id], 'only the folder of the paper itself stays');
});

test('TeX ends when its project is deleted, and the folder stays gone', async () => {
  const srv = await startServer();
  const ada = await signedIn(srv.base);
  const id = await project(ada, LOOP);
  const asked = [ada.call('GET', `/api/projects/${id}/submission`), ada.call('POST', `/api/projects/${id}/compile`, { draft: true })];
  for (const a of asked) a.catch(() => {});
  await waitFor(() => running('pdflatex', srv.dataDir).length === 2, 20_000);
  await ada.call('POST', `/api/projects/${id}/trash`, { trashed: true }).catch(() => {});
  await ada.call('DELETE', `/api/projects/${id}`);
  assert.deepEqual(running('(pdflatex|perl|sh) ', srv.dataDir), []);
  await Promise.allSettled(asked);
  await sleep(100);
  assert.deepEqual(folders(srv.dataDir), []);
  // The server goes on for everybody else.
  assert.equal((await ada.call('POST', `/api/projects/${await project(ada, LOOP.replace('\\x\\end', 'Hi\\end'))}/compile`, {})).status, 'success');
  await srv.stop();
});

test('a remote that never answers does not hold up a server that stops', async () => {
  let calls = 0;
  const silent = net.createServer((s) => (calls++, s.on('error', () => {})));
  await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r));
  const { port } = silent.address() as net.AddressInfo;
  const srv = await startServer({ gitHosts: ['127.0.0.1'] });
  const ada = await signedIn(srv.base);
  const id = await project(ada, 'Hi');
  const remote = `http://127.0.0.1:${port}/paper.git`;
  const asked = [ada.call('POST', `/api/projects/${id}/sync/link`, { remote, branch: 'main' }), ada.call('POST', '/api/projects/import-git', { url: remote })];
  for (const a of asked) a.catch(() => {});
  const remotes = () => processes().filter((l) => l.includes(`127.0.0.1:${port}`));
  await waitFor(() => remotes().length > 2 && calls === 2, 10_000);
  await waitFor(() => srv.core.project(id).remote_url === remote);
  const said = srv.core.sync(id, srv.db.prepare('SELECT * FROM users').get() as any, 'x').then(
    () => 'nothing',
    (e) => e.message,
  );
  // A slow machine needs a while until git asks.
  await waitFor(() => calls === 3, 10_000);
  const begun = Date.now();
  await srv.stop();
  assert.ok(Date.now() - begun < 4000, `it took ${Date.now() - begun} ms`);
  assert.deepEqual(remotes(), []);
  assert.match(await said, /was stopped, because the project was deleted or the server is restarting/);
  silent.close();
});

test('folders that a server left behind go when the next one starts', async () => {
  const srv = await startServer();
  const ada = await signedIn(srv.base);
  const id = await project(ada, 'x');
  await srv.stop();
  const builds = path.join(srv.dataDir, 'builds');
  for (const d of [`${id}-check`, `${id}-notes-abc`, 'convert-xyz', `${id}/part-someone`, `${id}/served`])
    fs.mkdirSync(path.join(builds, d), { recursive: true });
  const next = await start({ port: 0, host: '127.0.0.1', dataDir: srv.dataDir } as any);
  assert.deepEqual(folders(srv.dataDir), [id]);
  assert.deepEqual(fs.readdirSync(path.join(builds, id)), ['served']);
  await next.stop();
});
