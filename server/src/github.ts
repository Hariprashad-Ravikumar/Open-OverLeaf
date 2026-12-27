const API = 'https://api.github.com';

export class GitHubError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

async function gh<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'User-Agent': 'Open-OverLeaf',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    let msg = `GitHub answered ${res.status}`;
    try {
      const body = (await res.json()) as { message?: string; errors?: { message?: string }[] };
      if (body.message) msg = body.message;
      if (body.errors?.[0]?.message) msg += `: ${body.errors[0].message}`;
    } catch {
      /* not json */
    }
    throw new GitHubError(msg, res.status);
  }
  return (await res.json()) as T;
}

export interface GitHubUser {
  login: string;
  id: number;
  name: string | null;
  email: string | null;
}

export interface GitHubRepo {
  full_name: string;
  private: boolean;
  default_branch: string;
  clone_url: string;
  html_url: string;
  updated_at: string;
  description: string | null;
}

export function getUser(token: string) {
  return gh<GitHubUser>(token, '/user');
}

export async function listRepos(token: string): Promise<GitHubRepo[]> {
  const out: GitHubRepo[] = [];
  for (let page = 1; page <= 5; page++) {
    const batch = await gh<GitHubRepo[]>(token, `/user/repos?per_page=100&sort=updated&page=${page}`);
    out.push(...batch);
    if (batch.length < 100) break;
  }
  return out;
}

export function createRepo(token: string, name: string, isPrivate: boolean, description = '') {
  return gh<GitHubRepo>(token, '/user/repos', {
    method: 'POST',
    body: JSON.stringify({ name, private: isPrivate, description, auto_init: false }),
  });
}

/** GitHub's private commit email for a user, so commits count as theirs without exposing an address. */
export function noreplyEmail(user: GitHubUser): string {
  return `${user.id}+${user.login}@users.noreply.github.com`;
}

/**
 * Accepts "owner/repo", a github.com URL, an SSH URL or any other git URL, and returns
 * a URL git can use. Non-GitHub hosts (GitLab, Gitea, a server of your own) pass through.
 */
export function normalizeRemote(input: string): string {
  const s = input.trim();
  if (/^[\w.-]+\/[\w.-]+$/.test(s)) return `https://github.com/${s.replace(/\.git$/, '')}.git`;
  const gh = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(s);
  if (gh) return `https://github.com/${gh[1]}/${gh[2]}.git`;
  if (/^(https?:\/\/|git@|ssh:\/\/|file:\/\/|\/)/.test(s)) {
    if (/^https?:\/\/[^/]*@/.test(s)) throw Object.assign(new Error('Put the token in your account settings, not in the URL'), { status: 400 });
    return s;
  }
  throw Object.assign(new Error('Enter owner/repo or a git URL'), { status: 400 });
}

export function isGitHubUrl(url: string): boolean {
  return /^https:\/\/github\.com\//.test(url);
}

export function repoWebUrl(url: string): string | null {
  const m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(url);
  return m ? `https://github.com/${m[1]}/${m[2]}` : null;
}
