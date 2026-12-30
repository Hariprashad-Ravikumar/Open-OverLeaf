import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, signedIn, client, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let bob: Client;
let id: string;

// The smallest files that start with the right bytes.
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([40, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(40)]);

before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
  await ada.call('POST', '/api/admin/users', { username: 'bob', name: 'Bob', password: 'correct horse' });
  bob = client(srv.base);
  await bob.call('POST', '/api/login', { username: 'bob', password: 'correct horse' });
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper' }));
});
after(() => srv.stop());

const row = async (c: Client) => (await c.call<any[]>('GET', '/api/projects')).find((p) => p.id === id);

test('tags are kept per person, cleaned up, and gone with an empty list', async () => {
  assert.deepEqual((await row(ada)).tags, []);
  await ada.call('PUT', `/api/projects/${id}/tags`, { tags: ['thesis', '  2027 ', 'thesis', '', 'x'.repeat(200)] });
  assert.deepEqual((await row(ada)).tags, ['2027', 'thesis', 'x'.repeat(40)]);
  await ada.call('POST', `/api/projects/${id}/members`, { username: 'bob', role: 'viewer' });
  assert.deepEqual((await row(bob)).tags, [], "Ada's tags are not Bob's");
  await bob.call('PUT', `/api/projects/${id}/tags`, { tags: ['to read'] });
  assert.deepEqual((await row(bob)).tags, ['to read']);
  await ada.call('PUT', `/api/projects/${id}/tags`, { tags: [] });
  assert.deepEqual((await row(ada)).tags, []);
  assert.deepEqual((await row(bob)).tags, ['to read']);
});

test('the first page picture is kept for the projects page', async () => {
  assert.equal((await row(ada)).thumb, null);
  await ada.call('PUT', `/api/projects/${id}/thumb`, WEBP, true);
  const { thumb } = await row(ada);
  assert.ok(thumb > 0);
  const res = await ada.fetchRaw(`/api/projects/${id}/thumb?t=${thumb}`);
  assert.equal(res.headers.get('content-type'), 'image/webp');
  assert.equal(Buffer.compare(Buffer.from(await res.arrayBuffer()), WEBP), 0);
  await ada.call('PUT', `/api/projects/${id}/thumb`, PNG, true);
  assert.equal((await ada.fetchRaw(`/api/projects/${id}/thumb`)).headers.get('content-type'), 'image/png');
});

test('only a small picture from someone who can edit is taken', async () => {
  await assert.rejects(ada.call('PUT', `/api/projects/${id}/thumb`, Buffer.from('<svg onload=alert(1)>'), true), /400/);
  await assert.rejects(ada.call('PUT', `/api/projects/${id}/thumb`, Buffer.concat([PNG, Buffer.alloc(400_000)]), true), /413/);
  await assert.rejects(bob.call('PUT', `/api/projects/${id}/thumb`, PNG, true), /403/);
});

test('people outside the project get neither its picture nor its tags', async () => {
  await ada.call('POST', '/api/admin/users', { username: 'eve', name: 'Eve', password: 'correct horse' });
  const eve = client(srv.base);
  await eve.call('POST', '/api/login', { username: 'eve', password: 'correct horse' });
  assert.equal((await eve.fetchRaw(`/api/projects/${id}/thumb`)).status, 404);
  await assert.rejects(eve.call('PUT', `/api/projects/${id}/tags`, { tags: ['mine'] }), /404/);
});
