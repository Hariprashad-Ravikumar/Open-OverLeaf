/** Git hosts by their web address. A host is always its origin, like https://codeberg.org, and never only a name. */

export type HostKind = 'github' | 'gitlab' | 'forgejo';

export interface HostName {
  kind: HostKind;
  origin: string;
  name: string;
}

/** A host that someone has connected. */
export interface HostLogin extends HostName {
  login: string;
}

export interface Repo {
  fullName: string;
  private: boolean;
  defaultBranch: string;
  cloneUrl: string;
  webUrl: string;
}

/** The repositories to choose from. */
export interface Repos {
  repos: Repo[];
  /** The host has more of them than are listed. */
  more: boolean;
}

export const GITHUB = 'https://github.com';

export const KNOWN_HOSTS: HostName[] = [
  { kind: 'github', origin: GITHUB, name: 'GitHub' },
  { kind: 'gitlab', origin: 'https://gitlab.com', name: 'GitLab' },
  { kind: 'forgejo', origin: 'https://codeberg.org', name: 'Codeberg' },
];

/** What people call the server at an origin. One that isn't known goes by its address. */
export const nameOf = (origin: string) => KNOWN_HOSTS.find((h) => h.origin === origin)?.name ?? origin.replace(/^https:\/\//, '');

/** The kind of host that made a token, where the token itself says so. */
export const madeBy = (token: string): HostKind | null => (/^(github_pat|gh[a-z])_/.test(token) ? 'github' : /^gl(pat|dt)-/.test(token) ? 'gitlab' : null);

/** The repository on GitHub that a short form like "ada/paper" stands for, or null for anything else. */
export function onGitHub(input: string): string | null {
  const s = input.trim();
  return /^[\w.-]+\/[\w.-]+$/.test(s) && !/^[.-]|\/\.\.?$/.test(s) ? s.replace(/\.git$/, '') : null;
}

/** The origin of a git address over https. Null for every other address, and for one with a user name in it. */
export function originOf(url: string | null | undefined): string | null {
  if (!url || !URL.canParse(url)) return null;
  const u = new URL(url);
  return u.protocol === 'https:' && !u.username && !u.password ? u.origin : null;
}

/** The origin in what someone typed as the address of a server, with https:// or without. Throws what is wrong with it. */
export function typedOrigin(input: string): string {
  const s = input.trim();
  if (/^http:\/\//i.test(s)) throw new Error('A token only goes to an address that starts with https://');
  const full = /^https:\/\//i.test(s) ? s : `https://${s}`;
  const u = URL.canParse(full) ? new URL(full) : null;
  if (!u || u.username || u.password || u.search || u.hash || !/^([a-z\d]([a-z\d.-]*[a-z\d])?|\[[\da-f:.]+\])$/.test(u.hostname))
    throw new Error('Enter the address of the server, like https://git.example.org');
  if (u.pathname !== '/') throw new Error(`Leave out what comes after ${u.host}. A server that lives under a path there can't be connected.`);
  return u.origin;
}

/** The page of a repository, if it is at one of these hosts. */
export function repoWebUrl(url: string, hosts: { origin: string }[] = []): string | null {
  const origin = originOf(url);
  if (!origin || ![...KNOWN_HOSTS, ...hosts].some((h) => h.origin === origin)) return null;
  const path = new URL(url).pathname.replace(/\/$/, '').replace(/\.git$/, '');
  return /^(\/[\w.-]+){2,}$/.test(path) ? origin + path : null;
}
