// Checks a running Open-OverLeaf end to end over HTTP: create an account, make a project, compile it.
// Usage: node scripts/smoke.mjs http://localhost:3210
const base = process.argv[2] ?? 'http://127.0.0.1:3210';
let cookie = '';

async function call(method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: { 'x-open-overleaf': '1', 'content-type': 'application/json', cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const data = await res.json();
  if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${JSON.stringify(data)}`);
  return data;
}

for (let i = 0; i < 60; i++) {
  try {
    await fetch(base + '/api/status');
    break;
  } catch {
    await new Promise((r) => setTimeout(r, 1000));
  }
}
const status = await call('GET', '/api/status');
console.log('TeX:', status.tex.version, status.tex.engines);
if (!status.tex.latexmk) throw new Error('latexmk missing');
console.log('Compiles isolated:', status.sandboxed);
if (!status.sandboxed && process.env.EXPECT_SANDBOX) throw new Error('The sandbox does not work here');
if (status.needsSetup) await call('POST', '/api/setup', { username: 'smoke', password: 'smoke-test-password' });
for (const { id: template } of await call('GET', '/api/templates')) {
  const { id } = await call('POST', '/api/projects', { name: `Smoke ${template}`, template });
  const r = await call('POST', `/api/projects/${id}/compile`, {});
  console.log(template, r.status, `${r.pages} pages`, `${r.durationMs} ms`);
  if (r.status !== 'success') throw new Error(`${template} did not compile: ${JSON.stringify(r.entries.slice(0, 3))}`);
}
// LuaLaTeX needs the sandbox and its own font list.
const { id } = await call('POST', '/api/projects', { name: 'Smoke lua', template: 'blank' });
await call('PATCH', `/api/projects/${id}`, { compiler: 'lualatex' });
const lua = await call('POST', `/api/projects/${id}/compile`, {});
console.log('lualatex', lua.status, `${lua.durationMs} ms`);
if (lua.status !== 'success') throw new Error(`LuaLaTeX failed: ${JSON.stringify(lua.entries.slice(0, 3))}`);
console.log('Smoke test passed');
