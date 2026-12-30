/** What the page does when several people answer at once. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReplyBook, type ReplyPoint } from '../shared/reply.js';
import { ReplyDesk } from '../client/src/reply/desk.js';

function server() {
  const book = new ReplyBook(
    [],
    (
      (n) => () =>
        `p${n++}`
    )(1),
    () => 0,
  );
  const log: string[] = [];
  const call =
    (by: string) =>
    async (method: string, path: string, body: any = {}) => {
      await new Promise((r) => setTimeout(r, 3));
      log.push(`${by} ${method} ${path}`);
      const id = path.split('/')[2];
      if (method === 'POST' && !id) book.add(body.points);
      else if (method === 'PATCH') book.change(id, body.version, body, by);
      else if (path.endsWith('/split')) book.split(id, body.version, body.at, by);
      else if (path.endsWith('/merge')) book.merge(id, body.version, by);
      return { points: JSON.parse(JSON.stringify(book.points)) as ReplyPoint[] };
    };
  return { book, call, log };
}
const point = { reviewer: 'Reviewer 1', part: '', label: '1', text: 'One. Two.' };

test('quick changes to one point go out in order and all arrive', async () => {
  const s = server();
  const ada = new ReplyDesk(s.call('ada'));
  await ada.add([point]);
  await Promise.all([ada.change('p1', { answer: 'A' }, ''), ada.change('p1', { state: 'done' }), ada.change('p1', { answer: 'AB' }, 'A')]);
  assert.deepEqual([s.book.points[0].answer, s.book.points[0].state, s.book.points[0].version], ['AB', 'done', 4]);
  assert.equal(ada.saving.size, 0);
});

test('a state set by one and an answer written by another are both kept', async () => {
  const s = server();
  const [ada, bob] = [new ReplyDesk(s.call('ada')), new ReplyDesk(s.call('bob'))];
  await ada.add([point]);
  await bob.load();
  await ada.change('p1', { answer: 'Mine' }, '');
  await bob.change('p1', { state: 'done' });
  assert.deepEqual([bob.at('p1')!.answer, bob.at('p1')!.state], ['Mine', 'done']);
});

test('two answers to one point wait for a decision, whether or not the page had heard of the other', async () => {
  for (const heard of [false, true]) {
    const s = server();
    const [ada, bob] = [new ReplyDesk(s.call('ada')), new ReplyDesk(s.call('bob'))];
    await ada.add([point]);
    await bob.load();
    await ada.change('p1', { answer: 'From Ada' }, '');
    if (heard) await bob.load();
    await bob.change('p1', { answer: 'From Bob' }, '');
    assert.equal(s.book.points[0].answer, 'From Ada');
    assert.equal(bob.clashes.get('p1'), 'From Bob');
    await bob.settle('p1', 'Both');
    assert.equal(s.book.points[0].answer, 'Both');
    assert.equal(bob.clashes.size, 0);
  }
});

test('a point that is gone is said to be gone', async () => {
  const s = server();
  const ada = new ReplyDesk(s.call('ada'));
  await ada.add([point]);
  s.book.remove('p1');
  await assert.rejects(ada.change('p1', { answer: 'x' }, ''), /no longer there/);
  await ada.load();
  assert.deepEqual(ada.points, []);
});
