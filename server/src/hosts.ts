import { HttpError } from '../../shared/errors.js';
import { GITHUB, KNOWN_HOSTS, madeBy, nameOf, originOf, typedOrigin, type HostKind, type HostLogin, type Repo, type Repos } from '../../shared/githosts.js';
import type { Config } from './config.js';
import type { DB, UserRow } from './db.js';
import { scrubSecrets, type SignIn } from './git.js';
import * as GH from './github.js';
import { fetchPublic, type Fetched } from './net.js';
import { mayBePrivate } from './remotes.js';
import type { SecretBox } from './security.js';

/** What Open-OverLeaf asks a git host for, besides git itself. */
export interface GitHost {
  /** Whose token it is. */
  user(origin: string, token: string): Promise<{ login: string; name: string | null }>;
  /** The repositories to choose from, the last changed ones first. */
  repos(origin: string, token: string): Promise<Repos>;
  create(origin: string, token: string, name: string, isPrivate: boolean): Promise<Repo>;
}

const ABOUT = 'LaTeX project edited with Open-OverLeaf';
const MOST_PAGES = 5;
const MOST_HOSTS = 20;

/** What a token has to be good for, in the words of each host. */
export const TOKEN_NEEDS: Record<HostKind, string> = {
  github: 'Contents read and write permission',
  gitlab: 'the scope "api", or "read_api" with "write_repository"',
  forgejo: 'write access to repositories, and to the user as well if it makes new ones',
};

const PRODUCT: Record<HostKind, string> = { github: 'GitHub', gitlab: 'GitLab', forgejo: 'Forgejo or Gitea' };

const github: GitHost = {
  user: (_o, token) => GH.getUser(token),
  repos: async (_o, token) => {
    const all = await GH.listRepos(token);
    return { repos: all.map(fromGitHub), more: all.length >= GH.MOST_REPOS };
  },
  create: async (_o, token, name, isPrivate) => fromGitHub(await GH.createRepo(token, name, isPrivate, ABOUT)),
};
const fromGitHub = (r: GH.GitHubRepo): Repo => ({
  fullName: r.full_name,
  private: r.private,
  defaultBranch: r.default_branch,
  cloneUrl: r.clone_url,
  webUrl: r.html_url,
});

/**
 * A repository as people pick it. The address is put together here: a server behind a proxy often gives
 * another one for itself, and the token is only for the one that the person named.
 */
function repo(origin: string, fullName: unknown, isPrivate: boolean, branch: unknown): Repo | null {
  if (typeof fullName !== 'string' || !/^\w[\w.-]*(\/(?!\.\.?(\/|$))[\w.-]+)+$/.test(fullName)) return null;
  const webUrl = `${origin}/${fullName}`;
  return { fullName, private: isPrivate, defaultBranch: typeof branch === 'string' && branch ? branch : 'main', cloneUrl: `${webUrl}.git`, webUrl };
}

type Ask = (origin: string, token: string, path: string, body?: unknown) => Promise<{ data: any; more: boolean | null }>;

function gitlab(ask: Ask): GitHost {
  const read = (origin: string, p: any) => repo(origin, p?.path_with_namespace, p?.visibility !== 'public', p?.default_branch);
  return {
    user: async (o, token) => {
      const { data } = await ask(o, token, '/user');
      return { login: data?.username, name: data?.name || null };
    },
    repos: (o, token) =>
      pages(100, async (page) => {
        const { data, more } = await ask(o, token, `/projects?membership=true&min_access_level=30&order_by=last_activity_at&per_page=100&page=${page}`);
        return { list: data, more };
      }).then(({ list, more }) => ({ repos: list.flatMap((p) => read(o, p) ?? []), more })),
    create: async (o, token, name, isPrivate) => {
      const { data } = await ask(o, token, '/projects', { name, path: name, description: ABOUT, visibility: isPrivate ? 'private' : 'public' });
      return made(read(o, data), o);
    },
  };
}

function forgejo(ask: Ask): GitHost {
  const read = (origin: string, r: any) => repo(origin, r?.full_name, r?.private !== false, r?.default_branch);
  return {
    user: async (o, token) => {
      const { data } = await ask(o, token, '/user');
      return { login: data?.login, name: data?.full_name || null };
    },
    repos: async (o, token) => {
      const from = (order: string) =>
        pages(50, async (page) => {
          const { data, more } = await ask(o, token, `/user/repos?limit=50&page=${page}${order}`);
          return { list: data, more };
        });
      // Forgejo before version 11 refuses this order, and Gitea passes over it. Both then give them by name.
      const { list, more } = await from('&order_by=recentupdate').catch((e) => {
        if (e instanceof Refused && e.answer === 422) return from('');
        throw e;
      });
      const at = (r: any) => Date.parse(r?.updated_at) || 0;
      return { repos: list.sort((a, b) => at(b) - at(a)).flatMap((r) => read(o, r) ?? []), more };
    },
    create: async (o, token, name, isPrivate) => {
      const { data } = await ask(o, token, '/user/repos', { name, private: isPrivate, description: ABOUT, auto_init: false });
      return made(read(o, data), o);
    },
  };
}

function made(r: Repo | null, origin: string): Repo {
  if (!r) throw new HttpError(502, `${nameOf(origin)} did not say where the new repository is. Look for it there, and link it as an existing one.`);
  return r;
}

/** A server may give fewer at a time than it was asked for, so what it says about a next page counts first. */
async function pages(size: number, get: (page: number) => Promise<{ list: unknown; more: boolean | null }>): Promise<{ list: any[]; more: boolean }> {
  const out: any[] = [];
  for (let page = 1; page <= MOST_PAGES; page++) {
    const { list, more } = await get(page);
    if (!Array.isArray(list)) break;
    out.push(...list);
    if (!list.length || !(more ?? list.length >= size)) break;
    if (page === MOST_PAGES) return { list: out, more: true };
  }
  return { list: out, more: false };
}

/** A host said no, and this is its answer. */
class Refused extends HttpError {
  constructor(
    public answer: number,
    message: string,
  ) {
    super(answer >= 500 ? 502 : 400, message);
  }
}

/** Keeps a token from being sent to a host that can't have made it. */
export function refuseForeign(kind: HostKind, token: string, name: string) {
  const from = madeBy(token);
  if (from && from !== kind)
    throw new HttpError(400, `That is a token from ${PRODUCT[from]}. It was not sent to ${name}. Paste one that you made there.`, 'token');
}

/** The text of an error, which each server puts somewhere else. */
function said(body: string): string {
  let m: any;
  try {
    m = JSON.parse(body);
  } catch {
    return '';
  }
  const text = (v: any): string =>
    typeof v === 'string'
      ? v
      : Array.isArray(v)
        ? v.map(text).filter(Boolean).join(', ')
        : v && typeof v === 'object'
          ? Object.entries(v)
              .map(([k, x]) => `${k} ${text(x)}`)
              .join(', ')
          : '';
  return scrubSecrets(text(m?.message ?? m?.error_description ?? m?.error))
    .replace(/\s+/g, ' ')
    .slice(0, 300);
}

/** The git hosts that people have connected, each with a token of its own. The one from GitHub stays with the account. */
export class GitHosts {
  private hosts: Record<HostKind, GitHost>;

  constructor(
    private config: Pick<Config, 'privateUrls' | 'gitHosts' | 'key'>,
    private db: DB,
    private secrets: SecretBox,
    private githubToken: (user: UserRow) => string | null,
  ) {
    this.hosts = {
      github,
      gitlab: gitlab(this.asking('gitlab', '/api/v4', (token) => ({ 'PRIVATE-TOKEN': token }))),
      forgejo: forgejo(this.asking('forgejo', '/api/v1', (token) => ({ Authorization: `token ${token}` }))),
    };
  }

  list(user: UserRow): HostLogin[] {
    const rows = this.db.prepare('SELECT origin, kind, login FROM git_hosts WHERE user_id = ? ORDER BY created_at').all(user.id) as unknown as {
      origin: string;
      kind: HostKind;
      login: string;
    }[];
    return [
      ...(this.githubToken(user) ? [{ kind: 'github' as const, origin: GITHUB, name: nameOf(GITHUB), login: user.github_login ?? '' }] : []),
      ...rows.map(({ origin, kind, login }) => ({ kind, origin, name: nameOf(origin), login })),
    ];
  }

  /** What git signs in with at an address: the token for exactly this origin, or nothing. */
  signInFor(user: UserRow, url: string): SignIn | null {
    const origin = originOf(url);
    const row = origin ? this.row(user, origin) : undefined;
    return row ? { login: row.login, token: row.token } : null;
  }

  private row(user: UserRow, origin: string): { kind: HostKind; login: string; token: string } | undefined {
    const row = this.db.prepare('SELECT kind, login, token FROM git_hosts WHERE user_id = ? AND origin = ?').get(user.id, origin) as
      { kind: HostKind; login: string; token: string } | undefined;
    try {
      return row && { ...row, token: this.secrets.open(row.token) };
    } catch {
      return undefined;
    }
  }

  /** Tries a token and keeps it, if the server at this address knows it. */
  async connect(user: UserRow, kind: 'gitlab' | 'forgejo', address: string, token: string): Promise<HostLogin> {
    let origin: string;
    try {
      origin = typedOrigin(address);
    } catch (e) {
      throw new HttpError(400, (e as Error).message, 'address');
    }
    const known = KNOWN_HOSTS.find((h) => h.origin === origin);
    if (known && known.kind !== kind) throw new HttpError(400, `That is ${known.name}. Connect it under its own name.`, 'address');
    refuseForeign(kind, token, nameOf(origin));
    if (!/^[\x21-\x7e]{1,1000}$/.test(token)) throw new HttpError(400, 'That does not look like a token. Copy it again.', 'token');
    const { login } = await this.hosts[kind].user(origin, token);
    // It becomes the user name for git, where a colon would end it.
    if (typeof login !== 'string' || !/^[\w.@-]{1,255}$/.test(login)) throw notThere(kind, origin);
    const have = this.db.prepare('SELECT COUNT(*) AS n FROM git_hosts WHERE user_id = ? AND origin != ?').get(user.id, origin) as { n: number };
    if (have.n >= MOST_HOSTS) throw new HttpError(400, `You can connect ${MOST_HOSTS} servers. Remove one that you don't need any more.`);
    this.db
      .prepare(
        `INSERT INTO git_hosts (user_id, origin, kind, login, token, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, origin) DO UPDATE SET kind = excluded.kind, login = excluded.login, token = excluded.token`,
      )
      .run(user.id, origin, kind, login, this.secrets.seal(token), Date.now());
    return { kind, origin, name: nameOf(origin), login };
  }

  forget(user: UserRow, origin: string) {
    this.db.prepare('DELETE FROM git_hosts WHERE user_id = ? AND origin = ?').run(user.id, origin);
  }

  private connected(user: UserRow, origin: string): { host: GitHost; token: string } {
    const found = origin === GITHUB ? { kind: 'github' as const, token: this.githubToken(user) } : this.row(user, origin);
    if (!found?.token) throw new HttpError(400, `Add a token for ${nameOf(origin)} in your account settings first`);
    return { host: this.hosts[found.kind], token: found.token };
  }

  repos(user: UserRow, origin: string): Promise<Repos> {
    const { host, token } = this.connected(user, origin);
    return host.repos(origin, token);
  }

  create(user: UserRow, origin: string, name: string, isPrivate: boolean): Promise<Repo> {
    const { host, token } = this.connected(user, origin);
    return host.create(origin, token, name, isPrivate);
  }

  private asking(kind: 'gitlab' | 'forgejo', base: string, sign: (token: string) => Record<string, string>): Ask {
    return async (origin, token, path, body) => {
      const name = nameOf(origin);
      const { hostname, port } = new URL(origin);
      let r: Fetched;
      try {
        r = await fetchPublic(`${origin}${base}${path}`, {
          headers: { Accept: 'application/json', ...sign(token), ...(body ? { 'Content-Type': 'application/json' } : {}) },
          ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
          // An answer that sends us on gets no token.
          stay: true,
          allowPrivate: mayBePrivate(this.config, hostname.replace(/^\[|\]$/g, ''), port || '443'),
          timeoutMs: 20_000,
        });
      } catch (e) {
        throw new HttpError(502, `Could not reach ${name}. ${why(e as NodeJS.ErrnoException, hostname, this.config.key !== null)}`, 'address');
      }
      if (r.status >= 300 && r.status < 400) {
        const to = r.headers.location && URL.canParse(r.headers.location, origin) ? new URL(r.headers.location, origin).origin : null;
        throw to && to !== origin && to.startsWith('https:')
          ? new HttpError(400, `${name} sends on to ${to}. If that is your server too, enter that address.`, 'address')
          : notThere(kind, origin);
      }
      const words = r.status >= 400 ? said(r.body) : '';
      const quote = words && ` It says: ${words.replace(/\.$/, '')}.`;
      if (r.status === 401)
        throw new HttpError(400, `${name} did not accept the token. It may have expired, or a part is missing. Copy it again, or make a new one.`, 'token');
      if (r.status === 403) throw new HttpError(400, `${name} refused this. The token needs ${TOKEN_NEEDS[kind]}.${quote}`, 'token');
      if (r.status === 404 && !body) throw notThere(kind, origin);
      if (r.status >= 400) throw new Refused(r.status, `${name} answered with an error (${r.status}).${quote}`);
      try {
        const link = r.headers.link;
        return { data: JSON.parse(r.body), more: link ? /rel="?next"?/.test(String(link)) : null };
      } catch {
        throw notThere(kind, origin);
      }
    };
  }
}

const notThere = (kind: HostKind, origin: string) =>
  new HttpError(400, `There is no ${PRODUCT[kind]} at ${origin}. Check the address, and which kind of server it is.`, 'address');

/** What to do about a certificate that nobody here knows. In the desktop app the reader is the one who can add it. */
export const distrusted = (its: string, inApp: boolean) =>
  inApp
    ? `This computer does not trust ${its}. Add it to the trusted certificates of your system and start the app again. The README of Open-OverLeaf says how, under Desktop app.`
    : `This server does not trust ${its}. Whoever runs Open-OverLeaf can add it with NODE_EXTRA_CA_CERTS and GIT_SSL_CAINFO.`;

function why(e: NodeJS.ErrnoException, host: string, inApp: boolean): string {
  if (e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN') return `There is no server called ${host}, or this one is not online.`;
  if (e.code === 'ECONNREFUSED') return 'Nothing answers at that address.';
  if (/CERT|SELF_SIGNED|UNABLE_TO/.test(e.code ?? '')) return distrusted('its certificate', inApp);
  if (/private network/.test(e.message))
    return `It is on a private network. The person who runs this server can allow it with OPEN_OVERLEAF_GIT_HOSTS=${host}.`;
  return `${scrubSecrets(e.message).replace(/\.$/, '')}.`;
}
