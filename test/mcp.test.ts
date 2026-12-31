/** The door for AI assistants: the Model Context Protocol, signed in with an access token. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { client, startServer, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let bob: Client;
let id: string;
let token: string;
let bobToken: string;

const send = (body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${srv.base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}`, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const ask = async (method: string, params: unknown = {}, headers = {}) =>
  (await (await send({ jsonrpc: '2.0', id: 1, method, params }, headers)).json()) as any;
const tool = async (name: string, args: unknown = {}, headers = {}) => {
  const { result, error } = await ask('tools/call', { name, arguments: args }, headers);
  assert.ok(!error, JSON.stringify(error));
  return { text: result.content[0].text as string, failed: !!result.isError };
};
const asBob = () => ({ authorization: `Bearer ${bobToken}` });

before(async () => {
  srv = await startServer({ allowSignup: true });
  ada = client(srv.base);
  await ada.call('POST', '/api/setup', { username: 'ada', name: 'Ada', password: 'password1' });
  bob = client(srv.base);
  await bob.call('POST', '/api/signup', { username: 'bob', name: 'Bob', password: 'password1' });
  id = (await ada.call('POST', '/api/projects', { name: 'Pendulum', template: 'blank' })).id;
  await ada.call(
    'PUT',
    `/api/projects/${id}/upload?path=main.tex`,
    '\\documentclass{article}\n\\begin{document}\nThe mass is small. The string is long.\n\\end{document}\n',
    true,
  );
  await bob.call('POST', '/api/projects', { name: 'Bob only', template: 'blank' });
  token = (await ada.call('POST', '/api/me/tokens', { name: 'Desk assistant' })).token;
  bobToken = (await bob.call('POST', '/api/me/tokens', { name: 'x' })).token;
});
after(() => srv.stop());

test('an assistant introduces itself and hears what it can do', async () => {
  const { result } = await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.equal(result.protocolVersion, '2025-06-18');
  assert.equal(result.serverInfo.name, 'open-overleaf');
  assert.equal((await ask('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion, '2025-06-18');
  assert.equal((await send({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  assert.deepEqual((await ask('ping')).result, {});
  const { tools } = (await ask('tools/list')).result;
  assert.deepEqual(tools.map((t: any) => t.name).sort(), [
    'add_comment',
    'check_submission',
    'compile',
    'list_files',
    'list_projects',
    'read_file',
    'search',
    'suggest_edit',
  ]);
  for (const t of tools) assert.equal(t.inputSchema.type, 'object');
});

test('without a token there is nothing to see, and a web page cannot get in', async () => {
  for (const authorization of ['', 'Bearer ool_wrong', 'Basic x']) {
    const r = await send({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { authorization });
    assert.equal(r.status, 401);
    assert.match(r.headers.get('www-authenticate')!, /^Bearer/);
  }
  assert.equal((await send({ jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await send('{}', { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await fetch(`${srv.base}/mcp`, { headers: { authorization: `Bearer ${token}` } })).status, 405);
  // The session cookie of the web app is no way in either.
  assert.equal((await send({ jsonrpc: '2.0', id: 1, method: 'ping' }, { authorization: '', cookie: ada.cookie })).status, 401);
});

test('bad messages get a proper error', async () => {
  assert.equal((await (await send('{nope')).json()).error.code, -32700);
  assert.equal((await ask('no/such')).error.code, -32601);
  assert.equal((await ask('tools/call', { name: 'rm' })).error.code, -32602);
  assert.equal((await (await send({ id: 1 })).json()).error.code, -32600);
});

test('it reads only the projects of the person whose token it has', async () => {
  const { text } = await tool('list_projects');
  assert.match(text, /Pendulum/);
  assert.doesNotMatch(text, /Bob only/);
  assert.match((await tool('list_files', { project: id })).text, /main\.tex/);
  assert.match((await tool('read_file', { project: id, path: 'main.tex' })).text, /The mass is small/);
  assert.equal((await tool('read_file', { project: id, path: 'main.tex', first_line: 3, last_line: 3 })).text, 'The mass is small. The string is long.');
  assert.match((await tool('search', { project: id, query: 'STRING' })).text, /main\.tex:3/);
  const other = await tool('read_file', { project: id, path: 'main.tex' }, asBob());
  assert.ok(other.failed);
  assert.doesNotMatch(other.text, /mass/);
  assert.ok((await tool('read_file', { project: id, path: '../../secret' })).failed);
});

test('an edit is a suggestion that waits for a person', async () => {
  const r = await tool('suggest_edit', { project: id, path: 'main.tex', old_text: 'mass is small', new_text: 'mass is large' });
  assert.ok(!r.failed, r.text);
  const changes = await ada.call('GET', `/api/projects/${id}/changes`);
  assert.deepEqual(changes, [{ path: 'main.tex', count: 1 }]);
  // Someone who opens the file sees both words, and whose assistant it was.
  assert.match((await tool('suggest_edit', { project: id, path: 'main.tex', old_text: 'not there', new_text: 'x' })).text, /not in main\.tex/);
  const twice = await tool('suggest_edit', { project: id, path: 'main.tex', old_text: 'The', new_text: 'A' });
  assert.ok(twice.failed);
  assert.match(twice.text, /more than once|2 times/);
});

test('people who may only look cannot suggest, but can comment', async () => {
  await ada.call('POST', `/api/projects/${id}/members`, { username: 'bob', role: 'viewer' });
  const no = await tool('suggest_edit', { project: id, path: 'main.tex', old_text: 'long', new_text: 'short' }, asBob());
  assert.ok(no.failed);
  assert.match(no.text, /can only view/);
  assert.ok(!(await tool('add_comment', { project: id, path: 'main.tex', quote: 'string is long', comment: 'How long?' }, asBob())).failed);
  const [c] = await ada.call('GET', `/api/projects/${id}/comments`);
  assert.equal(c.body, 'How long?');
  assert.equal(c.quote, 'string is long');
  assert.equal(c.userName, 'Bob');
  assert.ok(JSON.parse(c.anchor).from);
});

test('it compiles and hears what went wrong, with file and line', async () => {
  assert.match((await tool('compile', { project: id })).text, /1 page/);
  await tool('read_file', { project: id, path: 'main.tex' });
  await ada.call('POST', `/api/projects/${id}/files`, { path: 'bad.tex', content: '\\documentclass{article}\\begin{document}\n\\nope\n\\end{document}' });
  await ada.call('PATCH', `/api/projects/${id}`, { mainFile: 'bad.tex' });
  assert.match((await tool('compile', { project: id })).text, /bad\.tex:2.*Undefined control sequence/);
});
