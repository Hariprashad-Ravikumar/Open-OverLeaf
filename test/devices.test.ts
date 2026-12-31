/** One person on two devices, who has a name and no account. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import type { Note, NotesAnswer } from '../shared/notes.js';
import { reassign } from '../shared/reassign.js';
import { applyTracked, listChanges, settle } from '../shared/tracking.js';
import { client, signedIn, startServer, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let id: string;
let link: string;
const status = (n: number) => (e: any) => (assert.equal(e.status, n, e.message), true);
const url = (p = '') => `/api/projects/${id}${p}`;
type Guest = Client & { id: string };
const me = async (c: Client) => (await c.call('GET', '/api/me')).user;
async function guest(name: string, token = link): Promise<Guest> {
  const c = client(srv.base);
  await c.call('POST', `/api/join/${token}/guest`, { name });
  return Object.assign(c, { id: (await me(c)).id });
}
const members = async () => (await ada.call<any[]>('GET', url('/members'))).filter((m) => m.guest);
const notes = async (c: Client) => (await c.call<NotesAnswer>('GET', url('/notes?all=1'))).notes;
const remark = async (c: Client, body: string) => (await c.call<{ note: Note }>('POST', url('/notes'), { body })).note;

before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' }));
  await ada.call('PUT', url('/upload?path=main.tex'), Buffer.from('One paragraph with some words.\n'), true);
  link = (await ada.call('POST', url('/share-links'), { role: 'reviewer', guests: true })).token;
});
after(() => srv.stop());

test('suggestions change hands without a change to the text', () => {
  const doc = new Y.Doc();
  doc.getText('content').insert(0, 'One two three four.');
  const a = { id: 'a', name: 'A' };
  const b = { id: 'b', name: 'B' };
  applyTracked(doc, [{ from: 4, to: 7, insert: 'zwei' }], a);
  applyTracked(doc, [{ from: 15, to: 15, insert: 'and ' }], b);
  const before = doc.getText('content').toString();
  const ids = listChanges(doc).map((c) => c.ids);
  reassign(doc, 'a', { id: 'c', name: 'C' });
  assert.equal(doc.getText('content').toString(), before);
  assert.deepEqual(
    listChanges(doc).map((c) => [c.user, c.name]),
    [
      ['c', 'C'],
      ['b', 'B'],
    ],
  );
  assert.deepEqual(
    listChanges(doc).map((c) => c.ids),
    ids,
  );
  settle(doc, null, false);
  assert.equal(doc.getText('content').toString(), 'One two three four.');
});

test('a link takes a guest to another device once, and to nobody else', async () => {
  const laptop = await guest('Hans Weber');
  const first = await remark(laptop, 'Mine');
  const old = await laptop.call('POST', '/api/me/device');
  const { token, until } = await laptop.call('POST', '/api/me/device');
  assert.ok(until > Date.now() + 23 * 3600_000 && until <= Date.now() + 24 * 3600_000);
  const kept = srv.db.prepare('SELECT * FROM device_links WHERE user_id = ?').all(laptop.id) as any[];
  assert.equal(kept.length, 1, 'a new link ends the one before');
  assert.ok(!JSON.stringify(kept).includes(token), 'the link itself is not stored');

  const tablet = client(srv.base);
  await assert.rejects(tablet.call('GET', `/api/same/${old.token}`), status(404));
  assert.deepEqual(await tablet.call('GET', `/api/same/${token}`), { name: 'Hans Weber' });
  assert.deepEqual(await tablet.call('GET', `/api/same/${token}`), { name: 'Hans Weber' }, 'a preview of the link does not use it up');
  const res = await fetch(`${srv.base}/api/same/${token}`, { method: 'POST' });
  assert.equal(res.status, 403, 'another site can not use it');
  assert.deepEqual(await tablet.call('POST', `/api/same/${token}`), { project: id });
  assert.equal((await me(tablet)).id, laptop.id);
  assert.notEqual(tablet.cookie, laptop.cookie);
  assert.equal((await me(laptop)).id, laptop.id, 'the first device goes on');
  await tablet.call('DELETE', url(`/comments/${first.id}`));
  await assert.rejects(client(srv.base).call('POST', `/api/same/${token}`), status(404), 'it works once');

  const late = await laptop.call('POST', '/api/me/device');
  srv.db.prepare('UPDATE device_links SET until = ?').run(Date.now() - 1);
  await assert.rejects(client(srv.base).call('GET', `/api/same/${late.token}`), status(404));
  await assert.rejects(client(srv.base).call('POST', `/api/same/${late.token}`), status(404));

  await assert.rejects(ada.call('POST', '/api/me/device'), status(400), 'people with an account sign in');
  await assert.rejects(client(srv.base).call('POST', '/api/me/device'), status(401));
  const { token: more } = await laptop.call('POST', '/api/me/device');
  await assert.rejects(ada.call('POST', `/api/same/${more}`), status(409));
  assert.equal((await me(ada)).name, 'ADA');
});

test('someone who gave their name on both devices becomes one person', async () => {
  const laptop = await guest('Emmy');
  const tablet = await guest('Emmy N');
  await remark(laptop, 'From the laptop');
  const late = await remark(tablet, 'From the tablet');
  await ada.call('POST', url('/comments'), { threadId: late.id, body: 'Yes?' });
  const p = await tablet.call('GET', url('/paragraph?file=main.tex&line=1'));
  await tablet.call('POST', url('/paragraph'), { ...p, old: p.text, text: p.text.replace('some', 'many') });
  await laptop.call('POST', url('/finished'), {});
  await tablet.call('POST', url('/finished'), {});
  const { token } = await laptop.call('POST', '/api/me/device');
  await assert.rejects(tablet.call('POST', `/api/same/${token}`), (e: any) => status(409)(e) && /You are Emmy N/.test(e.data.error));
  await tablet.call('POST', `/api/same/${token}`, { join: true });
  assert.equal((await me(tablet)).id, laptop.id);
  assert.equal((await members()).filter((m) => /^Emmy/.test(m.name)).length, 1);
  const list = await notes(laptop);
  assert.deepEqual(
    list.filter((n) => /^From/.test(n.body ?? '')).map((n) => n.user.id),
    [laptop.id, laptop.id],
  );
  assert.equal(list.find((n) => n.kind === 'suggestion')!.user.id, laptop.id);
  assert.ok((await laptop.call('GET', '/api/waiting')).items.some((i: any) => i.kind === 'reply' && i.threadId === late.id));
  assert.equal((await ada.call<any[]>('GET', url('/finished'))).filter((f) => /^Emmy/.test(f.user.name)).length, 1);
  assert.equal(srv.db.prepare('SELECT 1 FROM users WHERE id = ?').get(tablet.id), undefined);
});

test('the owner can say that two guests of one name are one person', async () => {
  const one = await guest('Hans');
  const two = await guest('Hans');
  const other = await guest('Vic');
  await remark(two, 'Second device');
  const merge = (c: Client, from: string, into: string) => c.call('POST', url(`/members/${from}/merge`), { into });
  await assert.rejects(merge(one, two.id, one.id), status(403));
  await assert.rejects(merge(ada, other.id, one.id), status(400), 'only when the names are the same');
  await assert.rejects(merge(ada, one.id, one.id), status(400));
  await assert.rejects(merge(ada, one.id, 'nobody'), status(400));
  // A guest can have other projects, which this owner has no say in.
  const { id: elsewhere } = await ada.call('POST', '/api/projects', { name: 'Other', template: 'blank' });
  const open = await ada.call('POST', `/api/projects/${elsewhere}/share-links`, { role: 'viewer', guests: true });
  await one.call('POST', `/api/join/${open.token}`);
  await assert.rejects(merge(ada, two.id, one.id), (e: any) => status(409)(e) && /another project/.test(e.data.error));
  await ada.call('DELETE', `/api/projects/${elsewhere}/share-links/${open.token}`);

  const left = await merge(ada, two.id, one.id);
  assert.equal(left.filter((m: any) => m.name === 'Hans (guest)').length, 1);
  assert.equal((await me(two)).id, one.id, 'the second device goes on as the same person');
  assert.equal((await notes(one)).find((n) => n.body === 'Second device')!.user.id, one.id);
});

test('a browser that comes back stays signed in', async () => {
  const g = await guest('Lise');
  const soon = Date.now() + 86400_000;
  srv.db.prepare('UPDATE sessions SET expires_at = ? WHERE user_id = ?').run(soon, g.id);
  await me(g);
  assert.ok((srv.db.prepare('SELECT expires_at AS at FROM sessions WHERE user_id = ?').get(g.id) as any).at > soon + 86400_000);
  assert.equal((await me(g)).id, g.id);
});
