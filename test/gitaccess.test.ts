import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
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

test('a push asks for a pull when there is a newer version by the time it arrives', async () => {
  // Every push asks for the newest version first, and sends its commits after that. This lets something happen in between.
  let between = async () => {};
  const line = http.createServer(async (q, r) => {
    if (q.method === 'POST' && q.url!.endsWith('/git-receive-pack')) await between();
    const up = http.request(srv.base + q.url, { method: q.method, headers: q.headers }, (a) => a.pipe(r.writeHead(a.statusCode!, a.headers)));
    q.pipe(up);
  });
  await new Promise<void>((r) => line.listen(0, '127.0.0.1', r));
  const said: any[] = [];
  const { emit } = srv.core.events;
  srv.core.events.emit = function (p, e) {
    said.push(e);
    return emit.call(this, p, e);
  };
  try {
    const p = await ada.call('POST', '/api/projects', { name: 'Two at once', template: 'blank' });
    const at = `/api/projects/${p.id}`;
    const [one, two] = ['one', 'two'].map((d) => path.join(work, d));
    const through = url.replace(id, p.id).replace(`:${srv.port}/`, `:${(line.address() as AddressInfo).port}/`);
    for (const dir of [one, two]) {
      await git(work, 'clone', '-q', through, dir);
      fs.writeFileSync(path.join(dir, `${path.basename(dir)}.tex`), 'from a clone\n');
      await git(dir, 'add', '-A');
      await git(dir, 'commit', '-qm', 'A new part');
    }
    const { docId } = await ada.call('GET', `${at}/doc?path=main.tex`);
    const doc = srv.core.docs.get(p.id, docId)!;
    const onDisk = (rel: string) => path.join(srv.dataDir, 'projects', p.id, rel);
    const rounds: [what: string, happens: () => Promise<unknown>, there: () => boolean][] = [
      [
        'a new file',
        () => ada.call('POST', `${at}/files`, { path: 'mine.tex', content: 'mine\n' }),
        () => fs.readFileSync(onDisk('mine.tex'), 'utf8') === 'mine\n',
      ],
      [
        'words in the editor',
        async () => doc.text.insert(0, '% typed\n'),
        () => /% typed/.test(doc.text.toString()) && /% typed/.test(fs.readFileSync(onDisk('main.tex'), 'utf8')),
      ],
      [
        'an upload',
        () => ada.call('PUT', `${at}/upload?path=fig.png`, Buffer.from([137, 80, 0, 255]), true),
        () => fs.readFileSync(onDisk('fig.png')).length === 4,
      ],
      ['another push', () => git(two, 'push', '-q'), () => fs.existsSync(onDisk('two.tex'))],
    ];
    for (const [what, happens, there] of rounds) {
      let once = true;
      between = async () => {
        if (once) ((once = false), await happens());
      };
      said.length = 0;
      if (what === 'another push') await git(two, 'pull', '-q', '--rebase');
      await assert.rejects(git(one, 'push', '-q'), /Pull it, then push again/, what);
      assert.ok(there(), what);
      assert.ok(!fs.existsSync(onDisk('one.tex')), what);
      assert.equal(said.filter((e) => e.type === 'pushed').length, what === 'another push' ? 1 : 0, 'nobody hears of a push that was not taken');
      await git(one, 'pull', '-q', '--rebase');
    }
    await git(one, 'push', '-q');
    assert.ok(rounds.every(([, , there]) => there()) && fs.existsSync(onDisk('one.tex')));
    await waitFor(() => said.at(-1).type === 'pushed');
  } finally {
    srv.core.events.emit = emit;
    line.close();
  }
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
