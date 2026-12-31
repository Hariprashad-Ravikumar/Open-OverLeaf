import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import express, { type Request, type Response } from 'express';
import type { Auth } from './auth.js';
import type { Config } from './config.js';
import type { DB, UserRow } from './db.js';
import { HttpError, type Workspace } from './service.js';
import { newId } from './security.js';

/**
 * Serves every project as a git repository over HTTP, so people can clone, pull and push it
 * with ordinary git and edit in their own tools. Sign-in is a personal access token as the password.
 */
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export function createToken(db: DB, userId: string, name: string) {
  const token = `ool_${crypto.randomBytes(24).toString('base64url')}`;
  const id = newId(9);
  db.prepare('INSERT INTO tokens (id, user_id, name, hash, created_at) VALUES (?, ?, ?, ?, ?)').run(id, userId, name, sha(token), Date.now());
  return { id, name, token };
}

export function listTokens(db: DB, userId: string) {
  return db.prepare('SELECT id, name, created_at AS createdAt, last_used AS lastUsed FROM tokens WHERE user_id = ? ORDER BY created_at DESC').all(userId);
}

function userFromBasic(db: DB, header: string | undefined): UserRow | undefined {
  const m = /^Basic\s+(\S+)$/i.exec(header ?? '');
  if (!m) return undefined;
  const raw = Buffer.from(m[1], 'base64').toString('utf8');
  return userFromToken(db, raw.slice(raw.indexOf(':') + 1))?.user;
}

/** Whose token this is, and what they called it. */
export function userFromToken(db: DB, token: string | undefined): { user: UserRow; token: string } | undefined {
  if (!token?.startsWith('ool_')) return undefined;
  const row = db.prepare('SELECT id, user_id, name FROM tokens WHERE hash = ?').get(sha(token)) as { id: string; user_id: string; name: string } | undefined;
  if (!row) return undefined;
  db.prepare('UPDATE tokens SET last_used = ? WHERE id = ?').run(Date.now(), row.id);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id) as unknown as UserRow | undefined;
  return user && { user, token: row.name };
}

/** Git asks this about each push, and has all of its commits by then. The answer is in `ool-push` as well. */
const HOOK = `#!/bin/sh
if [ "$1" != "refs/heads/$OOL_BRANCH" ]; then
  echo "Open-OverLeaf keeps one branch per project. Push to $OOL_BRANCH." >&2
  exit 1
fi
now=$(git rev-parse -q --verify "$1")
if [ "\${now:-0000000000000000000000000000000000000000}" != "$2" ]; then
  echo "The project has a newer version by now. Pull it, then push again." >&2
  exit 1
fi
case "$3" in
  *[!0]*) echo "$3" > ool-push; exit "\${OOL_LOOK:-0}" ;;
  *) echo "The $OOL_BRANCH branch can't be deleted." >&2; exit 1 ;;
esac
`;

const SERVICES = ['git-upload-pack', 'git-receive-pack'] as const;
type Service = (typeof SERVICES)[number];

export function gitRouter(config: Config, db: DB, core: Workspace, auth: Auth) {
  const hooks = path.join(config.dataDir, 'git-hooks');
  fs.mkdirSync(hooks, { recursive: true });
  fs.writeFileSync(path.join(hooks, 'update'), HOOK, { mode: 0o755 });
  const router = express.Router();

  const plain = (res: Response, status: number, text: string) => res.status(status).type('text/plain').send(`${text}\n`);

  /** Checks the caller and answers the project id, or sends the refusal itself. */
  const enter = (req: Request, res: Response, service: Service): { id: string; user: UserRow } | null => {
    // The desktop app has no sign-in either, but other programs on the computer still need a token.
    const user = config.singleUser && config.key === null ? auth.singleUser() : userFromBasic(db, req.headers.authorization);
    if (!user) {
      res.setHeader('WWW-Authenticate', 'Basic realm="Open-OverLeaf: use an access token as the password"');
      plain(res, 401, 'Use your username and an access token from your Open-OverLeaf account page.');
      return null;
    }
    const id = String(req.params.id).replace(/\.git$/, '');
    const role = core.role(id, user.id);
    if (!role) {
      plain(res, 404, 'Project not found.');
      return null;
    }
    if (service === 'git-receive-pack' && role !== 'owner' && role !== 'editor') {
      plain(res, 403, 'You can clone this project but not push to it.');
      return null;
    }
    return { id, user };
  };

  const run = async (id: string, service: Service, req: Request, extra: string[], input: NodeJS.ReadableStream | null, out: Writable, look = false) => {
    const dir = core.dir(id);
    const branch = await core.branchName(id);
    const version = /^version=\d$/.exec(String(req.headers['git-protocol'] ?? ''))?.[0];
    const args = [
      ...['-c', 'transfer.hideRefs=refs/open-overleaf', '-c', 'transfer.hideRefs=refs/remotes', '-c', 'uploadpack.allowFilter=true'],
      ...['-c', `core.hooksPath=${hooks}`, '-c', 'receive.denyCurrentBranch=updateInstead', '-c', 'receive.fsckObjects=true'],
      ...['-c', `receive.maxInputSize=${config.maxUpload * 10}`, '-c', 'gc.auto=0', '-c', 'core.symlinks=false'],
      service.slice(4),
      '--stateless-rpc',
      ...extra,
      dir,
    ];
    const env = {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      LC_ALL: 'C',
      OOL_BRANCH: branch,
      OOL_LOOK: look ? '1' : '0',
      ...(version ? { GIT_PROTOCOL: version } : {}),
    };
    const child = spawn('git', args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    child.stderr.resume();
    const end = () => child.kill('SIGTERM');
    // A push that is all here comes to its end by itself.
    if (service === 'git-upload-pack') core.life(id).addEventListener('abort', end, { once: true });
    const done = new Promise<void>((resolve, reject) => child.on('error', reject).on('close', () => resolve()));
    child.stdin.on('error', () => {});
    if (input) input.pipe(child.stdin);
    else child.stdin.end();
    try {
      await pipeline(child.stdout, out);
      await done;
    } finally {
      core.life(id).removeEventListener('abort', end);
    }
  };

  const wrap = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response) => {
    fn(req, res).catch((e) => {
      if (!(e instanceof HttpError)) console.error('[git]', (e as Error).message);
      if (!res.headersSent) plain(res, e instanceof HttpError ? e.status : 500, e instanceof HttpError ? e.message : 'Something went wrong on the server.');
      else res.destroy();
    });
  };

  router.get(
    '/:id/info/refs',
    wrap(async (req, res) => {
      const service = String(req.query.service) as Service;
      if (!SERVICES.includes(service)) return void plain(res, 403, 'This server speaks git over smart HTTP only.');
      const who = enter(req, res, service);
      if (!who) return;
      // Live edits become a commit first, so what people clone is what the editor shows.
      await core.commitForGit(who.id, who.user);
      res.setHeader('Content-Type', `application/x-${service}-advertisement`);
      res.setHeader('Cache-Control', 'no-cache');
      const line = `# service=${service}\n`;
      res.write(`${(line.length + 4).toString(16).padStart(4, '0')}${line}0000`);
      await run(who.id, service, req, ['--advertise-refs'], null, res);
    }),
  );

  router.post(
    '/:id/:service',
    wrap(async (req, res) => {
      const service = String(req.params.service) as Service;
      if (!SERVICES.includes(service)) return void plain(res, 404, 'Not found.');
      const who = enter(req, res, service);
      if (!who) return;
      const body = req.headers['content-encoding'] === 'gzip' ? req.pipe(createGunzip()) : req;
      res.setHeader('Content-Type', `application/x-${service}-result`);
      res.setHeader('Cache-Control', 'no-cache');
      if (service === 'git-upload-pack') return run(who.id, service, req, [], body, res);
      // Take the whole push first, so a slow connection doesn't hold up people who are typing.
      const file = path.join(config.dataDir, `push-${newId(9)}.tmp`);
      try {
        let size = 0;
        body.on('data', (d: Buffer) => {
          size += d.length;
          if (size > config.maxUpload * 10) req.destroy();
        });
        await pipeline(body, fs.createWriteStream(file, { mode: 0o600 }));
        const said = path.join(core.dir(who.id), '.git', 'ool-push');
        await core.receivePush(who.id, who.user, async (look) => {
          fs.rmSync(said, { force: true });
          // Git comes to its end also when nobody listens any more. The folder belongs to it until then.
          const out = new Writable({ write: (chunk, _enc, next) => (look || res.destroyed || res.write(chunk), next()) });
          await run(who.id, service, req, [], fs.createReadStream(file), out, look);
          return fs.existsSync(said) ? fs.readFileSync(said, 'utf8').trim() : null;
        });
        res.end();
      } finally {
        fs.rmSync(file, { force: true });
      }
    }),
  );
  return router;
}
