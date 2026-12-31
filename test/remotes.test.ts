/** Which addresses git may use, and what it says there. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { startServer, signedIn, tempDirSync, type Client } from './helpers.js';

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
test('files in Git LFS are fetched only by a server that may use private addresses', { skip: !LFS && 'Git LFS is not here' }, async () => {
  const oidOf = (text: string) => createHash('sha256').update(text).digest('hex');
  const pointerOf = (text: string) => `version https://git-lfs.github.com/spec/v1\noid sha256:${oidOf(text)}\nsize ${text.length}\n`;
  const pointer = pointerOf('hello');
  const site = await website(async (req, res) => {
    if (req.method !== 'POST') return void res.end(['hello', 'howdy'].find((text) => req.url!.endsWith(oidOf(text))));
    let body = '';
    for await (const piece of req) body += piece;
    const wanted = (JSON.parse(body) as { objects: { oid: string; size: number }[] }).objects;
    const objects = wanted.map((o) => ({ ...o, actions: { download: { href: `http://127.0.0.1:${site.port}/${o.oid}` } } }));
    res.writeHead(200, { 'content-type': 'application/vnd.git-lfs+json' }).end(JSON.stringify({ transfer: 'basic', objects }));
  });
  const root = tempDirSync();
  // What `git lfs install` writes for an account.
  const filter = ['clean = git-lfs clean -- %f', 'smudge = git-lfs smudge -- %f', 'process = git-lfs filter-process', 'required = true'];
  const settings = path.join(root, 'gitconfig');
  fs.writeFileSync(settings, `[filter "lfs"]\n\t${filter.join('\n\t')}\n[user]\n\tname = Bo\n\temail = bo@example.org\n`);
  const was = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = settings;
  try {
    for (const privateUrls of [false, true]) {
      const [bare, desk] = [path.join(root, `${privateUrls}.git`), path.join(root, `${privateUrls}`)];
      const git = (cwd: string, ...args: string[]) =>
        execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, stdio: 'pipe', env: { ...process.env, GIT_LFS_SKIP_SMUDGE: '1' } });
      const push = (files: Record<string, string>) => {
        for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(desk, f), text);
        git(desk, 'add', '-A');
        git(desk, 'commit', '-q', '-m', 'More');
        git(desk, 'push', '-q', 'origin', 'HEAD:main');
      };
      git(root, 'init', '-q', '--bare', '-b', 'main', bare);
      git(root, 'clone', '-q', bare, desk);
      push({
        'main.tex': 'one\n',
        '.gitattributes': '*.bin filter=lfs -text\n',
        '.lfsconfig': `[lfs]\n\turl = http://127.0.0.1:${site.port}/lfs\n`,
        'a.bin': pointer,
      });
      const own = await startServer({ localGit: true, privateUrls });
      try {
        const me = await signedIn(own.base, 'ada');
        const { id } = await me.call('POST', '/api/projects/import-git', { url: bare });
        const file = (f: string) => fs.readFileSync(path.join(own.dataDir, 'projects', id, f), 'utf8');
        const there = privateUrls ? 'hello' : pointer;
        assert.equal(file('a.bin'), there, 'an import');
        // A merge writes files too, and so does giving one up or taking a side.
        push({ 'a.bin': pointerOf('howdy'), 'b.bin': pointer, 'main.tex': 'two\n' });
        await me.call('PUT', P(id, '/upload?path=main.tex'), 'three\n', true);
        for (const round of ['given up', 'taken']) {
          assert.equal((await me.call('POST', P(id, '/sync'), { message: 'x' })).state, 'conflict');
          assert.equal(file('b.bin'), there, 'a merge');
          assert.equal(file('a.bin'), privateUrls ? 'howdy' : pointerOf('howdy'), 'a merge into a file');
          if (round === 'taken') continue;
          // Somebody puts another one there meanwhile. It is in History, and the project has the one from before.
          await me.call('PUT', P(id, '/upload?path=a.bin'), 'mine!', true);
          await me.call('POST', P(id, '/sync/abort'));
          assert.equal(file('a.bin'), there, 'a merge that was given up');
        }
        await me.call('POST', P(id, '/sync/resolve'), { path: 'main.tex', choice: 'theirs' });
        assert.equal(file('main.tex'), 'two\n');
        assert.equal((await me.call('POST', P(id, '/sync/finish'))).pushed, true);
        assert.equal(git(bare, 'show', 'main:b.bin').toString(), pointer, 'what is pushed stays the same');
      } finally {
        await own.stop();
      }
      if (!privateUrls) assert.deepEqual(site.asked, []);
    }
    assert.ok(site.asked.length);
  } finally {
    if (was === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = was;
  }
});
