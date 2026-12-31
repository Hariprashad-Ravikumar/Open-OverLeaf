import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mime from 'mime-types';
import type { DB, UserRow } from './db.js';
import { setSetting } from './db.js';
import type { Config } from './config.js';
import { Auth, holdsKey, publicUser, requireAdmin, requireUser } from './auth.js';
import { fileName as safeName, HttpError, listTemplates, Workspace } from './service.js';
import { cleanRelPath, isTextPath, PathError } from './paths.js';
import { textOf } from '../../shared/encoding.js';
import { tooLarge, type UploadLimits } from '../../shared/uploads.js';
import { bareName, guestName, keepMentions, mentionedIn } from '../../shared/people.js';
import { diskTrouble } from './fsutil.js';
import { detectTex } from './compile.js';
import { EXPORTS, hasPandoc } from './convert.js';
import { hasLatexdiff } from './marked.js';
import { fromThisComputer, newId, trusted, verifyPassword, hashPassword } from './security.js';
import { guestGate, onlyMainFile, People, requireAccount } from './people.js';
import * as GH from './github.js';
import { GITHUB } from '../../shared/githosts.js';
import { refuseForeign } from './hosts.js';
import { isFolder } from './remotes.js';
import { createToken, gitRouter, listTokens } from './githttp.js';
import { mcpRouter } from './mcp.js';
import { entryIn, Library } from './library.js';
import { Cited } from './cited.js';
import { References } from './refs.js';
import { LinkedFiles } from './linked.js';
import { Notes } from './notes.js';
import { rangeOf } from '../../shared/notelist.js';
import { Replies } from './reply.js';
import { AnonymousCopies } from './submit.js';
import { openWork } from '../../shared/report.js';
import { documentLanguage } from '../../shared/spelling.js';
import { Assistant, type AiTask } from './ai.js';

import { colorFor, colorIn } from './colors.js';

const here = path.dirname(fileURLToPath(import.meta.url));

// Express refuses paths with a dot folder in them by default, and the data folder is ~/.open-overleaf.
// Paths are checked before they get here.
const sendOptions = { dotfiles: 'allow' as const };
export const VERSION = '0.3.0';

/** Only our own scripts run, so text in a document can never become one. */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  "connect-src 'self' ws: wss: data: blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');
/** In the desktop app the page talks to nobody but the app, and its websockets go another way. */
export const policyOf = (config: Pick<Config, 'key'>) => (config.key === null ? CSP : CSP.replace(' ws: wss:', ''));

type Handler = (req: Request, res: Response) => Promise<unknown> | unknown;

/** Wraps a handler so thrown errors become JSON responses. */
function h(fn: Handler) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res))
      .then((out) => {
        if (out !== undefined && !res.headersSent) res.json(out);
      })
      .catch(next);
  };
}

function str(v: unknown, field: string): string {
  if (typeof v !== 'string') throw new HttpError(400, `Missing ${field}`);
  return v;
}

export function createApp(config: Config, db: DB, core: Workspace, auth: Auth) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trusted(config.trustProxy));

  if (config.singleUser)
    app.use((req, res, next) => {
      // Without a sign-in, a web page could point its own domain at this machine and act as you.
      const host = req.hostname ?? '';
      const own = host === 'localhost' || host.endsWith('.localhost') || /^[\d.]+$|^\[?[\da-f:]+\]?$/i.test(host) || config.hosts.includes(host.toLowerCase());
      if (own) return next();
      res.status(403).type('text/plain').send(`Single-user mode answers only on localhost or an IP address. To use ${host}, add it to OPEN_OVERLEAF_HOSTS.\n`);
    });

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });
  // Git has its own sign-in (access tokens), so it comes before cookies and the header check.
  app.use('/git', gitRouter(config, db, core, auth));
  app.use('/mcp', mcpRouter(config, db, core, auth, VERSION));
  app.use((req, res, next) => {
    if (holdsKey(config, req.headers.cookie)) return next();
    res.status(403).type('text/plain').send('This address belongs to the Open-OverLeaf app on this computer. Open the app to see your projects.\n');
  });
  app.use(auth.middleware);
  const refs = new References(config, db, core);
  const cited = new Cited(core, refs.papers);
  const library = new Library(db);
  const linked = new LinkedFiles(config, db, core);
  const replies = new Replies(config, db, core);
  const anonymous = new AnonymousCopies(config, core);
  const notes = new Notes(db, core);
  const assistant = new Assistant(config, db, core.secrets);
  const people = new People(config, db, core, auth);

  // Every state-changing API call must carry this header. Browsers will not add it to
  // cross-site form posts, so it blocks CSRF without tokens.
  app.use('/api', (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.get('x-open-overleaf') !== '1') {
      res.status(403).json({ error: 'Missing X-Open-Overleaf header' });
      return;
    }
    next();
  });
  app.use(
    '/api',
    guestGate((projectId, userId) => core.role(projectId, userId)),
  );

  const json = express.json({ limit: '5mb' });
  const raw = express.raw({ type: () => true, limit: config.maxUpload });

  const limits: UploadLimits = { file: config.maxUpload, project: config.maxImport };

  let texInfo: Awaited<ReturnType<typeof detectTex>> | null = null;
  const tex = async () => (texInfo ??= await detectTex());

  /** Without a sign-in, a git folder of this computer is for whoever sits at it, unless the settings say otherwise. */
  const gitFolder = (req: Request, url: unknown) => {
    if (config.singleUser && !config.localGitForAll && isFolder(String(url ?? '').trim()) && !fromThisComputer(req))
      throw new HttpError(403, 'Only someone at the computer where Open-OverLeaf runs can use a git folder of it. Open it there, on localhost.');
  };

  // ------------------------------------------------------------ accounts
  app.get(
    '/api/status',
    h(async (req) => ({
      version: VERSION,
      needsSetup: !config.singleUser && auth.userCount() === 0,
      singleUser: config.singleUser,
      allowSignup: auth.signupAllowed(),
      guests: auth.guestsAllowed(),
      signedIn: !!req.user,
      tex: { ...(await tex()), latexdiff: hasLatexdiff(), pandoc: hasPandoc(), ...(!req.user && { missing: undefined }) },
      sandboxed: core.sandboxed,
      limits,
      ...(config.key !== null && { desktop: true, address: `http://${req.get('host')}`, newer: config.newer?.() ?? undefined }),
    })),
  );

  app.post(
    '/api/setup',
    json,
    h((req, res) => {
      if (auth.userCount() > 0) throw new HttpError(409, 'Open-OverLeaf is already set up');
      const user = auth.createUser({ ...req.body, admin: true });
      auth.startSession(req, res, user);
      return { user: publicUser(user) };
    }),
  );

  app.post(
    '/api/signup',
    json,
    h((req, res) => {
      if (!auth.signupAllowed() && auth.userCount() > 0) throw new HttpError(403, 'Sign-up is closed. Ask the admin for an account.');
      people.newcomers.hit(req.ip ?? '');
      const user = auth.createUser({ ...req.body, admin: auth.userCount() === 0 });
      auth.startSession(req, res, user);
      return { user: publicUser(user) };
    }),
  );

  app.post(
    '/api/login',
    json,
    h((req, res) => {
      const user = auth.checkLogin(str(req.body?.username, 'username').trim(), str(req.body?.password, 'password'), req.ip ?? '');
      auth.startSession(req, res, user);
      return { user: publicUser(user) };
    }),
  );

  app.post(
    '/api/logout',
    h((req, res) => {
      auth.endSession(req, res);
      return { ok: true };
    }),
  );

  app.get(
    '/api/me',
    requireUser,
    h((req) => ({ user: { ...publicUser(req.user!), color: colorFor(req.user!.id) } })),
  );

  app.patch(
    '/api/me',
    requireUser,
    json,
    h((req) => {
      const u = req.user!;
      if (u.guest) {
        if (!bareName(req.body?.name)) throw new HttpError(400, 'Write your name first');
        db.prepare('UPDATE users SET name = ? WHERE id = ?').run(guestName(req.body.name), u.id);
        return { user: publicUser(core.user(u.id)!) };
      }
      const name = req.body?.name !== undefined ? String(req.body.name).trim().slice(0, 100) : u.name;
      const email = req.body?.email !== undefined ? String(req.body.email).trim().slice(0, 200) : u.email;
      if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) throw new HttpError(400, 'That email address does not look right');
      db.prepare('UPDATE users SET name = ?, email = ? WHERE id = ?').run(name || u.username, email, u.id);
      return { user: publicUser(core.user(u.id)!) };
    }),
  );

  app.post(
    '/api/me/password',
    requireUser,
    json,
    h((req) => {
      const u = req.user!;
      if (!verifyPassword(String(req.body?.current ?? ''), u.password_hash)) throw new HttpError(400, 'The current password is wrong');
      const next = String(req.body?.next ?? '');
      if (next.length < 8) throw new HttpError(400, 'Passwords need at least 8 characters');
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(next), u.id);
      return { ok: true };
    }),
  );

  const connectGitHub = async (u: UserRow, token: string) => {
    refuseForeign('github', token, 'GitHub');
    let gh: GH.GitHubUser;
    try {
      gh = await GH.getUser(token);
    } catch (e) {
      throw new HttpError(400, `GitHub did not accept that token. Copy it again. (${(e as Error).message})`, 'token');
    }
    db.prepare('UPDATE users SET github_token = ?, github_login = ? WHERE id = ?').run(core.secrets.seal(token), gh.login, u.id);
    // Commits only count on a GitHub profile when the email matches the account.
    if (!u.email) db.prepare('UPDATE users SET email = ? WHERE id = ?').run(GH.noreplyEmail(gh), u.id);
    if (!u.name || u.name === u.username) if (gh.name) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(gh.name, u.id);
    return { user: publicUser(core.user(u.id)!), suggestedEmail: GH.noreplyEmail(gh) };
  };
  const forgetGitHub = (u: UserRow) => {
    db.prepare('UPDATE users SET github_token = NULL, github_login = NULL WHERE id = ?').run(u.id);
    return { user: publicUser(core.user(u.id)!) };
  };

  app.put(
    '/api/me/github',
    requireUser,
    json,
    h((req) => connectGitHub(req.user!, str(req.body?.token, 'token').trim())),
  );

  app.delete(
    '/api/me/github',
    requireUser,
    h((req) => forgetGitHub(req.user!)),
  );

  // Every git host someone has connected, GitHub too. A token goes in here and never comes out.
  app.get(
    '/api/me/hosts',
    requireUser,
    requireAccount,
    h((req) => core.hosts.list(req.user!)),
  );
  app.put(
    '/api/me/hosts',
    requireUser,
    requireAccount,
    json,
    h(async (req) => {
      const kind = req.body?.kind;
      const token = str(req.body?.token, 'token').trim();
      if (kind === 'github') await connectGitHub(req.user!, token);
      else if (kind === 'gitlab' || kind === 'forgejo') await core.hosts.connect(req.user!, kind, str(req.body?.origin, 'address'), token);
      else throw new HttpError(400, 'Pick GitHub, GitLab or Forgejo');
      return core.hosts.list(core.user(req.user!.id)!);
    }),
  );
  app.delete(
    '/api/me/hosts',
    requireUser,
    requireAccount,
    h((req) => {
      const origin = String(req.query.origin ?? '');
      if (origin === GITHUB) forgetGitHub(req.user!);
      else core.hosts.forget(req.user!, origin);
      return core.hosts.list(core.user(req.user!.id)!);
    }),
  );
  app.get(
    '/api/hosts/repos',
    requireUser,
    requireAccount,
    h((req) => core.hosts.repos(req.user!, String(req.query.origin ?? ''))),
  );

  app.delete(
    '/api/me/zotero',
    requireUser,
    h((req) => (refs.forgetZoteroKey(req.user!), { ok: true })),
  );

  const tokenOf = (u: UserRow) => {
    const t = core.githubToken(u);
    if (!t) throw new HttpError(400, 'Add a GitHub token in your account settings first');
    return t;
  };

  app.get(
    '/api/github/repos',
    requireUser,
    h(async (req) => {
      const repos = await GH.listRepos(tokenOf(req.user!));
      return repos.map((r) => ({
        fullName: r.full_name,
        private: r.private,
        defaultBranch: r.default_branch,
        url: r.html_url,
        updatedAt: r.updated_at,
        description: r.description,
      }));
    }),
  );

  app.get(
    '/api/me/tokens',
    requireUser,
    h((req) => listTokens(db, req.user!.id)),
  );
  app.post(
    '/api/me/tokens',
    requireUser,
    json,
    h((req) =>
      createToken(
        db,
        req.user!.id,
        String(req.body?.name ?? '')
          .trim()
          .slice(0, 60) || 'Access token',
      ),
    ),
  );
  app.delete(
    '/api/me/tokens/:id',
    requireUser,
    h((req) => {
      db.prepare('DELETE FROM tokens WHERE id = ? AND user_id = ?').run(String(req.params.id), req.user!.id);
      return { ok: true };
    }),
  );

  // ------------------------------------------------------------ admin
  app.get(
    '/api/admin/ai',
    requireUser,
    requireAdmin,
    h(() => assistant.publicSettings()),
  );
  app.put(
    '/api/admin/ai',
    requireUser,
    requireAdmin,
    json,
    h((req) => assistant.save(req.body ?? {})),
  );

  app.get(
    '/api/admin/users',
    requireUser,
    requireAdmin,
    h(() => (db.prepare('SELECT * FROM users ORDER BY created_at').all() as unknown as UserRow[]).map((u) => ({ ...publicUser(u), createdAt: u.created_at }))),
  );

  app.post(
    '/api/admin/users',
    requireUser,
    requireAdmin,
    json,
    h((req) => publicUser(auth.createUser({ ...req.body, admin: !!req.body?.admin }))),
  );

  app.delete(
    '/api/admin/users/:id',
    requireUser,
    requireAdmin,
    h(async (req) => {
      if (String(req.params.id) === req.user!.id) throw new HttpError(400, 'You cannot delete your own account here');
      const owned = db.prepare('SELECT id FROM projects WHERE owner_id = ?').all(String(req.params.id)) as unknown as { id: string }[];
      for (const p of owned) await core.deleteProject(p.id);
      people.disconnect(String(req.params.id));
      db.prepare('DELETE FROM users WHERE id = ?').run(String(req.params.id));
      return { ok: true };
    }),
  );

  app.patch(
    '/api/admin/settings',
    requireUser,
    requireAdmin,
    json,
    h((req) => {
      if (req.body?.allowSignup !== undefined) setSetting(db, 'allow_signup', req.body.allowSignup ? '1' : '0');
      if (req.body?.guests !== undefined) {
        setSetting(db, 'allow_guests', req.body.guests ? '1' : '0');
        if (!auth.guestsAllowed()) for (const g of db.prepare('SELECT id FROM users WHERE guest = 1').all() as { id: string }[]) people.disconnect(g.id);
      }
      return { allowSignup: auth.signupAllowed(), guests: auth.guestsAllowed() };
    }),
  );

  // ------------------------------------------------------------ projects
  app.get(
    '/api/templates',
    requireUser,
    h(() => listTemplates()),
  );
  app.get(
    '/api/projects',
    requireUser,
    h((req) => core.listProjects(req.user!)),
  );

  /** Several projects at once. Each has to be one that this person can read. */
  app.get(
    '/api/projects.zip',
    requireUser,
    h(async (req, res) => {
      const ids = [...new Set(String(req.query.ids ?? '').split(','))].filter(Boolean);
      if (!ids.length) throw new HttpError(400, 'Select a paper first');
      if (String(req.query.ids).length > 8000) throw new HttpError(400, 'That is too many papers for one download. Select fewer.');
      const projects = ids.map((id) => core.require(id, req.user!, 'read').project);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''open-overleaf-${new Date().toISOString().slice(0, 10)}.zip`);
      await pipeline(core.zipProjects(projects), res);
    }),
  );

  app.post(
    '/api/projects',
    requireUser,
    json,
    h(async (req) => {
      const p = await core.createProject(req.user!, String(req.body?.name ?? 'Untitled'), String(req.body?.template ?? 'blank'));
      return { id: p.id };
    }),
  );

  app.post(
    '/api/projects/import-zip',
    requireUser,
    h(async (req, res) => {
      const refusal = tooLarge(req.originalUrl, Number(req.get('content-length')) || 0, limits);
      if (refusal) {
        // A browser reads the answer only after it has sent everything.
        await new Promise<void>((done) => void req.on('end', done).on('close', done).resume());
        throw new HttpError(413, refusal);
      }
      const p = await core.importZip(req.user!, String(req.query.name ?? 'Imported project'), req).finally(() => {
        // It stopped halfway, so nothing else can come over this connection.
        if (!req.complete) res.setHeader('Connection', 'close');
      });
      return { id: p.id, main: p.main_file, compiler: p.compiler };
    }),
  );

  app.post(
    '/api/projects/arrived',
    requireUser,
    json,
    h((req) => core.arrived(req.user!, (Array.isArray(req.body?.prints) ? req.body.prints : []).map(String).slice(0, 500))),
  );

  app.post(
    '/api/projects/import-document',
    requireUser,
    raw,
    h(async (req) => {
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'Send the document as the request body');
      return { id: (await core.importDocument(req.user!, String(req.query.name ?? ''), req.body)).id };
    }),
  );

  app.post(
    '/api/projects/import-git',
    requireUser,
    json,
    h(async (req) => {
      const branch = req.body?.branch ? String(req.body.branch).trim() : undefined;
      gitFolder(req, req.body?.url);
      const p = await core.importGit(req.user!, String(req.body?.name ?? ''), str(req.body?.url, 'url'), branch);
      return { id: p.id };
    }),
  );

  people.routes(app, h);

  // ------------------------------------------------------------ a person's own library
  app.get(
    '/api/library',
    requireUser,
    h((req) => library.search(req.user!.id, String(req.query.q ?? ''))),
  );
  app.get(
    '/api/library.bib',
    requireUser,
    h((req, res) => {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''library.bib");
      res.end(library.file(req.user!.id));
    }),
  );
  /** Takes BibTeX, the number of a paper, or an entry of a project this person can read. */
  app.post(
    '/api/library',
    requireUser,
    json,
    h(async (req) => {
      const b = req.body ?? {};
      if (b.project) {
        core.require(String(b.project), req.user!, 'read');
        return library.add(req.user!.id, entryIn(core.docs.readText(String(b.project), cleanRelPath(b.file)), str(b.key, 'key')));
      }
      return library.add(req.user!.id, b.id ? (await refs.lookup(str(b.id, 'id'))).bibtex : str(b.bibtex, 'bibtex'));
    }),
  );
  app.delete(
    '/api/library/:id',
    requireUser,
    h((req) => library.remove(req.user!.id, String(req.params.id))),
  );
  app.get(
    '/api/papers',
    requireUser,
    h((req) => refs.papers.find(String(req.query.source ?? ''), String(req.query.q ?? ''), String(req.query.author ?? ''))),
  );

  // Everything below is scoped to one project.
  const P = express.Router({ mergeParams: true });
  app.use('/api/projects/:id', requireUser, P);
  const pid = (req: Request) => String(req.params.id);
  const read = (req: Request) => core.require(pid(req), req.user!, 'read');
  const write = (req: Request) => core.require(pid(req), req.user!, 'write');
  const own = (req: Request) => core.require(pid(req), req.user!, 'own');

  /** Editors, and reviewers whose changes become suggestions. */
  const contribute = (req: Request) => {
    const { role } = read(req);
    if (role === 'viewer') throw new HttpError(403, 'You can only view this project');
    return role;
  };

  P.get(
    '/',
    h((req) => {
      const { project, role } = read(req);
      core.facts.visit(project.id, req.user!.id);
      const last = core.lastResult(project.id);
      const guest = !!req.user!.guest;
      return {
        id: project.id,
        name: project.name,
        role,
        mainFile: project.main_file,
        compiler: project.compiler,
        trackAll: !!project.track_all,
        spelling: project.spelling,
        language: documentLanguage(core.docs.readText(project.id, project.main_file) ?? ''),
        remote: guest ? null : project.remote_url,
        ai: !guest && assistant.publicSettings().enabled,
        folderSync: guest ? { available: false, anywhere: false, folder: null } : core.folders.info(project, fromThisComputer(req)),
        guestLinks: auth.guestsAllowed(),
        asked: people.request(project.id, req.user!.id),
        wordGoal: project.word_goal ? { words: project.word_goal, kind: project.word_goal_kind === 'limit' ? 'limit' : 'goal' } : null,
        branch: project.remote_branch,
        tree: core.tree(project.id),
        members: people.members(project.id, req.user!),
        me: { ...publicUser(req.user!), color: colorIn(db, project.id, req.user!.id) },
        lastCompile: last ? { status: last.status, buildId: last.buildId, pdf: last.pdf } : null,
      };
    }),
  );

  P.patch(
    '/',
    json,
    h((req) => {
      write(req);
      if (req.user!.guest) onlyMainFile(req.body ?? {});
      core.updateSettings(pid(req), req.body ?? {});
      return { ok: true };
    }),
  );

  P.post(
    '/copy',
    json,
    h(async (req) => {
      read(req);
      const p = await core.copyProject(req.user!, pid(req), String(req.body?.name ?? ''));
      return { id: p.id };
    }),
  );

  P.post(
    '/trash',
    json,
    h((req) => {
      const { role } = read(req);
      if (role === 'owner') db.prepare('UPDATE projects SET trashed = ? WHERE id = ?').run(req.body?.trashed ? 1 : 0, pid(req));
      else if (req.body?.trashed) {
        // Collaborators "trash" by leaving the project.
        people.leave(pid(req), req.user!.id);
      }
      return { ok: true };
    }),
  );

  P.delete(
    '/',
    h(async (req) => {
      own(req);
      notes.forget(pid(req));
      await core.deleteProject(pid(req));
      return { ok: true };
    }),
  );

  // ---------------- files
  P.get(
    '/tree',
    h((req) => (read(req), core.tree(pid(req)))),
  );

  P.post(
    '/files',
    json,
    h(async (req) => {
      write(req);
      const rel = cleanRelPath(req.body?.path);
      await core.free(pid(req));
      if (req.body?.type === 'folder') core.createFolder(pid(req), req.user!, rel);
      else core.createFile(pid(req), req.user!, rel, typeof req.body?.content === 'string' ? req.body.content : '');
      return { path: rel };
    }),
  );

  P.put(
    '/upload',
    raw,
    h(async (req) => {
      write(req);
      const rel = cleanRelPath(req.query.path);
      if (req.query.keep) await core.takeSnapshot(pid(req), `Before replacing ${rel}`);
      await core.free(pid(req));
      core.upload(pid(req), req.user!, rel, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
      return { path: rel };
    }),
  );

  P.post(
    '/rename',
    json,
    h(async (req) => {
      write(req);
      await core.free(pid(req));
      core.rename(pid(req), req.user!, str(req.body?.from, 'from'), str(req.body?.to, 'to'));
      return { ok: true };
    }),
  );

  P.delete(
    '/files',
    h(async (req) => {
      write(req);
      const rel = cleanRelPath(req.query.path);
      await core.takeSnapshot(pid(req), `Before deleting ${rel}`);
      await core.free(pid(req));
      core.remove(pid(req), req.user!, String(req.query.path ?? ''));
      return { ok: true };
    }),
  );

  P.get(
    '/raw',
    h((req, res) => {
      read(req);
      const rel = cleanRelPath(req.query.path);
      const { abs } = core.readRaw(pid(req), rel);
      const type = isTextPath(rel) ? 'text/plain; charset=utf-8' : mime.lookup(rel) || 'application/octet-stream';
      res.setHeader('Content-Type', type);
      // SVG and HTML could run scripts on our origin, so they are always downloads.
      const inline = /^(image\/(png|jpe?g|gif|webp)|application\/pdf|text\/plain)/.test(String(type));
      res.setHeader(
        'Content-Disposition',
        `${inline && !req.query.download ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(path.basename(rel))}`,
      );
      // PDFs open in the browser's own viewer, which a sandbox would block; everything else is sandboxed.
      if (type !== 'application/pdf') res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
      res.sendFile(abs, sendOptions);
    }),
  );

  P.get(
    '/doc',
    h((req) => {
      const { role, project } = read(req);
      // Someone who comes back with text they typed knows the document, and its file may have another name by now.
      const known = typeof req.query.doc === 'string' ? core.docs.pathOf(pid(req), req.query.doc) : null;
      const rel = known ?? cleanRelPath(req.query.path);
      if (!isTextPath(rel)) throw new HttpError(400, 'Only text files open in the editor');
      core.readRaw(pid(req), rel);
      const doc = core.docs.open(pid(req), rel);
      return { docId: doc.docId, path: rel, suggest: role === 'reviewer' || !!project.track_all };
    }),
  );

  P.get(
    '/download.zip',
    h(async (req, res) => {
      const { project } = read(req);
      const data = await core.zipProject(project.id);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeName(project.name))}.zip`);
      await pipeline(data, res);
    }),
  );

  P.get(
    '/export',
    h(async (req, res) => {
      const { project } = read(req);
      const to = String(req.query.to);
      const data = await core.exportAs(project.id, to);
      res.setHeader('Content-Type', EXPORTS[to].type);
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeName(project.name))}.${to}`);
      res.end(data);
    }),
  );

  P.get(
    '/submission',
    h(async (req) => {
      read(req);
      const { report: checked } = await core.submission(pid(req));
      const report = { ...checked, claims: await cited.work(pid(req)), work: openWork(refs.check(pid(req)), core.openComments(pid(req))) };
      if (req.query.blind !== '1') return report;
      return { ...report, anonymous: (await anonymous.make(pid(req))).report };
    }),
  );
  P.get(
    '/submission.pdf',
    h(async (req, res) => {
      read(req);
      const { file } = await anonymous.make(pid(req));
      if (!file) throw new HttpError(400, 'The anonymous copy has no PDF, because it did not compile. Submit says what went wrong.');
      res.setHeader('Content-Type', 'application/pdf');
      // The name of a project often holds a name.
      res.setHeader('Content-Disposition', `${req.query.view === '1' ? 'inline' : 'attachment'}; filename*=UTF-8''anonymous.pdf`);
      res.end(fs.readFileSync(file));
    }),
  );
  P.get(
    '/submission.zip',
    h(async (req, res) => {
      const { project } = read(req);
      const blind = req.query.blind === '1';
      const data = await core.submissionZip(project.id, { comments: req.query.comments === '1', all: req.query.all === '1', blind });
      res.setHeader('Content-Type', 'application/zip');
      // The name of a project often holds a name.
      const name = blind ? 'anonymous-source.zip' : `${encodeURIComponent(safeName(project.name))}-source.zip`;
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${name}`);
      await pipeline(data, res);
    }),
  );

  P.put(
    '/tags',
    json,
    h((req) => (read(req), { tags: core.setTags(pid(req), req.user!, req.body?.tags) })),
  );

  P.get(
    '/thumb',
    h((req, res) => {
      read(req);
      const t = core.thumb(pid(req));
      if (!t) throw new HttpError(404, 'No picture yet');
      res.setHeader('Content-Type', t.type);
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.end(t.data);
    }),
  );
  P.put(
    '/thumb',
    express.raw({ type: () => true, limit: '300kb' }),
    h((req) => (write(req), core.setThumb(pid(req), Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)), { ok: true })),
  );

  P.post(
    '/search',
    json,
    h((req) => (read(req), core.search(pid(req), req.user!, req.body ?? {}))),
  );
  P.post(
    '/replace',
    json,
    h((req) => core.replaceAll(pid(req), req.user!, read(req).role, req.body ?? {})),
  );

  P.get(
    '/changes',
    h((req) => (read(req), core.docs.pendingChanges(pid(req)))),
  );

  // ---------------- references
  P.get(
    '/refs',
    h((req) => (read(req), refs.list(pid(req)))),
  );
  P.post(
    '/refs/lookup',
    json,
    h((req) => (contribute(req), refs.lookup(str(req.body?.id, 'id')))),
  );
  P.post(
    '/refs/add',
    json,
    h((req) => {
      const bibtex = req.body?.library ? library.bibtex(req.user!.id, String(req.body.library)) : str(req.body?.bibtex, 'bibtex');
      return refs.add(pid(req), req.user!, contribute(req), { file: req.body?.file, bibtex, suggest: req.body?.suggest });
    }),
  );
  P.get(
    '/refs/files',
    h((req) => (read(req), refs.files(pid(req)))),
  );
  P.get(
    '/refs/check',
    h((req) => (read(req), refs.check(pid(req)))),
  );
  P.post(
    '/refs/fix',
    json,
    h((req) => refs.fix(pid(req), req.user!, contribute(req), req.body ?? {})),
  );
  P.get(
    '/refs/online',
    h((req) => (read(req), refs.progress(pid(req)))),
  );
  P.post(
    '/refs/online',
    h((req) => (contribute(req), refs.lookUpAll(pid(req)))),
  );
  P.delete(
    '/refs/online',
    h((req) => (contribute(req), refs.stopLookUp(pid(req)))),
  );
  P.get(
    '/refs/zotero',
    h((req) => (write(req), { hasKey: !!refs.zoteroKey(req.user!) })),
  );
  P.post(
    '/refs/zotero',
    json,
    h((req) => (write(req), refs.zoteroPlaces(req.user!, typeof req.body?.key === 'string' ? req.body.key.trim() : ''))),
  );
  P.post(
    '/refs',
    json,
    h((req) => (write(req), refs.link(pid(req), req.user!, req.body ?? {}))),
  );
  P.post(
    '/refs/:refId/refresh',
    h(async (req) => (write(req), await refs.refresh(pid(req), String(req.params.refId)), refs.list(pid(req)))),
  );
  P.delete(
    '/refs/:refId',
    h((req) => (write(req), refs.unlink(pid(req), String(req.params.refId)), refs.list(pid(req)))),
  );

  // ---------------- numbers, and the papers that are cited
  // Submitting is the authors' business, so the screens of guests don't have this.
  P.use('/claims', requireAccount);
  P.get(
    '/claims',
    h(async (req) => {
      read(req);
      const { url, model, enabled } = assistant.publicSettings();
      const mine = enabled && URL.canParse(url);
      return { ...(await cited.check(pid(req))), model: mine ? { host: new URL(url).host, name: model } : null };
    }),
  );
  P.get(
    '/claims/papers',
    h((req) => (read(req), cited.progress(pid(req)))),
  );
  P.post(
    '/claims/papers',
    json,
    h((req) => (write(req), cited.fetch(pid(req), req.body?.keys))),
  );
  P.delete(
    '/claims/papers',
    h((req) => (write(req), cited.stopFetch(pid(req)))),
  );
  P.put(
    '/claims/paper',
    json,
    h((req) => (write(req), cited.pdf(pid(req), String(req.query.key ?? ''), req.body?.pages))),
  );
  P.delete(
    '/claims/paper',
    h((req) => (write(req), cited.forget(pid(req), String(req.query.key ?? '')))),
  );
  P.get(
    '/claims/model',
    h((req) => (read(req), cited.judge.state(pid(req)))),
  );
  P.post(
    '/claims/model',
    h(async (req) => {
      contribute(req);
      const list = await cited.questions(pid(req));
      return cited.judge.start(pid(req), list, async (text, context) => (await assistant.ask(req.user!.id, 'judge', { text, context })).text);
    }),
  );
  P.delete(
    '/claims/model',
    h((req) => (contribute(req), cited.judge.stop(pid(req)))),
  );

  // ---------------- files from elsewhere
  P.get(
    '/links',
    h((req) => (read(req), linked.list(pid(req), req.user!))),
  );
  P.post(
    '/links',
    json,
    h((req) => (write(req), linked.add(pid(req), req.user!, req.body ?? {}))),
  );
  P.post(
    '/links/:linkId/refresh',
    h((req) => (write(req), linked.refresh(pid(req), req.user!, String(req.params.linkId)))),
  );
  P.delete(
    '/links/:linkId',
    h((req) => (write(req), linked.unlink(pid(req), req.user!, String(req.params.linkId)))),
  );

  // ---------------- answers to the reviewers of a journal
  P.get(
    '/reply',
    h((req) => (read(req), { points: replies.list(pid(req)) })),
  );
  P.post(
    '/reply',
    json,
    h((req) => (write(req), replies.edit(pid(req), req.user!, (b) => b.add(req.body?.points)))),
  );
  P.delete(
    '/reply',
    h((req) => (write(req), replies.edit(pid(req), req.user!, (b) => b.clear()))),
  );
  P.post(
    '/reply/restore',
    json,
    h((req) => (write(req), replies.edit(pid(req), req.user!, (b) => b.restore(req.body?.ids)))),
  );
  P.get(
    '/reply/changes',
    h((req) => (read(req), replies.changes(pid(req)))),
  );
  P.get(
    '/reply/passages',
    h((req) => (read(req), replies.passages(pid(req), String(req.query.from ?? '')))),
  );
  P.post(
    '/reply/export',
    json,
    h((req) => (write(req), replies.exportTex(pid(req), req.user!, cleanRelPath(req.body?.file), !!req.body?.replace))),
  );
  P.get(
    '/reply/letter.md',
    h((req, res) => {
      const { project } = read(req);
      const text = replies.markdown(project.id);
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeName(project.name))}-response.md`);
      res.type('text/markdown').send(text);
    }),
  );
  P.get(
    '/reply/letter.pdf',
    h(async (req, res) => {
      const { project } = read(req);
      const data = await replies.pdf(project.id);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeName(project.name))}-response.pdf`);
      res.end(data);
    }),
  );
  P.patch(
    '/reply/:pointId',
    json,
    h((req) => {
      write(req);
      const { version, ...change } = req.body ?? {};
      return replies.edit(pid(req), req.user!, (b, by) => b.change(String(req.params.pointId), version, change, by));
    }),
  );
  P.post(
    '/reply/:pointId/split',
    json,
    h((req) => (write(req), replies.edit(pid(req), req.user!, (b, by) => b.split(String(req.params.pointId), req.body?.version, req.body?.at, by)))),
  );
  P.post(
    '/reply/:pointId/merge',
    json,
    h((req) => (write(req), replies.edit(pid(req), req.user!, (b, by) => b.merge(String(req.params.pointId), req.body?.version, by)))),
  );
  P.delete(
    '/reply/:pointId',
    h((req) => (write(req), replies.edit(pid(req), req.user!, (b) => b.remove(String(req.params.pointId), Number(req.query.version))))),
  );

  // ---------------- remarks and changes on the page
  P.get(
    '/notes',
    h((req) => (read(req), notes.list(pid(req), req.user!, req.query.all === '1'))),
  );
  P.post(
    '/notes',
    json,
    // Whoever can read may remark, as with comments on the source.
    h((req) => (read(req), notes.add(pid(req), req.user!, req.body ?? {}))),
  );
  P.get(
    '/notes.md',
    h(async (req, res) => {
      const { project } = read(req);
      const text = await notes.markdown(project.id);
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeName(project.name))}-notes.md`);
      res.type('text/markdown').send(text);
    }),
  );
  P.get(
    '/notes.pdf',
    h(async (req, res) => {
      const { project } = read(req);
      const data = await notes.pdf(project.id, rangeOf(req.query.pages) ?? undefined);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Cache-Control', 'no-store');
      // Printing opens it in the page, and everything else saves it.
      const how = req.query.inline === '1' ? 'inline' : 'attachment';
      res.setHeader('Content-Disposition', `${how}; filename*=UTF-8''${encodeURIComponent(safeName(project.name))}-notes.pdf`);
      res.end(data);
    }),
  );
  // For whoever reads: how old the pages are, where some words stand on them, and what they had read before.
  P.get(
    '/pages',
    h((req) => (read(req), notes.pages(pid(req)))),
  );
  P.get(
    '/place',
    h((req) => (read(req), notes.place(pid(req), req.query))),
  );
  P.get(
    '/since',
    h(async (req) => (read(req), (await notes.since(pid(req), req.user!, req.query.at)) ?? null)),
  );
  P.get(
    '/paragraph',
    h((req) => (read(req), notes.paragraph(pid(req), req.query))),
  );
  P.post(
    '/paragraph',
    json,
    h((req) => notes.rewrite(pid(req), req.user!, contribute(req), req.body ?? {})),
  );
  P.get(
    '/finished',
    h((req) => (read(req), notes.finished(pid(req), req.user!.id))),
  );
  P.post(
    '/finished',
    json,
    h((req) => (read(req), notes.finish(pid(req), req.user!, req.body?.body))),
  );
  // What became of the notes that whoever asks has left here.
  P.get(
    '/outcome',
    h((req) => (read(req), core.outcomes.of(pid(req), req.user!.id))),
  );
  P.get(
    '/outline',
    h((req) => (read(req), notes.outline(pid(req)))),
  );

  // ---------------- folder sync and writing help
  P.put(
    '/folder-sync',
    json,
    h(async (req) => {
      own(req);
      const { folders } = core;
      const { on, path: folder, sure, again } = req.body ?? {};
      const here = fromThisComputer(req);
      if (on && !config.syncDir && !folders.anywhere) throw new HttpError(400, 'Folder sync is off on this server');
      if (on && folder !== undefined && folders.anywhere && !here)
        throw new HttpError(403, 'Only someone at the computer where Open-OverLeaf runs can choose a folder. Open it there, on localhost.');
      let files: number | undefined;
      if (on && again) await folders.writeAgain(pid(req));
      else if (on && folder !== undefined) ({ files } = await folders.use(pid(req), folder, !!sure));
      else if (on && config.syncDir) folders.enable(pid(req));
      else if (on) throw new HttpError(400, 'Choose a folder first');
      else await folders.disable(pid(req));
      // What goes wrong in the first round is in the answer, and the next round is two seconds away.
      if (on && !files) await folders.sync(pid(req)).catch(() => {});
      core.events.emit(pid(req), { type: 'settings' });
      return { ...folders.info(core.project(pid(req)), here), ...(files ? { files } : {}) };
    }),
  );
  P.post(
    '/assist',
    json,
    h((req) => {
      if (read(req).role === 'viewer') throw new HttpError(403, 'You can only view this project');
      return assistant.ask(req.user!.id, String(req.body?.task) as AiTask, req.body ?? {});
    }),
  );

  // ---------------- compile
  const compileSummary = (r: Awaited<ReturnType<Workspace['compile']>>) => ({
    status: r.status,
    buildId: r.buildId,
    durationMs: r.durationMs,
    pdf: r.pdf,
    pages: r.pages,
    part: r.part ?? null,
    draft: !!r.draft,
    entries: r.entries,
    output: r.output,
  });

  /** Each person's preview of one chapter, or without pictures, is their own. */
  const partUser = (req: Request) => (req.query.part === '1' ? req.user!.id : undefined);

  P.post(
    '/compile',
    json,
    h(async (req) => {
      read(req);
      const only = typeof req.body?.only === 'string' && req.body.only ? { file: cleanRelPath(req.body.only), userId: req.user!.id } : undefined;
      return compileSummary(
        await core.compile(pid(req), { stopOnError: !!req.body?.stopOnError, only, draft: req.body?.draft === true ? { userId: req.user!.id } : undefined }),
      );
    }),
  );

  P.post(
    '/compile/stop',
    h((req) => (read(req), core.stopCompile(pid(req), req.user!.id), { ok: true })),
  );

  P.get(
    '/compile',
    h((req) => {
      read(req);
      const r = core.lastResult(pid(req));
      return r ? compileSummary(r) : null;
    }),
  );

  P.get(
    '/output.pdf',
    h(async (req, res) => {
      const { project } = read(req);
      const how = req.query.download ? 'attachment' : 'inline';
      if (req.query.clean === '1') {
        const data = await core.cleanPdf(project.id);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Disposition', `${how}; filename*=UTF-8''${encodeURIComponent(safeName(project.name))}-without-suggestions.pdf`);
        res.end(data);
        return;
      }
      const file = core.pdfPath(project.id, partUser(req));
      if (!fs.existsSync(file)) throw new HttpError(404, 'No PDF yet. Compile first.');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Cache-Control', 'no-store');
      const name = `${safeName(project.name)}.pdf`;
      res.setHeader('Content-Disposition', `${how}; filename*=UTF-8''${encodeURIComponent(name)}`);
      res.sendFile(file, sendOptions);
    }),
  );

  P.get(
    '/output.log',
    h((req, res) => {
      read(req);
      const r = core.lastResult(pid(req));
      res.type('text/plain').send(r?.log ?? '');
    }),
  );

  P.delete(
    '/cache',
    h((req) => (write(req), core.clearCache(pid(req)), { ok: true })),
  );

  P.get(
    '/synctex/forward',
    h(async (req) => {
      read(req);
      return core.synctexForward(pid(req), String(req.query.file), Number(req.query.line) || 1, Number(req.query.column) || 0, partUser(req));
    }),
  );

  P.get(
    '/synctex/backward',
    h(async (req) => {
      read(req);
      return (await core.synctexBackward(pid(req), Number(req.query.page), Number(req.query.x), Number(req.query.y), partUser(req))) ?? null;
    }),
  );

  P.get(
    '/symbols',
    h((req) => (read(req), core.symbols(pid(req)))),
  );
  P.get(
    '/wordcount',
    h((req) => (read(req), core.wordCount(pid(req)))),
  );

  // ---------------- history
  P.get(
    '/history',
    h(async (req) => {
      read(req);
      const list = await core.history(pid(req), Math.min(20_000, Math.max(1, Number(req.query.limit) || 200)));
      return req.user!.guest ? list.map((e) => ({ ...e, email: '' })) : list;
    }),
  );

  /** The files that differ between two versions, or between one and now. */
  P.get(
    '/history/changed',
    h((req) => (read(req), core.changedSince(pid(req), String(req.query.from ?? ''), String(req.query.to ?? 'WORKTREE')))),
  );

  P.get(
    '/history/version.zip',
    h(async (req, res) => {
      const { project } = read(req);
      const sha = String(req.query.sha ?? '');
      if (sha === 'WORKTREE') throw new HttpError(400, 'Bad version id');
      const data = await core.zipVersion(project.id, sha);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeName(project.name))}-version.zip`);
      await pipeline(data, res);
    }),
  );

  P.put(
    '/history/name',
    json,
    h(async (req) => {
      write(req);
      await core.nameVersion(pid(req), req.user!, str(req.body?.sha, 'sha'), String(req.body?.name ?? ''));
      return { ok: true };
    }),
  );

  P.get(
    '/history/file',
    h(async (req, res) => {
      read(req);
      const data = await core.versionFile(pid(req), String(req.query.sha), String(req.query.path));
      if (!data) throw new HttpError(404, 'That file does not exist in this version');
      if (req.query.download === '1')
        res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeName(path.basename(String(req.query.path))))}`);
      const shown = isTextPath(String(req.query.path)) && req.query.download !== '1';
      res.type('text/plain').send(shown ? textOf(data) : data);
    }),
  );

  P.get(
    '/history/diff',
    h(async (req, res) => {
      read(req);
      const from = req.query.from ? String(req.query.from) : null;
      res.type('text/plain').send(await core.diff(pid(req), from, String(req.query.to ?? 'WORKTREE'), String(req.query.path), req.query.whole === '1'));
    }),
  );

  P.post(
    '/history/restore',
    json,
    h(async (req) => {
      write(req);
      await core.restore(pid(req), req.user!, str(req.body?.sha, 'sha'), req.body?.path ? String(req.body.path) : undefined);
      return { ok: true };
    }),
  );

  P.get(
    '/history/marked.pdf',
    h(async (req, res) => {
      const { project } = read(req);
      const { pdf, unmarked } = await core.markedPdf(project.id, String(req.query.from ?? ''), String(req.query.to ?? 'WORKTREE'));
      if (unmarked.length) res.setHeader('X-Unmarked', encodeURIComponent(unmarked.join(', ')).slice(0, 2000));
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeName(project.name))}-changes.pdf`);
      res.end(pdf);
    }),
  );

  // ---------------- sharing
  people.projectRoutes(P, h);

  // ---------------- comments
  /** Messages, each with the names of the people it mentions. */
  const withNames = <T extends { body: string }>(rows: T[]) => {
    const names = core.waiting.names(rows.map((r) => r.body));
    return rows.map((r) => ({ ...r, names: Object.fromEntries(mentionedIn(r.body).flatMap((id) => (names[id] ? [[id, names[id]]] : []))) }));
  };
  P.get(
    '/comments',
    h((req) => {
      read(req);
      const rows = db
        .prepare(
          `SELECT c.id, c.thread_id AS threadId, c.file, c.anchor, c.quote, c.body, c.created_at AS createdAt, c.edited_at AS editedAt, c.resolved,
                  iif(c.author IS NULL, u.id, '') AS userId, coalesce(c.author, u.name) AS userName
           FROM comments c JOIN users u ON u.id = c.user_id WHERE c.project_id = ? ORDER BY c.created_at`,
        )
        .all(pid(req)) as { body: string }[];
      return withNames(rows);
    }),
  );

  P.post(
    '/comments',
    json,
    h((req) => {
      // Viewers may comment too, as on most review tools.
      read(req);
      return core.addComment(pid(req), req.user!, req.body ?? {});
    }),
  );

  P.post(
    '/comments/:threadId/resolve',
    json,
    h((req) => {
      const thread = String(req.params.threadId);
      const on = req.body?.resolved !== false;
      // Whoever asked may always say that it is not dealt with yet.
      const mine = () =>
        db.prepare('SELECT 1 FROM comments WHERE project_id = ? AND id = ? AND user_id = ? AND author IS NULL').get(pid(req), thread, req.user!.id);
      if (read(req).role === 'viewer' && (on || !mine())) throw new HttpError(403, 'You can only view this project');
      core.outcomes.resolve(pid(req), thread, req.user!.id, on);
      return { ok: true };
    }),
  );

  P.patch(
    '/comments/:commentId',
    json,
    h((req) => (read(req), core.editComment(pid(req), req.user!, String(req.params.commentId), req.body?.body))),
  );

  P.delete(
    '/comments/:commentId',
    h((req) => {
      const { role } = read(req);
      const c = db.prepare('SELECT * FROM comments WHERE project_id = ? AND id = ?').get(pid(req), String(req.params.commentId)) as unknown as
        { user_id: string; thread_id: string; id: string; created_at: number } | undefined;
      if (!c) throw new HttpError(404, 'Comment not found');
      if (c.user_id !== req.user!.id && role !== 'owner') throw new HttpError(403, 'You can only delete your own comments');
      core.outcomes.deleting(pid(req), c.id, req.user!.id);
      if (c.thread_id === c.id) db.prepare('DELETE FROM comments WHERE project_id = ? AND thread_id = ?').run(pid(req), c.id);
      else db.prepare('DELETE FROM comments WHERE id = ?').run(c.id);
      core.waiting.drop('project_id = ? AND (comment_id = ? OR thread_id = ?)', pid(req), c.id, c.id);
      if (c.thread_id === c.id) core.waiting.unsaid(pid(req), c.user_id, c.created_at);
      core.events.emit(pid(req), { type: 'comments' });
      return { ok: true };
    }),
  );

  // ---------------- chat
  P.get(
    '/chat',
    h((req) => {
      read(req);
      const rows = db
        .prepare(
          `SELECT c.id, c.body, c.created_at AS createdAt, u.id AS userId, u.name AS userName FROM chat c JOIN users u ON u.id = c.user_id
           WHERE c.project_id = ? ORDER BY c.created_at DESC LIMIT 300`,
        )
        .all(pid(req)) as unknown as { userId: string; body: string }[];
      return withNames(rows.reverse()).map((r) => ({ ...r, color: colorIn(db, pid(req), r.userId) }));
    }),
  );

  P.post(
    '/chat',
    json,
    h((req) => {
      read(req);
      const body = keepMentions(str(req.body?.body, 'body').trim().slice(0, 4000), (id) => !!core.role(pid(req), id));
      if (!body) throw new HttpError(400, 'Write a message first');
      const id = newId(9);
      db.prepare('INSERT INTO chat (id, project_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?)').run(id, pid(req), req.user!.id, body, Date.now());
      core.events.emit(pid(req), { type: 'chat', from: req.user!.id });
      core.waiting.message(pid(req), req.user!.id, body);
      return { id };
    }),
  );

  // ---------------- git sync
  P.use('/sync', requireAccount);
  P.get(
    '/sync',
    h(async (req) => (read(req), core.syncStatus(pid(req), req.user!, req.query.fetch === '1'))),
  );

  P.post(
    '/sync/link',
    json,
    h(async (req) => {
      write(req);
      gitFolder(req, req.body?.remote);
      await core.linkRemote(pid(req), req.user!, str(req.body?.remote, 'remote'), req.body?.branch ? String(req.body.branch) : undefined);
      return core.syncStatus(pid(req), req.user!, true);
    }),
  );

  P.post(
    '/sync/create-repo',
    json,
    h(async (req) => {
      write(req);
      const name = str(req.body?.name, 'name').trim();
      if (!/^[\w.-]{1,100}$/.test(name)) throw new HttpError(400, 'Repository names use letters, numbers, dots, dashes and underscores');
      const origin = req.body?.origin === undefined ? GITHUB : str(req.body.origin, 'address');
      const repo = await core.hosts.create(req.user!, origin, name, req.body?.private !== false);
      await core.linkRemote(pid(req), req.user!, repo.cloneUrl, 'main');
      return core.sync(pid(req), req.user!, 'Initial commit from Open-OverLeaf', true);
    }),
  );

  P.delete(
    '/sync/link',
    h(async (req) => (write(req), await core.unlinkRemote(pid(req)), { ok: true })),
  );

  P.post(
    '/sync',
    json,
    h(async (req) => {
      write(req);
      return core.sync(pid(req), req.user!, String(req.body?.message ?? ''), req.body?.push !== false);
    }),
  );

  P.post(
    '/sync/resolve',
    json,
    h(async (req) => {
      write(req);
      const choice = req.body?.choice;
      if (!['ours', 'theirs', 'edited'].includes(choice)) throw new HttpError(400, 'Pick ours, theirs or edited');
      await core.resolveConflict(pid(req), req.user!, str(req.body?.path, 'path'), choice);
      return core.syncStatus(pid(req), req.user!);
    }),
  );

  P.post(
    '/sync/finish',
    h(async (req) => (write(req), core.finishMerge(pid(req), req.user!))),
  );
  P.post(
    '/sync/abort',
    h(async (req) => (write(req), await core.abortMerge(pid(req)), core.syncStatus(pid(req), req.user!))),
  );

  // ------------------------------------------------------------ errors and client
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // The relay speaks only over WebSockets (see ws.ts).
  app.get(/^\/relay(\/|$)/, (_req, res) => {
    res
      .status(config.relay ? 426 : 404)
      .type('text/plain')
      .send(config.relay ? 'This is a relay for shared projects. It answers over a WebSocket.\n' : 'This server is no relay.\n');
  });

  const clientDir = [path.resolve(here, '../client'), path.resolve(here, '../../dist/client')].find((d) => fs.existsSync(path.join(d, 'index.html')));
  if (clientDir) {
    app.use(express.static(clientDir, { index: false, maxAge: '1h' }));
    app.get(/^(?!\/api\/|\/ws\/).*/, (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Content-Security-Policy', policyOf(config));
      res.sendFile(path.join(clientDir, 'index.html'), sendOptions);
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    const { code } = error as { code?: string };
    const err =
      code === 'ENAMETOOLONG'
        ? new HttpError(400, 'That name is too long. Choose a shorter one.')
        : code === 'ENOSPC' || code === 'EDQUOT' || code === 'EROFS'
          ? new HttpError(507, `That did not work, because ${diskTrouble(error)}. Tell whoever runs it.`)
          : error;
    const status =
      err instanceof HttpError
        ? err.status
        : err instanceof PathError
          ? err.status
          : err instanceof GH.GitHubError
            ? err.status === 401
              ? 400
              : 502
            : ((err as { status?: number }).status ?? 500);
    // Whoever closes a download halfway is no trouble.
    if (status >= 500 && code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error(error);
    const { type, limit } = err as { type?: string; limit?: number };
    const message =
      type === 'entity.too.large' && limit === config.maxUpload
        ? tooLarge(req.originalUrl, null, limits)
        : type === 'entity.too.large'
          ? 'That is more text than can be taken at once'
          : err instanceof Error
            ? err.message
            : 'Something went wrong';
    if (!res.headersSent)
      res.status(status).json({
        error: status >= 500 && !(err instanceof HttpError) && !(err instanceof GH.GitHubError) ? `Server error: ${message}` : message,
        ...(err instanceof HttpError && err.field ? { field: err.field } : {}),
      });
  });

  return app;
}
