/** Each git address gets the sign-in that belongs to it, and an address without one gets none. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { startServer, signedIn, tempDirSync, type Client } from './helpers.js';
import { movedTo, remoteEnv } from '../server/src/remotes.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let host: string;
let site: https.Server;
const asked: { url: string; signIn?: string }[] = [];
const P = (id: string, rest: string) => `/api/projects/${id}${rest}`;

before(async () => {
  const dir = tempDirSync();
  const [key, cert] = [path.join(dir, 'k.pem'), path.join(dir, 'c.pem')];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=127.0.0.1', '-keyout', key, '-out', cert], {
    stdio: 'ignore',
  });
  site = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => {
    asked.push({ url: req.url!, signIn: req.headers.authorization });
    if (req.url!.startsWith('/moved/')) res.writeHead(301, { location: req.url!.replace('/moved/', '/moved.git/') }).end();
    else res.writeHead(404).end();
  });
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
  host = `https://127.0.0.1:${(site.address() as AddressInfo).port}`;
  process.env.GIT_SSL_NO_VERIFY = '1';
  srv = await startServer({ gitHosts: ['127.0.0.1'] });
  (srv.core as any).githubToken = () => 'made-up-token';
  ada = await signedIn(srv.base, 'ada');
});
after(() => {
  delete process.env.GIT_SSL_NO_VERIFY;
  site.close();
  return srv.stop();
});

test('an import, a look and a sync at another host go without a sign-in', async () => {
  for (const url of [`${host}/a/b.git`, `${host}/moved`])
    await assert.rejects(ada.call('POST', '/api/projects/import-git', { url }), (e: any) => {
      assert.equal(e.status, 400);
      assert.doesNotMatch(e.data.error, /made-up/);
      return true;
    });
  assert.ok(asked.some((a) => a.url.startsWith('/a/b.git')) && asked.some((a) => a.url.startsWith('/moved.git')), 'git was there');
  const before = asked.length;
  const { id } = await ada.call('POST', '/api/projects', { name: 'Linked', template: 'blank' });
  await ada.call('POST', P(id, '/sync/link'), { remote: `${host}/a/b.git` });
  assert.ok((await ada.call('GET', P(id, '/sync?fetch=1'))).fetchError);
  await assert.rejects(ada.call('POST', P(id, '/sync'), { message: 'x' }));
  assert.ok(asked.length > before + 1);
  assert.deepEqual(
    asked.filter((a) => a.signIn),
    [],
  );
});

test('github.com is the one address that gets the token from GitHub', () => {
  const at = (url: string) => (srv.core as any).tokenFor({}, url);
  assert.equal(at('https://github.com/a/b.git'), 'made-up-token');
  for (const url of [
    'http://github.com/a/b.git',
    'https://github.com:8443/a/b.git',
    'https://github.com.example.org/a/b.git',
    'https://example.org/github.com/a.git',
    'https://github.com@example.org/a.git',
    'https://api.github.com/a.git',
    'https://gitlab.com/a/b.git',
    'ssh://git@github.com/a/b.git',
    'git@github.com:a/b.git',
    '/srv/a.git',
  ])
    assert.equal(at(url), null, url);
});

test('git keeps it to that host, also when it is sent on', async () => {
  const env = await remoteEnv({ localGit: false, gitHosts: [], privateUrls: false }, 'https://github.com/a/b.git', 'made-up-token');
  const basic = Buffer.from('x-access-token:made-up-token').toString('base64');
  const keys = Object.entries(env).filter(([, v]) => v.includes(basic));
  assert.equal(keys.length, 1);
  assert.equal(env[keys[0][0].replace('VALUE', 'KEY')], 'http.https://github.com/.extraheader');
  assert.equal(JSON.stringify(env).includes('made-up-token'), false, 'only in the header');
});

test('with a sign-in git stays at the address it was given', async () => {
  const none = { localGit: false, gitHosts: [], privateUrls: false };
  const follows = async (config: typeof none, url: string, token: string | null) => {
    const env = await remoteEnv(config, url, token);
    return env[
      Object.entries(env)
        .find(([, v]) => v === 'http.followRedirects')![0]
        .replace('KEY', 'VALUE')
    ];
  };
  assert.equal(await follows(none, 'https://github.com/a/b.git', 'made-up-token'), 'false');
  assert.equal(await follows({ ...none, privateUrls: true }, 'https://github.com/a/b.git', 'made-up-token'), 'false');
  assert.equal(await follows(none, 'https://github.com/a/b.git', null), 'initial');
});

test('a repository that got another name is found again on github.com only', async () => {
  const look = async (answers: Record<string, [number, string?]>) => {
    const seen: string[] = [];
    const found = await movedTo('https://github.com/a/old.git', 'made-up-token', (async (url: string, opts: any) => {
      assert.ok(url.endsWith('/info/refs?service=git-upload-pack') && opts.stay);
      seen.push(url.replace(/\/info.*/, ''));
      const [status, to] = answers[seen.at(-1)!] ?? [404];
      return { status, headers: to ? { location: `${to}/info/refs?service=git-upload-pack` } : {} };
    }) as any);
    return { found, seen };
  };
  const old = 'https://github.com/a/old.git';
  const now = 'https://github.com/b/new.git';
  assert.deepEqual(await look({ [old]: [301, now], [now]: [200] }), { found: now, seen: [old, now] });
  assert.deepEqual(await look({ [old]: [301, '/b/new.git'], [now]: [200] }), { found: now, seen: [old, now] });
  for (const to of [
    'https://example.org/b/new.git',
    'http://github.com/b/new.git',
    'https://github.com:8443/b/new.git',
    'https://github.com.example.org/b/new.git',
    '//example.org/b.git',
  ])
    assert.deepEqual(await look({ [old]: [301, to], [to]: [200] }), { found: null, seen: [old] }, to);
  assert.deepEqual(await look({ [old]: [301, old] }), { found: null, seen: [old, old, old, old, old] });
  assert.equal((await look({ [old]: [200] })).found, null);
});

test('a link from before gets the usual spelling of its address', async (t) => {
  const other: string[] = [];
  const s = https.createServer((_req, res) => void res.end());
  s.on('connection', () => other.push('asked'));
  t.after(() => void s.close());
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const { id } = await ada.call('POST', '/api/projects', { name: 'Odd', template: 'blank' });
  srv.db.prepare('UPDATE projects SET remote_url = ? WHERE id = ?').run(`${host}\\@127.0.0.1:${(s.address() as AddressInfo).port}/x.git`, id);
  const before = asked.length;
  await ada.call('GET', P(id, '/sync?fetch=1')).catch(() => {});
  assert.ok(asked.length > before);
  assert.deepEqual(other, []);
});

test('after a new name on github.com a sync goes on there', async (t) => {
  const at = 'https://github.com/b/new.git';
  t.mock.method(https, 'get', ((url: URL, _opts: unknown, answer: (r: unknown) => void) => {
    const moved = url.pathname.startsWith('/a/old');
    const r = Object.assign(new EventEmitter(), {
      statusCode: moved ? 301 : 200,
      headers: moved ? { location: `${at}/info/refs?service=git-upload-pack` } : {},
    });
    answer(r);
    setImmediate(() => r.emit('end'));
    return new EventEmitter();
  }) as any);
  const went: string[] = [];
  const run = async (url: string) => {
    went.push(url);
    return url === at ? { code: 0, stdout: '', stderr: '' } : { code: 128, stdout: '', stderr: 'The requested URL returned error: 301' };
  };
  const r = await (srv.core as any).transfer('https://github.com/a/old.git', 'made-up-token', run);
  assert.equal(r.code, 0);
  assert.deepEqual(went, ['https://github.com/a/old.git', at]);
});
