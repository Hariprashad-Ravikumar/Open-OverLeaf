import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, signedIn, client, tempDir, waitFor, type Client } from './helpers.js';

const exec = promisify(execFile);
let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let id: string;
let work: string;
let url: string;
const git = (cwd: string, ...args: string[]) =>
  exec('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', '-c', 'protocol.version=2', ...args], {
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: work + '/none', no_proxy: '127.0.0.1' },
  });

before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' }));
  const { token } = await ada.call('POST', '/api/me/tokens', { name: 'laptop' });
  url = `${srv.base.replace('://', `://ada:${token}@`)}/git/${id}`;
  work = await tempDir();
});
after(() => srv.stop());

test('git clone gives the text as it is in the editor right now', async () => {
  const { docId } = await ada.call('GET', `/api/projects/${id}/doc?path=main.tex`);
  srv.core.docs.get(id, docId)!.text.insert(0, '% typed a moment ago\n');
  await git(work, 'clone', '-q', url, 'paper');
  assert.match(fs.readFileSync(path.join(work, 'paper/main.tex'), 'utf8'), /^% typed a moment ago/);
});

test('a push shows up in the open editor and in the history', async () => {
  const dir = path.join(work, 'paper');
  fs.appendFileSync(path.join(dir, 'main.tex'), '% from my laptop\n');
  fs.mkdirSync(path.join(dir, 'sections'));
  fs.writeFileSync(path.join(dir, 'sections/intro.tex'), 'Hello\n');
  await git(dir, 'add', '-A');
  await git(dir, 'commit', '-qm', 'Work on the train');
  await git(dir, 'push', '-q');
  const { docId } = await ada.call('GET', `/api/projects/${id}/doc?path=main.tex`);
  assert.match(srv.core.docs.get(id, docId)!.text.toString(), /from my laptop/);
  assert.ok((await ada.call('GET', `/api/projects/${id}/tree`)).some((f: any) => f.path === 'sections/intro.tex'));
  assert.ok((await ada.call('GET', `/api/projects/${id}/history`)).some((h: any) => h.message === 'Work on the train'));
});

test('when someone typed meanwhile, git asks for a pull first and then nothing is lost', async () => {
  const dir = path.join(work, 'paper');
  const { docId } = await ada.call('GET', `/api/projects/${id}/doc?path=main.tex`);
  const doc = srv.core.docs.get(id, docId)!;
  doc.text.insert(0, '% live edit\n');
  fs.appendFileSync(path.join(dir, 'main.tex'), '% second laptop edit\n');
  await git(dir, 'commit', '-qam', 'More');
  await assert.rejects(git(dir, 'push', '-q'), /rejected|fetch first/);
  await git(dir, 'pull', '-q', '--no-rebase', '--no-edit');
  await git(dir, 'push', '-q');
  await waitFor(() => /% live edit/.test(doc.text.toString()) && /second laptop edit/.test(doc.text.toString()));
});

test('access follows the token and the role', async () => {
  const bare = `${srv.base}/git/${id}`;
  await assert.rejects(git(work, 'clone', '-q', bare, 'x1'), /could not read Username|Authentication/);
  await assert.rejects(git(work, 'clone', '-q', bare.replace('://', '://ada:ool_wrong@'), 'x2'), /Authentication failed/);
  await assert.rejects(git(work, 'clone', '-q', bare.replace('://', `://ada:${encodeURIComponent('correct horse')}@`), 'x3'), /Authentication failed/);
  await ada.call('POST', '/api/admin/users', { username: 'vic', name: 'Vic', password: 'correct horse' });
  const vic = client(srv.base);
  await vic.call('POST', '/api/login', { username: 'vic', password: 'correct horse' });
  const t = (await vic.call('POST', '/api/me/tokens', {})).token;
  const vurl = bare.replace('://', `://vic:${t}@`);
  await assert.rejects(git(work, 'clone', '-q', vurl, 'x4'), /not found/i);
  for (const role of ['reviewer', 'viewer']) {
    if (role === 'reviewer') await ada.call('POST', `/api/projects/${id}/members`, { username: 'vic', role });
    else await ada.call('PATCH', `/api/projects/${id}/members/${(await vic.call('GET', '/api/me')).user.id}`, { role });
    await git(work, 'clone', '-q', vurl, role);
    fs.appendFileSync(path.join(work, role, 'main.tex'), 'x');
    await git(path.join(work, role), 'commit', '-qam', 'x');
    await assert.rejects(git(path.join(work, role), 'push', '-q'), /403/);
  }
  await vic.call('DELETE', `/api/me/tokens/${((await vic.call('GET', '/api/me/tokens')) as any)[0].id}`);
  await assert.rejects(git(work, 'clone', '-q', vurl, 'x5'), /Authentication failed/);
});

test('other branches, deletion, history refs and symlinks are kept out', async () => {
  const dir = path.join(work, 'paper');
  await assert.rejects(git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/other'), /one branch per project/);
  await assert.rejects(git(dir, 'push', '-q', 'origin', ':main'), /can't be deleted|deny|refusing/i);
  await assert.rejects(git(dir, 'push', '-q', 'origin', 'HEAD:refs/open-overleaf/snapshots'), /hidden ref/);
  const refs = (await git(dir, 'ls-remote', 'origin')).stdout;
  assert.doesNotMatch(refs, /open-overleaf/);
  fs.symlinkSync('/etc/passwd', path.join(dir, 'link.tex'));
  await git(dir, 'add', '-A');
  await git(dir, 'commit', '-qm', 'link');
  await git(dir, 'push', '-q');
  const st = fs.lstatSync(path.join(srv.dataDir, 'projects', id, 'link.tex'));
  assert.ok(st.isFile() && !st.isSymbolicLink());
});

test('a version can be named and stays in the list', async () => {
  const list = await ada.call('GET', `/api/projects/${id}/history`);
  const old = list[list.length - 1];
  await ada.call('PUT', `/api/projects/${id}/history/name`, { sha: old.sha, name: 'First draft' });
  const now = await ada.call('GET', `/api/projects/${id}/history?limit=1`);
  assert.equal(now.find((e: any) => e.name)?.name, 'First draft');
  await assert.rejects(ada.call('PUT', `/api/projects/${id}/history/name`, { sha: 'a'.repeat(40), name: 'x' }), /no such version/);
});

test('single-user mode needs no token, but refuses other host names', async () => {
  const one = await startServer({ singleUser: true });
  const http = await import('node:http');
  const status = (host: string) =>
    new Promise<number>((resolve) =>
      http.get({ port: one.port, host: '127.0.0.1', path: '/api/me', headers: { host } }, (r) => (r.resume(), resolve(r.statusCode!))),
    );
  assert.equal(await status(`localhost:${one.port}`), 200);
  assert.equal(await status('192.168.1.5:3210'), 200);
  assert.equal(await status('evil.example:3210'), 403);
  const p = await client(one.base).call('POST', '/api/projects', { name: 'Mine', template: 'blank' });
  await git(work, 'clone', '-q', `${one.base}/git/${p.id}`, 'mine');
  assert.ok(fs.existsSync(path.join(work, 'mine/main.tex')));
  await one.stop();
});
