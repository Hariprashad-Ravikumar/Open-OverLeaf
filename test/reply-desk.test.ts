/** What the page does when several people answer at once. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReplyBook, type ReplyPoint } from '../shared/reply.js';
import { ReplyDesk } from '../client/src/reply/desk.js';
import type { KeptAnswer } from '../client/src/texts.js';
import { waitFor } from './helpers.js';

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
  const down = { on: false };
  const call =
    (by: string) =>
    async (method: string, path: string, body: any = {}) => {
      await new Promise((r) => setTimeout(r, 3));
      log.push(`${by} ${method} ${path}`);
      const id = path.split('/')[2];
      if (down.on) throw Object.assign(new Error('The server cannot be reached.'), { status: 0 });
      if (method === 'POST' && !id) book.add(body.points);
      else if (method === 'PATCH') book.change(id, body.version, body, by);
      else if (path.endsWith('/split')) book.split(id, body.version, body.at, by);
      else if (path.endsWith('/merge')) book.merge(id, body.version, by);
      else if (path === '/reply/restore') book.restore(body.ids);
      else if (method === 'DELETE') book.remove(id.split('?')[0], Number(path.split('version=')[1]));
      return { points: JSON.parse(JSON.stringify(book.points)) as ReplyPoint[] };
    };
  return { book, call, log, down };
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

/** Answers on this device, as client/src/texts.ts keeps them. */
function drawer() {
  const all = new Map<string, KeptAnswer>();
  return { all, load: async () => new Map(all), save: async (id: string, a?: KeptAnswer) => void (a ? all.set(id, a) : all.delete(id)) };
}

test('an answer that finds no server waits, and goes out when the points are loaded again', async () => {
  const s = server();
  const kept = drawer();
  const ada = new ReplyDesk(s.call('ada'), kept);
  await ada.add([point]);
  s.down.on = true;
  ada.write('p1', 'Typed on a train');
  await ada.send('p1');
  assert.equal(ada.answerOf('p1'), 'Typed on a train');
  assert.equal(ada.offline, true);
  assert.deepEqual([...kept.all], [['p1', { answer: 'Typed on a train', seen: '' }]]);
  // Another tab, after this one was closed.
  s.down.on = false;
  const later = new ReplyDesk(s.call('ada'), kept);
  await later.load();
  await waitFor(() => s.book.points[0].answer === 'Typed on a train');
  await waitFor(() => kept.all.size === 0);
  await ada.load();
  assert.equal(ada.offline, false);
  assert.equal(ada.clashes.size, 0);
});

test('an answer that waited does not cover what someone else wrote meanwhile', async () => {
  const s = server();
  const kept = drawer();
  const ada = new ReplyDesk(s.call('ada'), kept);
  await ada.add([point]);
  s.down.on = true;
  ada.write('p1', 'Mine');
  await ada.send('p1');
  s.book.change('p1', 1, { answer: 'Theirs' }, 'Bob');
  s.down.on = false;
  await ada.load();
  await waitFor(() => ada.clashes.get('p1') === 'Mine');
  assert.equal(s.book.points[0].answer, 'Theirs');
  assert.equal(kept.all.size, 1, 'until they decide');
  await ada.settle('p1', null);
  assert.equal(kept.all.size, 0);
});

test('an answer to a point that was deleted meanwhile is shown, and can bring the point back', async () => {
  const s = server();
  const ada = new ReplyDesk(s.call('ada'));
  await ada.add([point]);
  ada.write('p1', 'Half an answer');
  s.book.remove('p1', 1);
  await ada.send('p1');
  assert.deepEqual([...ada.lost], [['p1', 'Half an answer']]);
  await ada.bringBack('p1');
  assert.equal(ada.lost.size, 0);
  assert.equal(s.book.points[0].answer, 'Half an answer');
});

test('deleting a point that changed since is refused, and a deleted one comes back', async () => {
  const s = server();
  const [ada, bob] = [new ReplyDesk(s.call('ada')), new ReplyDesk(s.call('bob'))];
  await ada.add([point]);
  await bob.load();
  await ada.change('p1', { answer: 'Long work' }, '');
  await assert.rejects(bob.remove('p1'), /changed this point/);
  assert.equal(bob.at('p1')!.answer, 'Long work', 'and shows what is new');
  await bob.remove('p1');
  assert.deepEqual(bob.points, []);
  await bob.restore(['p1']);
  assert.equal(s.book.points[0].answer, 'Long work');
});

test('a point that is gone is said to be gone', async () => {
  const s = server();
  const ada = new ReplyDesk(s.call('ada'));
  await ada.add([point]);
  s.book.remove('p1', 1);
  await assert.rejects(ada.change('p1', { answer: 'x' }, ''), /no longer there/);
  await ada.load();
  assert.deepEqual(ada.points, []);
});
