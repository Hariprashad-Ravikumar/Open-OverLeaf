/** The list of a shared project: what several people do to it at once has to end the same for all of them. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { cut, glue, Manifest, numbered, packBatch, Pieces, placed, unpackBatch, type SharedFile } from '../shared/shared-project.js';
import { linkPath, readLink, relayAddress, roomAddress, typedAddress } from '../shared/sharelink.js';
import { newRoom } from '../shared/room.js';

const file = (id: string, path: string): SharedFile => ({ id, path, kind: 'text' });
const paths = (m: Manifest) => [...m.list().values()].map((f) => `${f.id} ${f.path}`).sort();
/** The same numbers every time, so that a run that fails can be looked at. */
function dice(seed: number) {
  return (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return Math.floor((seed / 0x80000000) * n);
  };
}

test('two files with one name: the lowest id keeps it, and nothing is lost', () => {
  assert.equal(numbered('a/fig.png', 2), 'a/fig (2).png');
  assert.equal(numbered('.gitkeep', 2), '.gitkeep (2)');
  const at = (list: SharedFile[]) => Object.fromEntries([...placed(list).values()].map((f) => [f.id, f.path]));
  assert.deepEqual(at([file('b', 'x.tex'), file('a', 'x.tex'), file('c', 'x.tex')]), { a: 'x.tex', b: 'x (2).tex', c: 'x (3).tex' });
  assert.deepEqual(at([file('a', 'x.tex'), file('b', 'x.tex'), file('c', 'x (2).tex')]), { a: 'x.tex', b: 'x (3).tex', c: 'x (2).tex' });
  // A name can't be a file and a folder at once.
  assert.deepEqual(at([file('a', 'ch'), file('b', 'ch/one.tex')]), { a: 'ch (2)', b: 'ch/one.tex' });
});

test('paths and values that somebody made up do not get through', () => {
  const m = new Manifest();
  const files = m.doc.getMap<Y.Map<unknown>>('files');
  for (const [id, path] of Object.entries({ a: '../../x', b: '.git/config', c: '/etc/passwd', d: 'ok.tex', e: 5, f: 'a\0b', g: 'x/../y' })) {
    files.set(id, new Y.Map(Object.entries({ path, kind: 'text' })));
  }
  files.set('h', 'no map' as never);
  files.set('i', new Y.Map(Object.entries({ path: 'p.png', kind: 'blob', blob: '../x' })));
  files.set('../../k', new Y.Map(Object.entries({ path: 'k.tex', kind: 'text' })));
  assert.deepEqual(paths(m), ['c etc/passwd', 'd ok.tex']);
  const c = m.doc.getMap<Y.Map<unknown>>('comments');
  c.set('x', new Y.Map(Object.entries({ threadId: 'x', body: { toString: 'no' } })));
  c.set('y', new Y.Map(Object.entries({ threadId: 'y', body: 'Fine', userName: ['a'], createdAt: 'z', anchor: 3, spot: '{x' })));
  c.set('z', new Y.Map(Object.entries({ threadId: 'gone', body: 'An answer to nothing' })));
  assert.deepEqual(
    m.comments().map((x) => [x.id, x.userName, x.createdAt, x.anchor]),
    [['y', 'Somebody', 0, '']],
  );
  assert.ok(!('spot' in m.comments()[0]), 'the page would stop on a place that can not be read');
  m.doc.getMap('meta').set('name', { a: 1 });
  assert.equal(m.meta().name, '');
});

test('a deleted file is told from one that has not arrived', () => {
  const m = new Manifest();
  m.set(file('a', 'a.tex'));
  m.remove('a');
  assert.ok(m.gone('a') && !m.gone('b'));
  const n = new Manifest();
  Y.applyUpdate(n.doc, Y.encodeStateAsUpdate(m.doc));
  assert.ok(n.gone('a'));
});

test('200 runs: changes in any order, twice and late, lead every copy to the same project', () => {
  for (let run = 0; run < 200; run++) {
    const roll = dice(run + 1);
    const n = 2 + (run % 2);
    const copies = Array.from({ length: n }, () => new Manifest());
    const sent: Uint8Array[][] = copies.map(() => []);
    copies.forEach((m, i) => m.doc.on('update', (u: Uint8Array, o: unknown) => o !== 'remote' && copies.forEach((_, j) => j !== i && sent[j].push(u))));
    const names = ['a.tex', 'b.tex', 'ch/a.tex', 'ch', 'fig.png'];
    let made = 0;
    for (let k = 0; k < 40; k++) {
      const i = roll(n);
      const m = copies[i];
      const ids = [...m.list().keys()];
      const id = ids[roll(ids.length || 1)];
      const what = roll(8);
      const path = names[roll(names.length)];
      if (what < 3 || !id)
        m.change(() => m.set({ ...file(`f${roll(1000)}-${made++}`, path), ...(roll(3) ? {} : { kind: 'blob', blob: 'A'.repeat(43), size: 3 }) }));
      else if (what === 3) m.move(id, path);
      else if (what === 4) m.remove(id);
      else if (what === 5) m.setMeta({ name: `P${k}`, main: id, trackAll: !!roll(2) });
      else {
        const list = m.comments();
        const c = {
          id: `c${made}`,
          threadId: `c${made++}`,
          fileId: id,
          file: path,
          anchor: '{}',
          quote: '',
          body: `Remark ${k}`,
          createdAt: k,
          resolved: 0,
          userId: `u${i}`,
          userName: 'X',
        };
        if (what === 6 || !list.length) m.change(() => m.setComments([...list, c]));
        else m.change(() => m.setComments(list.flatMap((x, j) => (j === roll(list.length) ? [] : [{ ...x, resolved: roll(2) }]))));
      }
      // Some of it arrives now, in any order, and some of it twice.
      const j = roll(n);
      for (let t = roll(4); t > 0 && sent[j].length; t--) {
        const at = roll(sent[j].length);
        Y.applyUpdate(copies[j].doc, sent[j][at], 'remote');
        if (roll(4)) sent[j].splice(at, 1);
      }
    }
    copies.forEach((m, j) => {
      while (sent[j].length) Y.applyUpdate(m.doc, sent[j].splice(roll(sent[j].length), 1)[0], 'remote');
    });
    for (const m of copies.slice(1)) {
      assert.deepEqual(paths(m), paths(copies[0]), `run ${run}`);
      assert.deepEqual(m.comments(), copies[0].comments(), `run ${run}`);
      assert.deepEqual(m.meta(), copies[0].meta(), `run ${run}`);
    }
    const all = [...copies[0].list().values()].map((f) => f.path);
    assert.equal(new Set(all).size, all.length, 'every file has a place of its own');
  }
});

test('a batch comes back as it was, also from parts in any order', () => {
  const batch = {
    who: 'ada',
    changes: [
      ['', new Uint8Array([1, 2])],
      ['f1', new Uint8Array(3000).fill(7)],
    ] as [string, Uint8Array][],
    parts: [],
  };
  const plain = packBatch(batch);
  assert.deepEqual(unpackBatch(plain), batch);
  const parts = cut(plain, 700).map((data, part, all) => ({ id: 'x', part, of: all.length, data }));
  assert.deepEqual(glue(parts.map((p) => p.data)), plain);
  const p = new Pieces();
  const [last, ...rest] = [...parts].reverse();
  assert.equal(p.add(last, 9), null);
  for (const [i, x] of rest.slice(0, -1).entries()) assert.equal(p.add(x, 8 - i), null);
  assert.equal(p.first(), 9 - (parts.length - 2));
  // Somebody else's snapshot carries what is not complete yet.
  const q = new Pieces();
  let whole: Uint8Array | null = null;
  for (const x of unpackBatch(packBatch({ who: '', changes: [], parts: p.rest() })).parts!) whole ??= q.add(x, 1);
  whole ??= q.add(parts[0], 20);
  assert.deepEqual(whole, plain);
  assert.equal(new Pieces().add({ id: 'x', part: 0, of: 1e9, data: plain }, 1), null);
});

test('a link comes back as it was, and one that is broken or leads elsewhere is refused with a sentence', async () => {
  const { room, edit, read } = await newRoom();
  for (const secret of [edit, read])
    for (const address of ['wss://relay.example.org', 'wss://example.org/papers', 'ws://localhost:3210'])
      assert.deepEqual(readLink(linkPath({ room, secret, address })), { room, secret, address });
  assert.equal(readLink('/project/x'), null);
  const good = linkPath({ room, secret: edit, address: 'wss://a.example' });
  for (const bad of [
    '/shared',
    '/shared/',
    good.slice(0, -3) + '!!!',
    good.replace(room, room.slice(1)),
    good.split('/').slice(0, 4).join('/'),
    good.replace('w.', 'x.'),
  ])
    assert.throws(() => readLink(bad), /not complete/, bad);
  for (const address of [
    'ws://relay.example.org',
    'https://relay.example.org',
    'javascript:alert(1)',
    'wss://ada:secret@example.org',
    'nothing',
    'wss://a.example/?x=1',
  ])
    assert.throws(() => readLink(linkPath({ room, secret: edit, address })), /It looks like wss:/, address);
  assert.equal(relayAddress('wss://a.example/x/'), 'wss://a.example/x');
  assert.equal(roomAddress('wss://a.example/', 'R'), 'wss://a.example/relay/v1/R');
  assert.equal(typedAddress(' https://papers.example.org/ '), 'wss://papers.example.org');
  assert.equal(typedAddress('papers.example.org'), 'wss://papers.example.org');
  assert.equal(typedAddress('http://localhost:3210'), 'ws://localhost:3210');
  assert.throws(() => typedAddress('http://papers.example.org'), /wss:/);
  assert.throws(() => typedAddress(''), /Give the address/);
});
