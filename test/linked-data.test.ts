/** A data folder that is reached through a link, as people have it who keep their work on another disk. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { client, startServer, tempDirSync } from './helpers.js';

const skip = spawnSync('synctex', ['help']).error ? 'synctex is missing' : process.platform === 'win32' && 'links to folders need rights there';

test('the page leads to the source and the source to the page', { skip }, async () => {
  const home = tempDirSync();
  fs.mkdirSync(path.join(home, 'real'));
  fs.symlinkSync(path.join(home, 'real'), path.join(home, 'link'));
  const srv = await startServer({ singleUser: true, dataDir: path.join(home, 'link') });
  const me = client(srv.base);
  const p = `/api/projects/${(await me.call('POST', '/api/projects', { name: 'Paper', template: 'article' })).id}`;
  assert.equal((await me.call('POST', `${p}/compile`, {})).status, 'success');
  const [box] = await me.call('GET', `${p}/synctex/forward?file=main.tex&line=20`);
  assert.ok(box, 'the line has a place');
  const at = await me.call('GET', `${p}/synctex/backward?page=${box.page}&x=${box.h + 20}&y=${box.v - 2}`);
  assert.equal(at?.file, 'main.tex');
  assert.ok(Math.abs(at.line - 20) <= 1, String(at.line));
  await srv.stop();
});
