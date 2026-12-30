/** Two people in one project never look like one, whatever their ids are. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, signedIn, type Client } from './helpers.js';
import { listen } from './live.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
const people: Client[] = [];
before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
  for (let i = 0; i < 12; i++) {
    await ada.call('POST', '/api/admin/users', { username: `p${i}`, name: `Person ${i}`, password: 'correct horse' });
    people.push(await signedIn(srv.base, `p${i}`, false));
  }
});
after(() => srv.stop());

const P = (id: string, rest = '') => `/api/projects/${id}${rest}`;
const colors = async (id: string): Promise<Record<string, string>> =>
  Object.fromEntries((await ada.call('GET', P(id, '/members'))).map((m: any) => [m.username, m.color]));
const add = (id: string, i: number) => ada.call('POST', P(id, '/members'), { username: `p${i}`, role: 'editor' });

test('ten people have ten colors, and an eleventh shares one', async () => {
  const { id } = await ada.call('POST', '/api/projects', { name: 'Many' });
  for (let i = 0; i < 9; i++) await add(id, i);
  assert.equal(new Set(Object.values(await colors(id))).size, 10);
  await add(id, 9);
  await add(id, 10);
  const all = Object.values(await colors(id));
  assert.equal(new Set(all).size, 10);
  assert.ok(all.every((c) => all.filter((x) => x === c).length <= 2));
});

test('a color stays when others come and go, and is the same everywhere', async () => {
  const { id } = await ada.call('POST', '/api/projects', { name: 'Few' });
  for (let i = 0; i < 5; i++) await add(id, i);
  const was = await colors(id);
  const members = await ada.call('GET', P(id, '/members'));
  await ada.call('DELETE', P(id, `/members/${members.find((m: any) => m.username === 'p0').id}`));
  await add(id, 6);
  await ada.call('PATCH', P(id, `/members/${members.find((m: any) => m.username === 'p3').id}`), { role: 'viewer' });
  const now = await colors(id);
  for (const u of ['ada', 'p1', 'p2', 'p3', 'p4']) assert.equal(now[u], was[u], u);
  assert.equal(new Set(Object.values(now)).size, 6);

  const [one, two] = people.slice(1, 3);
  assert.equal((await one.call('GET', P(id))).me.color, now.p1);
  const heard = await listen(one, id);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(heard.news.find((n) => n.type === 'presence').users[0].color, now.p1);
  heard.close();
  await two.call('POST', P(id, '/chat'), { body: 'Hello' });
  assert.equal((await ada.call('GET', P(id, '/chat')))[0].color, now.p2);
  await two.call('POST', P(id, '/comments'), { file: 'main.tex', anchor: '{}', quote: 'x', body: `Look @[${members[0].id}]` });
  const waits = (await ada.call('GET', '/api/waiting')).items;
  assert.ok(waits.length);
  for (const w of waits) assert.equal(w.who.color, now.p2);
  assert.equal((await ada.call('GET', '/api/projects')).find((p: any) => p.id === id).people.find((p: any) => p.name === 'Person 1').color, now.p1);
});

test('people in a project from before this rule get their colors once and keep them', async () => {
  const { id } = await ada.call('POST', '/api/projects', { name: 'Old' });
  for (let i = 0; i < 6; i++) await add(id, i);
  srv.db.prepare('UPDATE members SET color = NULL WHERE project_id = ?').run(id);
  const first = await colors(id);
  assert.equal(new Set(Object.values(first)).size, 7);
  assert.deepEqual(await colors(id), first);
});
