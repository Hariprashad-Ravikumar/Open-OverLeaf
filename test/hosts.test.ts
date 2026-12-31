/** GitLab and Forgejo beside GitHub: a token for each, their repositories, and syncing with them. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { onGitHub, originOf, repoWebUrl, typedOrigin } from '../shared/githosts.js';
import { scrubSecrets } from '../server/src/git.js';
import { remoteEnv } from '../server/src/remotes.js';
import { friendlyGitError } from '../server/src/service.js';
import { client, signedIn, startProcess, type Client } from './helpers.js';
import { certificate, coAuthor, standIn, type StandIn } from './githost.js';

const cert = certificate();
let srv: Awaited<ReturnType<typeof startProcess>>;
let ada: Client;
let bob: Client;
let lab: StandIn;
let forge: StandIn;
const P = (id: string, rest = '') => `/api/projects/${id}${rest}`;
const refused = (status: number, words: RegExp) => (e: any) => {
  assert.equal(e.status, status, e.message);
  assert.match(e.data.error, words);
  assert.doesNotMatch(e.data.error, /good-token|glpat-/, 'no token in an error');
  return true;
};
const write = (c: Client, id: string, file: string, text: string) => c.call('PUT', P(id, `/upload?path=${file}`), Buffer.from(text), true);
const read = async (c: Client, id: string, file: string) => (await c.fetchRaw(P(id, `/raw?path=${file}`))).text();

before(async () => {
  lab = await standIn('gitlab', cert);
  forge = await standIn('forgejo', cert);
  srv = await startProcess({ ...cert.trust, OPEN_OVERLEAF_GIT_HOSTS: '127.0.0.1' });
  ada = await signedIn(srv.base, 'ada');
  await ada.call('POST', '/api/admin/users', { username: 'bob', name: 'Bob', password: 'correct horse' });
  bob = await signedIn(srv.base, 'bob', false);
});
after(async () => {
  lab.close();
  forge.close();
  await srv.stop();
});

test('an address is read the same way everywhere', () => {
  for (const [typed, origin] of [
    ['codeberg.org', 'https://codeberg.org'],
    [' https://Git.Example.org/ ', 'https://git.example.org'],
    ['git.example.org:3000', 'https://git.example.org:3000'],
    ['https://git.example.org:443', 'https://git.example.org'],
    ['https://[::1]:3000', 'https://[::1]:3000'],
  ])
    assert.equal(typedOrigin(typed), origin);
  for (const bad of [
    '',
    'http://git.example.org',
    'https://me:secret@git.example.org',
    'https://me@git.example.org',
    'https://git.example.org/gitlab',
    'https://git.example.org/?x=1',
    'https://*.example.org',
    'https://git.example.org.',
    'ftp://git.example.org',
    'not an address',
  ])
    assert.throws(() => typedOrigin(bad), Error, bad);
  assert.throws(() => typedOrigin('git.example.org/gitlab'), /Leave out what comes after git\.example\.org\. A server that lives under a path/);
  assert.equal(originOf('https://git.example.org/a/b.git'), 'https://git.example.org');
  for (const none of [
    'http://git.example.org/a',
    'https://x@git.example.org/a',
    'git@git.example.org:a/b.git',
    'ssh://git@git.example.org/a/b',
    '/srv/a.git',
    '',
    null,
  ])
    assert.equal(originOf(none), null, String(none));
  assert.equal(repoWebUrl('https://gitlab.com/group/sub/paper.git'), 'https://gitlab.com/group/sub/paper');
  assert.equal(repoWebUrl('https://codeberg.org/ada/paper'), 'https://codeberg.org/ada/paper');
  assert.equal(repoWebUrl('https://github.com/ada/paper.v2.git'), 'https://github.com/ada/paper.v2');
  assert.equal(repoWebUrl('https://git.example.org/ada/paper.git'), null, 'nobody knows what is there');
  assert.equal(repoWebUrl('https://git.example.org/ada/paper.git', [{ origin: 'https://git.example.org' }]), 'https://git.example.org/ada/paper');
  assert.equal(repoWebUrl('git@github.com:ada/paper.git'), null);
});

test('no token shows in what git or a host says', () => {
  const hex = 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3';
  for (const text of [`glpat-Ab_c-12.01.xyz`, `Authorization: token ${hex}`, `https://${hex}`, `AUTHORIZATION: basic YWRhOng=`, 'https://ada:pw@x.org/a'])
    assert.doesNotMatch(scrubSecrets(`fatal: ${text} was refused`), /Ab_c|a94a|YWRh|:pw@/, text);
  assert.equal(scrubSecrets(`commit ${hex}`), `commit ${hex}`, 'a commit is no secret');
});

test('an error names the host and what its token needs', () => {
  const url = 'https://codeberg.org/ada/p403.git';
  const berg = { kind: 'forgejo', origin: 'https://codeberg.org', name: 'Codeberg' } as const;
  const denied = `remote: denied\nfatal: Authentication failed for '${url}/'`;
  assert.match(friendlyGitError(denied, url, berg, true), /^Codeberg refused the token.*write access to repositories/);
  assert.match(friendlyGitError(denied, url, berg, false), /needs a login. Add a token for Codeberg/);
  assert.match(friendlyGitError(`fatal: repository '${url}/' not found`, url, berg, true), /^Codeberg could not find/);
  assert.match(
    friendlyGitError(denied, 'https://git.example.org/a/b.git', null, false),
    /Connect git\.example\.org in your account settings, if it runs GitLab/,
  );
  assert.match(friendlyGitError('Permission denied (publickey)', 'git@x.org:a/b.git', null, false), /Permission denied|SSH URL/);
  const port = 'https://git.example.org:40483/a/b.git';
  assert.match(
    friendlyGitError("fatal: could not read Username for 'https://git.example.org:40483'", port, null, false),
    /needs a login/,
    'the port has a 404 in it',
  );
  assert.match(friendlyGitError(`fatal: unable to access '${url}/': Failed to connect`, url, berg, true), /Could not reach/, 'the name has a 403 in it');
});

for (const kind of ['gitlab', 'forgejo'] as const) {
  const host = () => (kind === 'gitlab' ? lab : forge);
  let id: string;

  test(`${kind}: a token is tried, kept and never given out`, async () => {
    const h = host();
    await assert.rejects(ada.call('PUT', '/api/me/hosts', { kind, origin: h.origin, token: 'wrong' }), refused(400, /did not accept the token/));
    const other = kind === 'gitlab' ? 'forgejo' : 'gitlab';
    await assert.rejects(ada.call('PUT', '/api/me/hosts', { kind: other, origin: h.origin, token: h.token }), refused(400, /There is no .* at https/));
    assert.ok(!(await ada.call('GET', '/api/me/hosts')).some((x: any) => x.origin === h.origin));
    const list = await ada.call('PUT', '/api/me/hosts', { kind, origin: `${h.origin}/`, token: ` ${h.token}\n` });
    const mine = list.find((x: any) => x.origin === h.origin);
    assert.deepEqual(mine, { kind, origin: h.origin, name: h.origin.slice(8), login: 'ada-l' });
    assert.doesNotMatch(JSON.stringify([list, await ada.call('GET', '/api/me')]), /good-token/);
    const row = new DatabaseSync(path.join(srv.dataDir, 'ool.db'), { readOnly: true }).prepare('SELECT * FROM git_hosts WHERE origin = ?').get(h.origin) as any;
    assert.match(row.token, /^v1\./, 'sealed');
    assert.deepEqual(await bob.call('GET', '/api/me/hosts'), [], 'nobody else has it');
    await assert.rejects(bob.call('GET', `/api/hosts/repos?origin=${encodeURIComponent(h.origin)}`), refused(400, /Add a token/));
  });

  test(`${kind}: all pages of the repositories are there, also when a page is shorter than asked for`, async () => {
    const h = host();
    for (let i = 0; i < 5; i++) h.add(kind === 'gitlab' ? `group/sub/paper-${i}` : `ada-l/paper-${i}`, i > 0, `2026-01-0${i + 1}T00:00:00Z`);
    h.most = 3;
    const { repos: list, more } = await ada.call('GET', `/api/hosts/repos?origin=${encodeURIComponent(h.origin)}`);
    h.most = 50;
    assert.equal(list.length, 5);
    assert.equal(more, false, 'that is all of them');
    const first = list.find((r: any) => r.fullName.endsWith('paper-0'));
    assert.deepEqual(first, {
      fullName: first.fullName,
      private: false,
      defaultBranch: 'main',
      cloneUrl: `${h.origin}/${first.fullName}.git`,
      webUrl: `${h.origin}/${first.fullName}`,
    });
    if (kind === 'forgejo') assert.match(list[0].fullName, /paper-4/, 'the last changed one first');
  });

  test(`${kind}: of very many repositories the last changed ones are there, and it says that there are more`, async () => {
    const many = await standIn(kind, cert);
    const at = `/api/hosts/repos?origin=${encodeURIComponent(many.origin)}`;
    try {
      for (let i = 0; i < 620; i++) many.repos.set(`ada-l/p${String(i).padStart(3, '0')}`, { private: true, at: new Date(1.7e12 + i * 1000).toISOString() });
      await ada.call('PUT', '/api/me/hosts', { kind, origin: many.origin, token: many.token });
      const { repos, more } = await ada.call('GET', at);
      assert.equal(more, true);
      assert.equal(repos[0].fullName, 'ada-l/p619', 'the one changed last');
      assert.equal(repos[1].fullName, 'ada-l/p618');
      if (kind === 'gitlab') return;
      // An older server knows no such order. Some say so, and some only give them by name.
      for (const order of ['refuses', 'ignores'] as const) {
        many.order = order;
        const old = await ada.call('GET', at);
        assert.deepEqual([old.repos.length, old.more, old.repos[0].fullName], [250, true, 'ada-l/p249'], order);
      }
    } finally {
      await ada.call('DELETE', `/api/me/hosts?origin=${encodeURIComponent(many.origin)}`);
      many.close();
    }
  });

  test(`${kind}: a new repository is made and pushed to`, async () => {
    const h = host();
    ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' }));
    h.writes = false;
    await assert.rejects(ada.call('POST', P(id, '/sync/create-repo'), { name: 'joint', origin: h.origin }), refused(400, /The token needs/));
    h.writes = true;
    const r = await ada.call('POST', P(id, '/sync/create-repo'), { name: 'joint', origin: h.origin, private: true });
    assert.equal(r.pushed, true);
    assert.equal(h.repos.get('ada-l/joint')?.private, true);
    const st = await ada.call('GET', P(id, '/sync?fetch=1'));
    assert.equal(st.fetchError, null);
    assert.deepEqual(
      [st.remote, st.web, st.hasToken, st.host.kind, st.host.origin],
      [`${h.origin}/ada-l/joint.git`, `${h.origin}/ada-l/joint`, true, kind, h.origin],
    );
    assert.equal((await ada.call('GET', '/api/projects')).find((p: any) => p.id === id).remote, `${h.origin}/ada-l/joint`);
    const { id: second } = await ada.call('POST', '/api/projects', { name: 'Again', template: 'blank' });
    await assert.rejects(ada.call('POST', P(second, '/sync/create-repo'), { name: 'joint', origin: h.origin }), refused(400, /already/));
  });

  test(`${kind}: changes go both ways, and a conflict is settled here`, async () => {
    const h = host();
    const cy = coAuthor(path.join(h.root, 'ada-l/joint.git'));
    const text = cy.read('main.tex');
    cy.push('part.tex', 'Cy wrote this.\n');
    assert.equal((await ada.call('GET', P(id, '/sync?fetch=1'))).behind, 1);
    await write(ada, id, 'mine.tex', 'Ada wrote this.\n');
    const both = await ada.call('POST', P(id, '/sync'), { message: 'Mine' });
    assert.deepEqual([both.state, both.pulled, both.pushed], ['ok', 1, true]);
    assert.equal(await read(ada, id, 'part.tex'), 'Cy wrote this.\n');
    assert.equal(cy.read('mine.tex'), 'Ada wrote this.\n');

    cy.push('main.tex', `% Cy\n${text}`);
    await write(ada, id, 'main.tex', `% Ada\n${text}`);
    const clash = await ada.call('POST', P(id, '/sync'), { message: 'Ada' });
    assert.deepEqual([clash.state, clash.conflicts], ['conflict', ['main.tex']]);
    await ada.call('POST', P(id, '/sync/resolve'), { path: 'main.tex', choice: 'ours' });
    assert.equal((await ada.call('POST', P(id, '/sync/finish'))).pushed, true);
    assert.match(cy.read('main.tex'), /^% Ada/);
  });

  test(`${kind}: a private repository is imported, also without .git at the end`, async () => {
    const h = host();
    const { id: copy } = await ada.call('POST', '/api/projects/import-git', { url: `${h.origin}/ada-l/joint` });
    assert.match(await read(ada, copy, 'main.tex'), /^% Ada/);
    assert.equal((await ada.call('GET', P(copy, '/sync?fetch=1'))).fetchError, null);
    await assert.rejects(bob.call('POST', '/api/projects/import-git', { url: `${h.origin}/ada-l/joint.git` }), refused(400, /needs a login. Connect 127/));
  });

  test(`${kind}: a token that ran out or is too weak is named as the reason`, async () => {
    const h = host();
    await write(ada, id, 'more.tex', 'More.\n');
    h.writes = false;
    await assert.rejects(ada.call('POST', P(id, '/sync'), { message: 'x' }), refused(502, /refused the token.*It needs/));
    h.writes = true;
    h.token = 'another';
    assert.match((await ada.call('GET', P(id, '/sync?fetch=1'))).fetchError, /refused the token/);
    h.token = 'good-token';
    assert.equal((await ada.call('POST', P(id, '/sync'), { message: 'x' })).pushed, true);
  });
}

test('a token that says whose it is goes to no other host', async () => {
  const before = [lab.asked.length, forge.asked.length];
  const put = (kind: string, origin: string, token: string) => ada.call('PUT', '/api/me/hosts', { kind, origin, token });
  for (const token of ['github_pat_11AAAA', 'ghp_abcdef', 'gho_abcdef']) {
    await assert.rejects(put('gitlab', lab.origin, token), refused(400, /token from GitHub.*was not sent/));
    await assert.rejects(put('forgejo', forge.origin, token), refused(400, /token from GitHub.*was not sent/));
  }
  await assert.rejects(put('forgejo', forge.origin, 'glpat-abc'), refused(400, /token from GitLab.*was not sent/));
  await assert.rejects(put('github', '', 'glpat-abc'), refused(400, /token from GitLab.*was not sent to GitHub/));
  await assert.rejects(ada.call('PUT', '/api/me/github', { token: 'glpat-abc' }), refused(400, /token from GitLab.*was not sent to GitHub/));
  assert.deepEqual([lab.asked.length, forge.asked.length], before);
  assert.equal((await ada.call('GET', '/api/me/hosts')).length, 2, 'the good ones stay');
});

test('an error says which field it is about', async () => {
  const field = async (kind: string, origin: string, token: string) =>
    ada.call('PUT', '/api/me/hosts', { kind, origin, token }).then(
      () => 'none',
      (e: any) => e.data.field,
    );
  assert.equal(await field('forgejo', 'http://git.example.org', 'x'), 'address');
  assert.equal(await field('gitlab', 'https://git.example.org/gitlab', 'x'), 'address');
  assert.equal(await field('forgejo', 'https://127.0.0.1:1', 'x'), 'address', 'nothing answers');
  assert.equal(await field('gitlab', forge.origin, 'x'), 'address', 'another kind of server');
  assert.equal(await field('gitlab', 'codeberg.org', 'x'), 'address');
  assert.equal(await field('forgejo', forge.origin, 'wrong'), 'token');
  assert.equal(await field('forgejo', forge.origin, 'two words'), 'token');
  assert.equal(await field('forgejo', forge.origin, 'glpat-x'), 'token');
});

test('the short form is GitHub, and nothing else is taken for it', async () => {
  assert.equal(onGitHub(' ada-l/one '), 'ada-l/one');
  assert.equal(onGitHub('ada/paper.git'), 'ada/paper');
  for (const none of ['group/sub/paper', 'https://git.example.org/a/b', './a', 'a/..', '-x/y', 'a', '']) assert.equal(onGitHub(none), null, none);
  await assert.rejects(ada.call('POST', '/api/projects/import-git', { url: 'group/sub/paper' }), refused(400, /whole address.*GitHub/));
});

test('each host only ever gets its own token', async () => {
  // The same machine at another port, and under another name, is another host.
  const third = await standIn('forgejo', cert);
  third.add('ada-l/public', false);
  try {
    const { id } = await ada.call('POST', '/api/projects', { name: 'Elsewhere', template: 'blank' });
    const plain = forge.origin.replace('https:', 'http:');
    for (const remote of [`${third.origin}/ada-l/public.git`, `${third.origin}/ada-l/none.git`, `${plain}/ada-l/joint.git`]) {
      await ada.call('POST', '/api/projects/import-git', { url: remote }).catch(() => {});
      await ada.call('POST', P(id, '/sync/link'), { remote });
      await ada.call('GET', P(id, '/sync?fetch=1'));
      await ada.call('POST', P(id, '/sync'), { message: 'x' }).catch(() => {});
    }
    await assert.rejects(
      ada.call('POST', P(id, '/sync/link'), { remote: forge.origin.replace('https://', 'https://ada-l@') + '/ada-l/joint.git' }),
      refused(400, /./),
    );
    assert.ok(third.asked.length > 3);
    assert.deepEqual(
      third.asked.filter((a) => a.authorization || a.privateToken),
      [],
    );
    // The two that are connected saw their own and nothing else.
    const basic = `basic ${Buffer.from('ada-l:good-token').toString('base64')}`;
    assert.deepEqual([...new Set(lab.asked.filter((a) => !a.url.startsWith('/api/')).map((a) => a.authorization ?? basic))], [basic]);
    assert.ok(forge.asked.every((a) => !a.privateToken || a.url.startsWith('/api/v4/')));

    // A link that is changed later takes the token of the new address, which is none here.
    await ada.call('POST', P(id, '/sync/link'), { remote: `${forge.origin}/ada-l/joint.git` });
    assert.equal((await ada.call('GET', P(id, '/sync?fetch=1'))).hasToken, true);
    third.asked.length = 0;
    await ada.call('POST', P(id, '/sync/link'), { remote: `${third.origin}/ada-l/public.git` });
    assert.equal((await ada.call('GET', P(id, '/sync?fetch=1'))).hasToken, false);
    assert.ok(third.asked.length && third.asked.every((a) => !a.authorization));
  } finally {
    third.close();
  }
});

test('a host that sends on to another address takes no token along', async () => {
  const third = await standIn('forgejo', cert);
  third.add('ada-l/joint', false);
  // With this setting git follows such an answer where no token is at stake.
  const own = await startProcess({ ...cert.trust, OPEN_OVERLEAF_PRIVATE_URLS: '1' });
  try {
    const me = await signedIn(own.base, 'ada');
    await me.call('PUT', '/api/me/hosts', { kind: 'forgejo', origin: forge.origin, token: forge.token });
    const { id } = await me.call('POST', '/api/projects', { name: 'Moved', template: 'blank' });
    await me.call('POST', P(id, '/sync/link'), { remote: `${forge.origin}/ada-l/joint.git` });
    for (const status of [301, 302, 307, 308]) {
      forge.odd = (req, res) => (res.writeHead(status, { location: third.origin + req.url }).end(), true);
      await assert.rejects(me.call('POST', P(id, '/sync'), { message: 'x' }), refused(502, /sends on to another address/));
      await assert.rejects(me.call('POST', '/api/projects/import-git', { url: `${forge.origin}/ada-l/joint.git` }), refused(400, /sends on/));
      await assert.rejects(me.call('GET', `/api/hosts/repos?origin=${encodeURIComponent(forge.origin)}`), refused(400, /sends on to https/));
      await assert.rejects(me.call('PUT', '/api/me/hosts', { kind: 'forgejo', origin: forge.origin, token: 'x' }), refused(400, /sends on to https/));
      await assert.rejects(me.call('POST', P(id, '/sync/create-repo'), { name: 'n', origin: forge.origin }), refused(400, /sends on to https/));
    }
    assert.deepEqual(third.asked, []);
    // Only the first question goes through, and the rest is sent on.
    forge.odd = (req, res) =>
      req.url!.endsWith('git-upload-pack') && req.method === 'POST' && (res.writeHead(307, { location: third.origin + req.url }).end(), true);
    await assert.rejects(me.call('POST', '/api/projects/import-git', { url: `${forge.origin}/ada-l/joint.git` }), refused(400, /./));
    assert.deepEqual(third.asked, []);
  } finally {
    forge.odd = null;
    third.close();
    await own.stop();
  }
});

test('with a sign-in, git stays at the address', async () => {
  const none = { localGit: false, gitHosts: [], privateUrls: true };
  const follows = async (url: string, signIn: { login: string; token: string } | null) => {
    const env = await remoteEnv(none, url, signIn);
    const key = Object.keys(env).find((k) => env[k] === 'http.followRedirects')!;
    return env[key.replace('KEY', 'VALUE')] !== 'false';
  };
  const mine = { login: 'ada', token: 'x' };
  assert.deepEqual(await Promise.all([follows('https://gitlab.com/a/b', null), follows('https://gitlab.com/a/b', mine)]), [true, false]);
  assert.deepEqual(await Promise.all([follows('https://git.example.org/a/b', null), follows('https://git.example.org/a/b', mine)]), [true, false]);
  // A new name on github.com is looked up first, and git is then given the new address.
  assert.equal(await follows('https://github.com/a/b', mine), false);
});

test('what is no git host is refused with a reason', async () => {
  const put = (kind: string, origin: string, token = 'x') => ada.call('PUT', '/api/me/hosts', { kind, origin, token });
  await assert.rejects(put('gitlab', 'https://github.com'), refused(400, /That is GitHub/));
  await assert.rejects(put('gitlab', 'codeberg.org'), refused(400, /That is Codeberg/));
  await assert.rejects(put('bitbucket', 'https://bitbucket.org'), refused(400, /Pick/));
  await assert.rejects(put('forgejo', 'http://127.0.0.1:1'), refused(400, /https/));
  await assert.rejects(put('forgejo', 'https://127.0.0.1:1'), refused(502, /Nothing answers/));
  await assert.rejects(put('forgejo', forge.origin, 'two words'), refused(400, /does not look like a token/));
  await assert.rejects(put('forgejo', forge.origin, 'a\r\nX-Evil: 1'), refused(400, /does not look like a token/));
  forge.odd = (_req, res) => (res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>Hello</h1>'), true);
  await assert.rejects(put('forgejo', forge.origin), refused(400, /There is no Forgejo/));
  forge.odd = (_req, res) => (res.writeHead(200).end('{"login":"a:b"}'), true);
  await assert.rejects(put('forgejo', forge.origin), refused(400, /There is no Forgejo/));
  forge.odd = (_req, res) => (res.writeHead(500).end('{"message":"broken, token 0123456789012345678901234567890123456789"}'), true);
  await assert.rejects(put('forgejo', forge.origin), (e: any) => (assert.doesNotMatch(e.data.error, /0123456789/), refused(502, /answered with an error/)(e)));
  forge.odd = null;
});

test('a server on a private network needs the word of whoever runs this one', async () => {
  const strict = await startProcess(cert.trust);
  try {
    const me = await signedIn(strict.base, 'ada');
    const before = forge.asked.length;
    await assert.rejects(
      me.call('PUT', '/api/me/hosts', { kind: 'forgejo', origin: forge.origin, token: 'x' }),
      refused(502, /private network.*GIT_HOSTS=127/),
    );
    assert.equal(forge.asked.length, before);
  } finally {
    await strict.stop();
  }
});

test('guests get none of this', async () => {
  const { id } = await ada.call('POST', '/api/projects', { name: 'Shared', template: 'blank' });
  await ada.call('POST', P(id, '/sync/link'), { remote: `${forge.origin}/ada-l/joint.git` });
  const { token } = await ada.call('POST', P(id, '/share-links'), { role: 'viewer', guests: true });
  const g = client(srv.base);
  await g.call('POST', `/api/join/${token}/guest`, { name: 'Emmy' });
  for (const [method, url, body] of [
    ['GET', '/api/me/hosts'],
    ['PUT', '/api/me/hosts', { kind: 'forgejo', origin: forge.origin, token: forge.token }],
    ['DELETE', `/api/me/hosts?origin=${encodeURIComponent(forge.origin)}`],
    ['GET', `/api/hosts/repos?origin=${encodeURIComponent(forge.origin)}`],
    ['GET', P(id, '/sync')],
    ['POST', P(id, '/sync/create-repo'), { name: 'x', origin: forge.origin }],
  ] as [string, string, unknown?][])
    await assert.rejects(g.call(method, url, body), (e: any) => (assert.equal(e.status, 403, `${method} ${url}`), true));
  assert.equal((await g.call('GET', '/api/projects'))[0].remote, null);
});

test('a token that is removed is gone', async () => {
  const at = `/api/me/hosts?origin=${encodeURIComponent(lab.origin)}`;
  assert.ok(!(await ada.call('DELETE', at)).some((h: any) => h.origin === lab.origin));
  const { id } = await ada.call('POST', '/api/projects', { name: 'After', template: 'blank' });
  await ada.call('POST', P(id, '/sync/link'), { remote: `${lab.origin}/ada-l/joint.git` });
  const st = await ada.call('GET', P(id, '/sync?fetch=1'));
  assert.deepEqual([st.hasToken, st.host, st.web], [false, null, null]);
  assert.match(st.fetchError, /needs a login/);
  await assert.rejects(ada.call('POST', P(id, '/sync/create-repo'), { name: 'x', origin: lab.origin }), refused(400, /Add a token/));
  // Nothing of it was ever written where git keeps its settings.
  assert.throws(() => execFileSync('grep', ['-rlE', 'good-token|YWRhLWw6', path.join(srv.dataDir, 'projects')]), 'grep finds nothing');
});
