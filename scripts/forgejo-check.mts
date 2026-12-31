// Syncs with a real Forgejo: connect, list, create, push, take in a co-author's change and settle a conflict.
// Needs docker. Usage: npx tsx scripts/forgejo-check.mts [version]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { signedIn, sleep, startProcess } from '../test/helpers.js';
import { certificate, coAuthor } from '../test/githost.js';

const version = process.argv[2] ?? '15.0.15';
const image = `codeberg.org/forgejo/forgejo:${version}`;
const name = 'ool-forgejo-check';
const origin = 'https://127.0.0.1:3443';
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const forgejo = (...args: string[]) => docker('exec', '-u', 'git', name, 'forgejo', ...args);

const cert = certificate();
const certs = path.dirname(cert.trust.GIT_SSL_CAINFO);
// The server in the container runs as someone else. The key is made for this run.
fs.chmodSync(certs, 0o755);
fs.chmodSync(path.join(certs, 'k.pem'), 0o644);
const set = (section: string, key: string, value: string) => ['-e', `FORGEJO__${section}__${key}=${value}`];
let app: Awaited<ReturnType<typeof startProcess>> | undefined;
try {
  docker(
    ...['run', '-d', '--name', name, '-p', '127.0.0.1:3443:3000', '-v', `${certs}:/certs:ro`],
    ...set('server', 'PROTOCOL', 'https'),
    ...set('server', 'CERT_FILE', '/certs/c.pem'),
    ...set('server', 'KEY_FILE', '/certs/k.pem'),
    // Not the address that people use, as with many servers behind a proxy.
    ...set('server', 'ROOT_URL', 'https://forgejo.internal/'),
    ...set('security', 'INSTALL_LOCK', 'true'),
    ...set('database', 'DB_TYPE', 'sqlite3'),
    image,
  );
  // The certificate is this run's own, so git and the app trust it by name.
  const up = () => {
    try {
      return execFileSync('curl', ['-sf', '--cacert', cert.trust.GIT_SSL_CAINFO, `${origin}/api/v1/version`], { encoding: 'utf8' });
    } catch {
      return '';
    }
  };
  for (let i = 0; i < 120 && !up(); i++) await sleep(500);
  console.log(`Forgejo ${JSON.parse(up()).version}`);
  forgejo('admin', 'user', 'create', '--username', 'ada-l', '--email', 'ada@example.com', '--random-password', '--must-change-password=false');
  const tokenWith = (scopes: string) =>
    forgejo('admin', 'user', 'generate-access-token', '--username', 'ada-l', '--token-name', scopes.replace(/\W/g, '-'), '--raw', '--scopes', scopes);
  const full = tokenWith('write:repository,write:user');
  const pushOnly = tokenWith('write:repository,read:user');
  const readOnly = tokenWith('read:repository,read:user');
  const noUser = tokenWith('write:repository');

  app = await startProcess({ ...cert.trust, OPEN_OVERLEAF_GIT_HOSTS: '127.0.0.1' });
  const ada = await signedIn(app.base, 'ada');
  const P = (id: string, rest: string) => `/api/projects/${id}${rest}`;
  const connect = (token: string) => ada.call('PUT', '/api/me/hosts', { kind: 'forgejo', origin, token });
  const listed = () => ada.call('GET', `/api/hosts/repos?origin=${encodeURIComponent(origin)}`);
  const repos = async () => (await listed()).repos;
  const project = async (n: string) => (await ada.call('POST', '/api/projects', { name: n, template: 'blank' })).id as string;
  const fails = async (what: Promise<unknown>, words: RegExp) => {
    const e: any = await what.then(
      () => assert.fail(`this should have failed with ${words}`),
      (e) => e,
    );
    console.log(`  says: ${e.data?.error ?? e.message}`);
    assert.match(e.data?.error ?? '', words);
  };
  const write = (id: string, file: string, text: string) => ada.call('PUT', P(id, `/upload?path=${file}`), Buffer.from(text), true);

  console.log('A wrong token, and one that may not see the user');
  await fails(connect('0123456789012345678901234567890123456789'), /did not accept the token/);
  await fails(connect(noUser), /The token needs/);

  console.log('Connect, create and push');
  assert.equal((await connect(full))[0].login, 'ada-l');
  assert.deepEqual(await repos(), []);
  const id = await project('Paper');
  assert.equal((await ada.call('POST', P(id, '/sync/create-repo'), { name: 'joint', origin, private: true })).pushed, true);
  const st = await ada.call('GET', P(id, '/sync?fetch=1'));
  assert.deepEqual([st.fetchError, st.ahead, st.behind, st.remote, st.web], [null, 0, 0, `${origin}/ada-l/joint.git`, `${origin}/ada-l/joint`]);
  assert.deepEqual(await repos(), [
    { fullName: 'ada-l/joint', private: true, defaultBranch: 'main', cloneUrl: `${origin}/ada-l/joint.git`, webUrl: `${origin}/ada-l/joint` },
  ]);
  await fails(ada.call('POST', P(await project('Again'), '/sync/create-repo'), { name: 'joint', origin }), /already exists/);

  console.log('A co-author pushes, and both sides change the same line');
  for (const [k, v] of Object.entries({ GIT_SSL_CAINFO: cert.trust.GIT_SSL_CAINFO })) process.env[k] = v;
  const cy = coAuthor(origin.replace('https://', `https://ada-l:${full}@`) + '/ada-l/joint.git');
  cy.push('part.tex', 'Cy wrote this.\n');
  const pulled = await ada.call('POST', P(id, '/sync'), { message: '' });
  assert.deepEqual([pulled.state, pulled.pulled], ['ok', 1]);
  assert.equal(await (await ada.fetchRaw(P(id, '/raw?path=part.tex'))).text(), 'Cy wrote this.\n');
  cy.push('part.tex', 'Cy changed this.\n');
  await write(id, 'part.tex', 'Ada changed this.\n');
  const clash = await ada.call('POST', P(id, '/sync'), { message: 'Ada' });
  assert.deepEqual([clash.state, clash.conflicts], ['conflict', ['part.tex']]);
  await ada.call('POST', P(id, '/sync/resolve'), { path: 'part.tex', choice: 'ours' });
  assert.equal((await ada.call('POST', P(id, '/sync/finish'))).pushed, true);
  assert.equal(cy.read('part.tex'), 'Ada changed this.\n');

  console.log('Import the private repository');
  const { id: copy } = await ada.call('POST', '/api/projects/import-git', { url: `${origin}/ada-l/joint` });
  assert.equal(await (await ada.fetchRaw(P(copy, '/raw?path=part.tex'))).text(), 'Ada changed this.\n');

  console.log('Tokens that may do less');
  await connect(pushOnly);
  await write(id, 'part.tex', 'Once more.\n');
  assert.equal((await ada.call('POST', P(id, '/sync'), { message: 'x' })).pushed, true);
  await fails(ada.call('POST', P(await project('Third'), '/sync/create-repo'), { name: 'third', origin }), /The token needs/);
  await connect(readOnly);
  assert.equal((await repos()).length, 1);
  await write(id, 'part.tex', 'Not allowed.\n');
  await fails(ada.call('POST', P(id, '/sync'), { message: 'x' }), /refused the token/);

  console.log('More repositories than fit on one page');
  await connect(full);
  const curl = (...args: string[]) =>
    execFileSync('curl', ['-sf', '--cacert', cert.trust.GIT_SSL_CAINFO, '-H', `Authorization: token ${full}`, ...args], { encoding: 'utf8', maxBuffer: 1e8 });
  const add = (n: string) => curl('-H', 'Content-Type: application/json', '-d', JSON.stringify({ name: n }), `${origin}/api/v1/user/repos`);
  const own = JSON.parse(curl(`${origin}/swagger.v1.json`)).paths['/user/repos'].get.parameters;
  console.log(`  can be sorted by: ${JSON.stringify(own.find((x: any) => x.name === 'order_by'))}`);
  // Forgejo keeps these times in whole seconds, and the sync before this may have been in the same one.
  await sleep(1500);
  for (let i = 0; i < 55; i++) add(`many-${i}`);
  const all = await repos();
  assert.equal(new Set(all.map((r: any) => r.fullName)).size, 56);
  assert.match(all[0].fullName, /many-/, 'the last changed one first');

  console.log('More than are listed');
  for (let i = 0; i < 205; i++) add(`more-${i}`);
  // Times are whole seconds there. By its name this one would be the last.
  await sleep(1500);
  add('zz-newest');
  const cut = await listed();
  assert.deepEqual([cut.repos.length, cut.more, cut.repos[0].fullName], [250, true, 'ada-l/zz-newest']);
  console.log(`Forgejo ${version}: everything worked`);
} catch (e) {
  console.error(e);
  console.error(docker('logs', '--tail', '60', name));
  process.exitCode = 1;
} finally {
  await app?.stop();
  execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
}
process.exit();
