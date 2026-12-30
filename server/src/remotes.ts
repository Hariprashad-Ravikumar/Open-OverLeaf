import dns from 'node:dns/promises';
import net from 'node:net';
import { HttpError } from '../../shared/errors.js';
import type { Config } from './config.js';
import { tokenAuth, type SignIn } from './git.js';
import { isPrivateAddress } from './net.js';

/**
 * Accepts "owner/repo", a github.com URL, an SSH URL or any other git URL, and returns
 * a URL git can use. Non-GitHub hosts (GitLab, Gitea, a server of your own) pass through.
 */
export function normalizeRemote(input: string): string {
  const s = input.trim();
  if (/^[\w.-]+\/[\w.-]+$/.test(s) && !/^[.-]|\/\.\.?$/.test(s)) return `https://github.com/${s.replace(/\.git$/, '')}.git`;
  const gh = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(s);
  if (gh) return `https://github.com/${gh[1]}/${gh[2]}.git`;
  if (/^https?:\/\//i.test(s)) {
    const url = URL.canParse(s) ? new URL(s) : null;
    if (url?.username || url?.password) throw new HttpError(400, 'Put the token in your account settings, not in the URL');
    if (url) return url.href;
  }
  if (isFolder(s) || hostOf(s)) return s;
  throw new HttpError(400, 'Enter owner/repo or a git URL');
}

const isFolder = (url: string) => /^(\/|file:\/\/)/i.test(url);

/** The host that git would connect to. Null for an address that git might read in another way than we do. */
function hostOf(url: string): { name: string; port: string; ssh: boolean } | null {
  if (/^https?:\/\//i.test(url)) {
    if (!URL.canParse(url)) return null;
    const u = new URL(url);
    return { name: u.hostname.replace(/^\[|\]$/g, ''), port: u.port || (u.protocol === 'https:' ? '443' : '80'), ssh: false };
  }
  const m = /^ssh:\/\/(?:\w[\w.-]*@)?(\w[\w.-]*|\[[\da-f:.]+\])(?::(\d+))?\/[^/]/i.exec(url) ?? /^git@(\w[\w.-]*|\[[\da-f:.]+\]):(?!:)[^\s]/i.exec(url);
  return m && { name: m[1].toLowerCase().replace(/^\[|\]$/g, ''), port: m[2] ?? '22', ssh: true };
}

/** These send people on to where a renamed repository is now, and to nowhere else. Nobody here decides what their names stand for. */
const PUBLIC = ['github.com', 'gitlab.com', 'bitbucket.org', 'codeberg.org'];

/** Whether a server on the local network may be asked, because this one was told so. */
export const mayBePrivate = (config: Pick<Config, 'gitHosts' | 'privateUrls'>, name: string, port: string) =>
  config.privateUrls || config.gitHosts.some((h) => h === name || h === `${name}:${port}`);

/**
 * What git needs to know for a transfer with this address, or an error when it may not go there. It runs before each
 * transfer, since a link can be older than the rule.
 */
export async function remoteEnv(
  config: Pick<Config, 'localGit' | 'gitHosts' | 'privateUrls'>,
  url: string,
  signIn: SignIn | string | null,
): Promise<Record<string, string>> {
  if (isFolder(url)) {
    if (!config.localGit)
      throw new HttpError(
        400,
        'That is a folder on the server, and a repository has to be on the web here. The person who runs the server can allow folders with OPEN_OVERLEAF_LOCAL_GIT=1.',
      );
    return { GIT_ALLOW_PROTOCOL: 'http:https:ssh:file' };
  }
  const host = hostOf(url);
  if (!host) throw new HttpError(400, 'Git cannot use that address. Unlink the repository and link it again with owner/repo or a git URL.');
  const set: [string, string][] = [
    ['submodule.recurse', 'false'],
    ['fetch.recurseSubmodules', 'false'],
    ...(typeof signIn === 'string' ? tokenAuth(url, signIn) : tokenAuth(url, signIn?.token, signIn?.login)),
  ];
  const known = PUBLIC.includes(host.name);
  const inside = mayBePrivate(config, host.name, host.port);
  // Where an answer sends git on to is not checked, so git doesn't go there. A sign-in is for this address
  // alone. Links to github.com count on being sent on when someone renames a repository, and it only sends on to itself.
  const followed = signIn ? host.name === 'github.com' : known || config.privateUrls;
  set.push(['http.followRedirects', followed ? 'initial' : 'false']);
  if (!known && !inside) {
    const found = await addresses(host.name);
    if (found.some(isPrivateAddress))
      throw new HttpError(
        400,
        `${host.name} is on a private network, and this server does not connect there. The person who runs it can allow that with OPEN_OVERLEAF_GIT_HOSTS=${host.name}.`,
      );
    // Git looks the name up again, and by then it could stand for another machine.
    if (found.length && !host.ssh) set.push(['http.curloptResolve', `${host.name}:${host.port}:${found.map((a) => (net.isIPv6(a) ? `[${a}]` : a)).join(',')}`]);
  }
  return {
    GIT_CONFIG_COUNT: String(set.length),
    ...Object.fromEntries(set.flatMap(([k, v], i) => [[`GIT_CONFIG_KEY_${i}`, k] as const, [`GIT_CONFIG_VALUE_${i}`, v] as const])),
  };
}

async function addresses(name: string): Promise<string[]> {
  if (net.isIP(name)) return [name];
  try {
    return (await dns.lookup(name, { all: true })).map((a) => a.address);
  } catch {
    // Behind a proxy the names of the web may be known to the proxy only, and that is where git connects then.
    if (Object.entries(process.env).some(([k, v]) => v && /^(https?|all)_proxy$/i.test(k))) return [];
    throw new HttpError(400, `Could not find a server called ${name}. Check the address, and whether this server is online.`);
  }
}
