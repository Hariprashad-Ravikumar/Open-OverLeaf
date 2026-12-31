import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { tempDirSync } from './helpers.js';

/** A certificate for this machine, and the settings with which a server started by a test trusts it. */
export function certificate() {
  const dir = tempDirSync('ool-cert-');
  const [key, cert] = [path.join(dir, 'k.pem'), path.join(dir, 'c.pem')];
  execFileSync(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=127.0.0.1'],
      ...['-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost', '-keyout', key, '-out', cert],
    ],
    { stdio: 'ignore' },
  );
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert), trust: { NODE_EXTRA_CA_CERTS: cert, GIT_SSL_CAINFO: cert } };
}

interface Asked {
  method: string;
  url: string;
  authorization?: string;
  privateToken?: string;
}

/**
 * Stands in for a git host: the few addresses of its interface that Open-OverLeaf uses, and real git behind them.
 * Written from the documentation of GitLab and Forgejo, so it shows that both sides fit, not that a real server agrees.
 */
export async function standIn(kind: 'gitlab' | 'forgejo', at: Pick<ReturnType<typeof certificate>, 'key' | 'cert'>, login = 'ada-l', token = 'good-token') {
  const root = tempDirSync('ool-host-');
  const asked: Asked[] = [];
  const repos = new Map<string, { private: boolean; at: string }>();
  const s = {
    asked,
    root,
    repos,
    origin: '',
    token,
    /** Answers with this instead, for the tests that want something odd. */
    odd: null as null | ((req: IncomingMessage, res: ServerResponse) => boolean),
    /** The most this server gives on one page, whatever it is asked for. */
    most: 50,
    /** What a Forgejo does when it is asked for the last changed ones first. Older ones, and Gitea, don't know that. */
    order: 'knows' as 'knows' | 'refuses' | 'ignores',
    /** False for a token that may only read. */
    writes: true,
    add(name: string, isPrivate = true, at = new Date().toISOString()) {
      repos.set(name, { private: isPrivate, at });
      fs.mkdirSync(path.join(root, path.dirname(name)), { recursive: true });
      execFileSync('git', ['init', '-q', '--bare', '-b', 'main', path.join(root, `${name}.git`)]);
      return path.join(root, `${name}.git`);
    },
    close: () => (server.closeAllConnections(), server.close()),
  };
  const json = (res: ServerResponse, status: number, body: unknown, headers = {}) =>
    void res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body));
  const shown = (name: string) => {
    const r = repos.get(name)!;
    return kind === 'gitlab'
      ? {
          path_with_namespace: name,
          // What a server behind a proxy says about itself.
          http_url_to_repo: `http://internal.example/${name}.git`,
          web_url: `http://internal.example/${name}`,
          default_branch: 'main',
          visibility: r.private ? 'private' : 'public',
        }
      : { full_name: name, clone_url: `http://internal.example/${name}.git`, html_url: '', default_branch: 'main', private: r.private, updated_at: r.at };
  };

  const api = async (req: IncomingMessage, res: ServerResponse, where: URL) => {
    const signed = kind === 'gitlab' ? req.headers['private-token'] === s.token : req.headers.authorization === `token ${s.token}`;
    if (!signed) return json(res, 401, { message: kind === 'gitlab' ? '401 Unauthorized' : 'invalid username, password or token' });
    const what = `${req.method} ${where.pathname.slice('/api/v1'.length)}`;
    if (what === 'GET /user') return json(res, 200, kind === 'gitlab' ? { username: login, name: 'Ada' } : { login, full_name: 'Ada' });
    if (what === (kind === 'gitlab' ? 'GET /projects' : 'GET /user/repos')) {
      const size = Math.min(s.most, Number(where.searchParams.get(kind === 'gitlab' ? 'per_page' : 'limit')));
      const page = Number(where.searchParams.get('page'));
      const by = where.searchParams.get('order_by');
      if (kind === 'forgejo' && by && s.order === 'refuses') return json(res, 422, { message: 'invalid order_by' });
      const all = [...repos.keys()].sort();
      if (by === (kind === 'gitlab' ? 'last_activity_at' : 'recentupdate') && s.order === 'knows')
        all.sort((a, b) => repos.get(b)!.at.localeCompare(repos.get(a)!.at));
      const next = page * size < all.length ? { link: `<${s.origin}/next?page=${page + 1}>; rel="next"` } : { link: `<${s.origin}/first>; rel="first"` };
      return json(res, 200, all.slice((page - 1) * size, page * size).map(shown), next);
    }
    if (what === (kind === 'gitlab' ? 'POST /projects' : 'POST /user/repos')) {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      if (!s.writes)
        return json(res, 403, kind === 'gitlab' ? { error: 'insufficient_scope' } : { message: 'token does not have at least one of required scope(s)' });
      const name = `${login}/${body.name}`;
      if (repos.has(name))
        return kind === 'gitlab'
          ? json(res, 400, { message: { path: ['has already been taken'] } })
          : json(res, 409, { message: 'The repository with the same name already exists.' });
      s.add(name, kind === 'gitlab' ? body.visibility === 'private' : body.private);
      return json(res, 201, shown(name));
    }
    json(res, 404, { message: 'Not Found' });
  };

  const git = (req: IncomingMessage, res: ServerResponse, where: URL) => {
    const m = /^\/(.+?)(\.git)?(\/(?:info\/refs|git-upload-pack|git-receive-pack))$/.exec(where.pathname);
    const known = m && repos.get(m[1]);
    if (!m) return void res.writeHead(404).end();
    if (kind === 'gitlab' && !m[2]) return void res.writeHead(301, { location: `${s.origin}/${m[1]}.git${m[3]}${where.search}` }).end();
    const pushes = `${where.search}${m[3]}`.includes('git-receive-pack');
    const mine = req.headers.authorization === `Basic ${Buffer.from(`${login}:${s.token}`).toString('base64')}`.replace('Basic', 'basic');
    if (!mine && (req.headers.authorization || pushes || !known || known.private))
      return void res.writeHead(401, { 'www-authenticate': 'Basic realm="git"' }).end('HTTP Basic: Access denied');
    if (!known) return void res.writeHead(404).end('The project you were looking for could not be found');
    if (pushes && !s.writes) return void res.writeHead(403).end('You are not allowed to push code to this project.');
    const cgi = spawn('git', ['http-backend'], {
      env: {
        PATH: process.env.PATH,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: '1',
        REMOTE_USER: login,
        REQUEST_METHOD: req.method,
        PATH_INFO: `/${m[1]}.git${m[3]}`,
        QUERY_STRING: where.search.slice(1),
        CONTENT_TYPE: req.headers['content-type'] ?? '',
        HTTP_CONTENT_ENCODING: String(req.headers['content-encoding'] ?? ''),
        GIT_PROTOCOL: String(req.headers['git-protocol'] ?? ''),
      },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    cgi.stdin.on('error', () => {});
    req.pipe(cgi.stdin);
    const out: Buffer[] = [];
    cgi.stdout.on('data', (d: Buffer) => out.push(d));
    cgi.on('close', () => {
      const all = Buffer.concat(out);
      const end = all.indexOf('\r\n\r\n');
      const head = Object.fromEntries(
        all
          .subarray(0, end)
          .toString()
          .split('\r\n')
          .map((l) => l.split(/: (.*)/s).slice(0, 2)),
      );
      const { Status, ...headers } = head;
      res.writeHead(Number.parseInt(Status ?? '200', 10), headers).end(all.subarray(end + 4));
    });
  };

  const server = https.createServer({ key: at.key, cert: at.cert }, (req, res) => {
    asked.push({ method: req.method!, url: req.url!, authorization: req.headers.authorization, privateToken: req.headers['private-token'] as string });
    if (s.odd?.(req, res)) return;
    const where = new URL(req.url!, 'https://x');
    if (where.pathname.startsWith('/api/')) {
      // The interface of the other kind isn't here.
      if (!where.pathname.startsWith(kind === 'gitlab' ? '/api/v4/' : '/api/v1/')) return json(res, 404, { error: '404 Not Found' });
      void api(req, res, where);
    } else git(req, res, where);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  s.origin = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return s;
}
export type StandIn = Awaited<ReturnType<typeof standIn>>;

/** A co-author who works in their own editor, with a copy of the repository on their own disk. */
export function coAuthor(bare: string) {
  const dir = path.join(tempDirSync('ool-cy-'), 'work');
  const run = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Cy', '-c', 'user.email=cy@example.com', ...args], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  execFileSync('git', ['clone', '-q', bare, dir], { stdio: 'ignore' });
  return {
    read: (file: string) => (run('pull', '-q', '--no-rebase', 'origin', 'main'), fs.readFileSync(path.join(dir, file), 'utf8')),
    push(file: string, text: string) {
      fs.writeFileSync(path.join(dir, file), text);
      run('add', '-A');
      run('commit', '-qm', `Cy changes ${file}`);
      run('push', '-q', 'origin', 'HEAD:main');
    },
    log: () => run('log', '--format=%an', 'origin/main'),
  };
}
