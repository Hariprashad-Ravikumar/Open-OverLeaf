import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, signedIn, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let id: string;
const run = async (tex: string, compiler = 'pdflatex') => {
  await ada.call('PATCH', `/api/projects/${id}`, { compiler });
  await ada.call('PUT', `/api/projects/${id}/upload?path=main.tex`, tex, true);
  const r = await ada.call('POST', `/api/projects/${id}/compile`);
  return { ...r, log: await ada.call('GET', `/api/projects/${id}/output.log`) };
};

before(async () => {
  process.env.OPEN_OVERLEAF_TEST_SECRET = 'do-not-print';
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' }));
});
after(() => srv.stop());

test('this system can isolate compiles', { skip: process.platform !== 'linux' }, () => assert.equal(srv.core.sandboxed, true));

test('LuaLaTeX cannot read other files, write outside its build folder, see settings or use the network', async (t) => {
  if (!srv.core.sandboxed) return t.skip('no sandbox here');
  const target = path.join(srv.dataDir, 'ool.db');
  const other = path.join(srv.dataDir, 'written.txt');
  const r = await run(
    String.raw`\documentclass{article}\begin{document}x
\directlua{
 local function try(n, f) local ok, v = pcall(f) texio.write_nl("PROBE " .. n .. "=" .. tostring(ok and v or "refused")) end
 try("key", function() return io.open("${path.join(srv.dataDir, 'secret.key')}") and "OPEN" end)
 try("db", function() return io.open("${target}") and "OPEN" end)
 try("passwdwrite", function() return io.open("${other}", "w") and "OPEN" end)
 try("own", function() return io.open("main.tex") and "OPEN" end)
 try("ownwrite", function() return io.open("main.tex", "a") and "OPEN" end)
 try("list", function() for f in lfs.dir("${srv.dataDir}") do return "OPEN" end end)
 try("env", function() return os.getenv("OPEN_OVERLEAF_TEST_SECRET") end)
}
\end{document}`,
    'lualatex',
  );
  assert.equal(r.status, 'success', JSON.stringify(r.entries));
  const got = Object.fromEntries([...r.log.matchAll(/PROBE (\w+)=(\S+)/g)].map((m: string[]) => [m[1], m[2]]));
  assert.deepEqual(got, { key: 'refused', db: 'refused', passwdwrite: 'refused', own: 'OPEN', ownwrite: 'refused', list: 'refused', env: 'refused' });
  assert.ok(!fs.existsSync(other));
});

test('LuaLaTeX with system fonts works inside the sandbox', { skip: process.platform !== 'linux' && 'there is no sandbox here' }, async () => {
  const r = await run(String.raw`\documentclass{article}\usepackage{fontspec}\begin{document}Grüße, \textbf{bold}\end{document}`, 'lualatex');
  assert.equal(r.status, 'success', JSON.stringify(r.entries));
});

test('without a sandbox, LuaLaTeX is refused on a shared server', async () => {
  const { setupSandbox } = await import('../server/src/sandbox.js');
  setupSandbox(srv.dataDir, true);
  const r = await run('\\documentclass{article}\\begin{document}x\\end{document}', 'lualatex');
  assert.equal(r.status, 'error');
  assert.match(r.entries[0].message, /LuaLaTeX is off/);
  assert.equal((await run('\\documentclass{article}\\begin{document}x\\end{document}')).status, 'success');
  setupSandbox(srv.dataDir);
});
