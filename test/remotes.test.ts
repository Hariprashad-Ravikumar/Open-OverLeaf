/** Which addresses git may use, and what it says there. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { startServer, signedIn, tempDirSync, type Client } from './helpers.js';

const run = promisify(execFile);
let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let eve: Client;
let paper: string;
const P = (id: string, rest: string) => `/api/projects/${id}${rest}`;

/** A web server that writes down what it is asked and answers what the test says. */
async function website(answer: http.RequestListener = (_req, res) => void res.writeHead(404).end()) {
  const asked: string[] = [];
  const s = http.createServer((req, res) => (asked.push(req.url!), answer(req, res)));
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  after(() => void s.close());
  return { asked, port: (s.address() as AddressInfo).port };
}
const refused = (status: number, words: RegExp) => (e: any) => {
  assert.equal(e.status, status, e.message);
  assert.match(e.data.error, words);
  return true;
};

before(async () => {
  srv = await startServer({ gitHosts: ['127.0.0.1'] });
  ada = await signedIn(srv.base, 'ada');
  await ada.call('POST', '/api/admin/users', { username: 'eve', name: 'Eve', password: 'correct horse' });
  eve = await signedIn(srv.base, 'eve', false);
  ({ id: paper } = await ada.call('POST', '/api/projects', { name: 'Unpublished', template: 'blank' }));
  await ada.call('PUT', P(paper, '/upload?path=secret.tex'), 'Nobody has seen this yet.', true);
});
after(() => srv.stop());

test('a folder on the server is no address for an import', async () => {
  const folder = path.join(srv.dataDir, 'projects', paper);
  assert.ok(fs.existsSync(path.join(folder, '.git')));
  for (const url of [folder, `file://${folder}`, `FILE://${folder}`, `file://localhost${folder}`, ` ${folder}`, `git@x/../${paper}`, `../projects/${paper}`])
    await assert.rejects(eve.call('POST', '/api/projects/import-git', { url }), refused(400, /./), url);
  assert.deepEqual(await eve.call('GET', '/api/projects'), [], 'nothing is left of the tries');
  await assert.rejects(eve.call('POST', '/api/projects/import-git', { url: folder }), refused(400, /folder on the server.*OPEN_OVERLEAF_LOCAL_GIT/));
});

test('nor for a link', async () => {
  const { id } = await eve.call('POST', '/api/projects', { name: 'Mine', template: 'blank' });
  const folder = path.join(srv.dataDir, 'projects', paper);
  for (const remote of [folder, `file://${folder}`])
    await assert.rejects(eve.call('POST', P(id, '/sync/link'), { remote }), refused(400, /folder on the server/));
  assert.equal((await eve.call('GET', P(id, '/sync'))).linked, false);
});

test('nor in a link from before this rule', async () => {
  const { id } = await eve.call('POST', '/api/projects', { name: 'Old link', template: 'blank' });
  const folder = path.join(srv.dataDir, 'projects', paper);
  const dir = path.join(srv.dataDir, 'projects', id);
  const site = await website();
  const has = () => execFileSync('git', ['for-each-ref', 'refs/remotes'], { cwd: dir, encoding: 'utf8' });
  execFileSync('git', ['remote', 'add', 'origin', folder], { cwd: dir });
  for (const old of [folder, `file://${folder}`, `http://localhost:${site.port}/x.git`]) {
    execFileSync('git', ['remote', 'set-url', 'origin', old], { cwd: dir });
    srv.db.prepare("UPDATE projects SET remote_url = ?, remote_branch = 'main' WHERE id = ?").run(old, id);
    assert.match((await eve.call('GET', P(id, '/sync?fetch=1'))).fetchError, /folder on the server|private network/);
    await assert.rejects(eve.call('POST', P(id, '/sync'), { message: 'x' }), refused(400, /folder on the server|private network/));
  }
  // The address git keeps for itself may be another one than the one the project says.
  execFileSync('git', ['remote', 'set-url', 'origin', folder], { cwd: dir });
  srv.db.prepare('UPDATE projects SET remote_url = ? WHERE id = ?').run(`http://127.0.0.1:${site.port}/x.git`, id);
  await assert.rejects(eve.call('POST', P(id, '/sync'), { message: 'x' }));
  assert.equal(has(), '');
  assert.ok(site.asked.length && site.asked.every((u) => u.startsWith('/x.git')));
});

test('an address on a private network is refused before anybody connects, unless it is on the list', async () => {
  const site = await website();
  const { id } = await eve.call('POST', '/api/projects', { name: 'Hosts', template: 'blank' });
  for (const url of [
    `http://localhost:${site.port}/a.git`,
    `http://[::1]:${site.port}/a.git`,
    `http://[::ffff:127.0.0.1]:${site.port}/a.git`,
    'http://192.168.1.1/a.git',
    'https://10.0.0.5/a.git',
    'http://169.254.169.254/latest/meta-data',
    'ssh://git@localhost:22/a.git',
    // Windows doesn't know what this number stands for, and the address is refused for that.
    ...(process.platform === 'win32' ? [] : ['ssh://2130706433/a.git']),
    'git@localhost:a.git',
    'git@10.0.0.5:a.git',
  ]) {
    await assert.rejects(eve.call('POST', '/api/projects/import-git', { url }), refused(400, /private network.*OPEN_OVERLEAF_GIT_HOSTS/), url);
    await assert.rejects(eve.call('POST', P(id, '/sync/link'), { remote: url }), refused(400, /private network/), url);
  }
  assert.deepEqual(site.asked, []);
  await assert.rejects(eve.call('POST', '/api/projects/import-git', { url: `http://127.0.0.1:${site.port}/a.git` }), refused(400, /Could not find/));
  assert.ok(site.asked.length, 'this one is on the list');
  // Two ways to write a number, one address.
  await assert.rejects(eve.call('POST', '/api/projects/import-git', { url: `http://2130706433:${site.port}/a.git` }), refused(400, /Could not find/));
});

test('odd addresses are no way around it', async () => {
  for (const url of [
    'ext::sh -c id',
    'git://github.com/a/b',
    'git@x::y',
    '--upload-pack=id',
    'https://a:b@github.com/x/y',
    'ssh://git%40x@y/z',
    'ssh://-oProxyCommand=id/x',
    'git@-oProxyCommand=id:x',
    'ssh://github.com%2f@localhost/x',
    'http:/etc',
    'https://',
  ])
    await assert.rejects(eve.call('POST', '/api/projects/import-git', { url }), refused(400, /./), url);
});

test('a server that sends git on to another address is not followed', async () => {
  const inside = await website();
  const outside = await website((req, res) => void res.writeHead(302, { location: `http://localhost:${inside.port}${req.url}` }).end());
  await assert.rejects(eve.call('POST', '/api/projects/import-git', { url: `http://127.0.0.1:${outside.port}/a.git` }), refused(400, /sends on to another/));
  assert.deepEqual(inside.asked, []);
});

test('GitLab sends an address without .git on to the one with it, and that is found here as well', async () => {
  const root = tempDirSync();
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Cy', '-c', 'user.email=cy@example.com', ...args], { cwd, stdio: 'ignore' });
  git(root, 'init', '-q', '--bare', '-b', 'main', 'paper.git');
  git(root, 'clone', '-q', 'paper.git', 'work');
  fs.writeFileSync(path.join(root, 'work/main.tex'), 'From GitLab');
  git(path.join(root, 'work'), 'add', '-A');
  git(path.join(root, 'work'), 'commit', '-qm', 'one');
  git(path.join(root, 'work'), 'push', '-q', 'origin', 'HEAD:main');
  git(path.join(root, 'paper.git'), 'update-server-info');
  const site = await website((req, res) => {
    const at = req.url!.split('?')[0];
    if (at.startsWith('/paper/')) return void res.writeHead(301, { location: req.url!.replace('/paper/', '/paper.git/') }).end();
    const file = path.join(root, at);
    if (!fs.existsSync(file)) return void res.writeHead(404).end();
    res.end(fs.readFileSync(file));
  });
  const { id } = await eve.call('POST', '/api/projects/import-git', { url: `http://127.0.0.1:${site.port}/paper` });
  assert.equal(await (await eve.fetchRaw(P(id, '/raw?path=main.tex'))).text(), 'From GitLab');
  assert.equal((await eve.call('GET', P(id, '/sync'))).remote, `http://127.0.0.1:${site.port}/paper.git`);
  // A link from before, which git followed by itself.
  srv.db.prepare('UPDATE projects SET remote_url = ? WHERE id = ?').run(`http://127.0.0.1:${site.port}/paper`, id);
  assert.equal((await eve.call('GET', P(id, '/sync?fetch=1'))).fetchError, null);
  assert.equal((await eve.call('GET', P(id, '/sync'))).remote, `http://127.0.0.1:${site.port}/paper.git`);
});

test('a name is looked up once, and git goes to what was found then', async (t) => {
  const { remoteEnv } = await import('../server/src/remotes.js');
  const dns = (await import('node:dns/promises')).default;
  const { git } = await import('../server/src/git.js');
  let found = ['93.184.216.34', '2606:2800:220:1::1'];
  t.mock.method(dns, 'lookup', (async () => found.map((address) => ({ address, family: 4 }))) as any);
  const none = { localGit: false, gitHosts: [], privateUrls: false };
  const site = await website();
  const env = await remoteEnv(none, `http://paper.example:${site.port}/a.git`, null);
  const entry = Object.entries(env).find(([, v]) => v === 'http.curloptResolve')![0];
  const pin = entry.replace('KEY', 'VALUE');
  assert.equal(env[pin], `paper.example:${site.port}:93.184.216.34,[2606:2800:220:1::1]`);
  // Git does as it is told.
  await git(tempDirSync(), ['ls-remote', `http://paper.example:${site.port}/a.git`], {
    env: { ...env, [pin]: `paper.example:${site.port}:127.0.0.1` },
    check: false,
  });
  assert.ok(site.asked.length);
  // One bad address among good ones is enough.
  found = ['93.184.216.34', '10.0.0.7'];
  await assert.rejects(remoteEnv(none, 'https://paper.example/a.git', null), /private network/);
  await assert.rejects(remoteEnv(none, 'git@paper.example:a.git', null), /private network/);
  await remoteEnv({ ...none, gitHosts: ['paper.example'] }, 'git@paper.example:a.git', null);
  await assert.rejects(remoteEnv({ ...none, gitHosts: ['paper.example:3000'] }, 'https://paper.example/a.git', null), /private network/);
  await remoteEnv({ ...none, gitHosts: ['paper.example:3000'] }, 'https://paper.example:3000/a.git', null);
});

test('a branch with the name of an option stays a branch', async () => {
  const { id } = await eve.call('POST', '/api/projects', { name: 'Branch', template: 'blank' });
  const site = await website();
  const flag = path.join(tempDirSync(), 'ran');
  const url = `http://127.0.0.1:${site.port}/a.git`;
  await assert.rejects(eve.call('POST', P(id, '/sync/link'), { remote: url, branch: '--all' }), refused(400, /branch name/));
  srv.db.prepare('UPDATE projects SET remote_url = ?, remote_branch = ? WHERE id = ?').run(url, `--upload-pack=touch\${IFS}${flag}`, id);
  await assert.rejects(eve.call('POST', P(id, '/sync'), { message: 'x' }));
  assert.ok(!fs.existsSync(flag));
});

test('with the setting, and for one person at their own computer, folders work', async () => {
  const bare = path.join(tempDirSync(), 'paper.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const { loadConfig } = await import('../server/src/config.js');
  assert.equal(loadConfig({}).localGit, false);
  assert.equal(loadConfig({ OPEN_OVERLEAF_LOCAL_GIT: '1' }).localGit, true);
  assert.equal(loadConfig({ OPEN_OVERLEAF_SINGLE_USER: '1' }).localGit, true);
  assert.equal(loadConfig({ OPEN_OVERLEAF_SINGLE_USER: '1', OPEN_OVERLEAF_LOCAL_GIT: '0' }).localGit, false);
  assert.equal(loadConfig({ OPEN_OVERLEAF_SINGLE_USER: '1', OPEN_OVERLEAF_HOST: '0.0.0.0' }).localGit, false, 'others on the network reach that one');
  const named = loadConfig({ OPEN_OVERLEAF_SINGLE_USER: '1', OPEN_OVERLEAF_HOSTS: 'paper.example.org' });
  assert.deepEqual([named.localGit, named.localGitForAll], [false, false], 'and one that has a name for others');
  assert.deepEqual(loadConfig({ OPEN_OVERLEAF_GIT_HOSTS: 'Git.Lab.example, 10.0.0.5' }).gitHosts, ['git.lab.example', '10.0.0.5']);
  const own = await startServer({ localGit: true });
  try {
    const me = await signedIn(own.base, 'ada');
    for (const url of [bare, `file://${bare}`]) {
      const { id } = await me.call('POST', '/api/projects/import-git', { url });
      assert.match((await me.call('POST', P(id, '/sync'), { message: 'one' })).message, /pushed to main|up to date/i);
    }
  } finally {
    await own.stop();
  }
});

/** Whether Git LFS is on this machine. On many it is not. */
const LFS = (() => {
  try {
    return !!execFileSync('git', ['lfs', 'version'], { stdio: 'pipe' });
  } catch {
    return false;
  }
})();
test('a picture uploaded to a repository with Git LFS stays a picture', { skip: !LFS && 'Git LFS is not here' }, async () => {
  const root = tempDirSync();
  // What `git lfs install` writes for an account.
  const filter = ['clean = git-lfs clean -- %f', 'smudge = git-lfs smudge -- %f', 'process = git-lfs filter-process', 'required = true'];
  const settings = path.join(root, 'gitconfig');
  fs.writeFileSync(settings, `[filter "lfs"]\n\t${filter.join('\n\t')}\n[user]\n\tname = Bo\n\temail = bo@example.org\n`);
  const was = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = settings;
  // A shared server: it may not use its own network.
  const srv = await startServer({ localGit: true, privateUrls: false });
  try {
    const me = await signedIn(srv.base, 'ada');
    for (const what of ['moved by a co-author', 'kept against theirs', 'a merge that was given up']) {
      const [bare, desk] = [path.join(root, `${what}.git`), path.join(root, what)];
      const git = (cwd: string, ...args: string[]) =>
        run('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, env: { ...process.env, GIT_LFS_SKIP_SMUDGE: '1' } });
      const push = async (change: () => unknown) => {
        await change();
        await git(desk, 'add', '-A');
        await git(desk, 'commit', '-q', '-m', 'More');
        await git(desk, 'push', '-q', 'origin', 'HEAD:main');
      };
      const write = (f: string, text: string) => fs.writeFileSync(path.join(desk, f), text);
      await git(root, 'init', '-q', '--bare', '-b', 'main', bare);
      await git(root, 'clone', '-q', bare, desk);
      await push(() => (write('main.tex', 'one\n'), write('.gitattributes', '*.png filter=lfs diff=lfs merge=lfs -text\n')));
      const { id } = await me.call('POST', '/api/projects/import-git', { url: bare });
      const upload = (f: string, text: string) => me.call('PUT', P(id, `/upload?path=${f}`), text, true);
      const file = (f: string) => fs.readFileSync(path.join(srv.dataDir, 'projects', id, f), 'utf8');
      const sync = () => me.call('POST', P(id, '/sync'), { message: 'x' });
      await upload('fig.png', 'my picture');
      assert.equal((await sync()).pushed, true, what);
      await git(desk, 'pull', '-q', 'origin', 'main');
      if (what === 'moved by a co-author') {
        await push(() => (fs.mkdirSync(path.join(desk, 'figs')), fs.renameSync(path.join(desk, 'fig.png'), path.join(desk, 'figs/fig.png'))));
        await sync();
        assert.equal(file('figs/fig.png'), 'my picture', what);
      } else if (what === 'kept against theirs') {
        await push(() => write('fig.png', 'their picture'));
        await upload('fig.png', 'my second picture');
        assert.equal((await sync()).state, 'conflict', what);
        await me.call('POST', P(id, '/sync/resolve'), { path: 'fig.png', choice: 'ours' });
        assert.equal(file('fig.png'), 'my second picture', what);
        assert.equal((await me.call('POST', P(id, '/sync/finish'))).pushed, true, what);
        assert.equal(file('fig.png'), 'my second picture', what);
      } else {
        await push(() => (write('main.tex', 'two\n'), git(desk, 'rm', '-q', 'fig.png')));
        await upload('main.tex', 'three\n');
        assert.equal((await sync()).state, 'conflict', what);
        await me.call('POST', P(id, '/sync/abort'));
        assert.equal(file('fig.png'), 'my picture', what);
      }
    }
  } finally {
    await srv.stop();
    if (was === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = was;
  }
});

test('a sync that git cannot finish leaves the project as it was', async () => {
  const root = tempDirSync();
  // A program that git calls for pictures, and that fails for one of them, as Git LFS does when it can't fetch a file.
  const program = path.join(root, 'smudge.sh').replaceAll('\\', '/');
  fs.writeFileSync(program, 'c=$(cat)\necho "$c"\n[ "$c" != gone ]\n');
  const settings = path.join(root, 'gitconfig');
  const filter = `[filter "pics"]\n\tclean = cat\n\tsmudge = sh '${program}'\n\trequired = true\n`;
  fs.writeFileSync(settings, `${filter}[user]\n\tname = Bo\n\temail = bo@example.org\n`);
  const was = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = settings;
  const srv = await startServer({ localGit: true });
  try {
    const me = await signedIn(srv.base, 'ada');
    const [bare, desk] = [path.join(root, 'a.git'), path.join(root, 'a')];
    const git = (cwd: string, ...args: string[]) => run('git', args, { cwd });
    await git(root, 'init', '-q', '--bare', '-b', 'main', bare);
    await git(root, 'clone', '-q', bare, desk);
    const push = async (files: Record<string, string>) => {
      for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(desk, f), text);
      await git(desk, 'add', '-A');
      await git(desk, 'commit', '-q', '-m', 'More');
      await git(desk, 'push', '-q', 'origin', 'HEAD:main');
    };
    await push({ 'main.tex': 'one\n', '.gitattributes': '*.png filter=pics -text\n' });
    const { id } = await me.call('POST', '/api/projects/import-git', { url: bare });
    const file = (f: string) => fs.readFileSync(path.join(srv.dataDir, 'projects', id, f), 'utf8');
    const sync = () => me.call('POST', P(id, '/sync'), { message: 'x' });
    await me.call('PUT', P(id, '/upload?path=fig.png'), 'my picture\n', true);
    await sync();
    await git(desk, 'pull', '-q', 'origin', 'main');
    await push({ 'fig.png': 'gone\n', 'a.tex': 'a\n' });
    for (const text of ['two\n', 'three\n']) {
      await me.call('PUT', P(id, '/upload?path=main.tex'), text, true);
      await assert.rejects(sync(), /Merge failed/);
      assert.deepEqual([file('main.tex'), file('fig.png')], [text, 'my picture\n']);
    }
    // Once the file can be had, everything goes on.
    await push({ 'fig.png': 'their picture\n' });
    assert.equal((await sync()).pushed, true);
    assert.deepEqual([file('main.tex'), file('fig.png'), file('a.tex')], ['three\n', 'their picture\n', 'a\n']);
  } finally {
    await srv.stop();
    if (was === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = was;
  }
});
