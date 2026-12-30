import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const blocked = new net.BlockList();
for (const [a, p] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const)
  blocked.addSubnet(a, p, 'ipv6');

export function isPrivateAddress(ip: string): boolean {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (v4) return isPrivateAddress(v4);
  if (/^::ffff:/i.test(ip)) return true;
  const kind = net.isIP(ip);
  return kind === 0 || blocked.check(ip, kind === 6 ? 'ipv6' : 'ipv4');
}

export interface FetchOptions {
  headers?: Record<string, string>;
  /** Let the address be on this machine or the local network. */
  allowPrivate?: boolean;
  maxBytes?: number;
  timeoutMs?: number;
  method?: 'GET' | 'POST';
  body?: string;
  /** False gives back an answer that points to another address as it is. */
  follow?: boolean;
}

export interface Fetched {
  status: number;
  data: Buffer;
  /** The same as text. */
  readonly body: string;
  headers: http.IncomingHttpHeaders;
}

/**
 * Downloads a web address that a user typed. Unless allowed, it refuses to connect to this
 * machine or the local network, checked on the address actually connected to, on every redirect.
 */
export async function fetchPublic(input: string, opts: FetchOptions = {}, hops = 0): Promise<Fetched> {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error('That is not a web address');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Only http and https addresses work here');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const refuse = () => new Error('That address is on a private network. The person who runs this server can allow those.');
  if (!opts.allowPrivate && net.isIP(host) && isPrivateAddress(host)) throw refuse();
  const lookup: net.LookupFunction = (name, o, cb) => {
    dns.lookup(name, { ...o, all: true }, (err, list) => {
      if (err) return cb(err, '', 0);
      const all = list as dns.LookupAddress[];
      if (!opts.allowPrivate && all.some((a) => isPrivateAddress(a.address))) return cb(refuse() as NodeJS.ErrnoException, '', 0);
      if ((o as { all?: boolean }).all) (cb as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, all);
      else cb(null, all[0].address, all[0].family);
    });
  };
  const res = await new Promise<Fetched>((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http;
    const req = mod.request(
      url,
      {
        method: opts.method ?? 'GET',
        headers: { 'User-Agent': 'Open-OverLeaf', ...opts.headers },
        lookup,
        signal: AbortSignal.timeout(opts.timeoutMs ?? 25_000),
      },
      (r) => {
        const parts: Buffer[] = [];
        let size = 0;
        r.on('data', (d: Buffer) => {
          size += d.length;
          if (size > (opts.maxBytes ?? 20 * 1024 * 1024)) req.destroy(new Error('That file is too large'));
          else parts.push(d);
        });
        r.on('end', () => {
          const data = Buffer.concat(parts);
          resolve({
            status: r.statusCode ?? 0,
            data,
            get body() {
              return data.toString('utf8');
            },
            headers: r.headers,
          });
        });
        r.on('error', reject);
      },
    );
    req.end(opts.body);
    req.on('error', (e) => reject(e.name === 'TimeoutError' || e.name === 'AbortError' ? new Error(`${host} took too long to answer`) : e));
  });
  if (res.status >= 300 && res.status < 400 && res.headers.location && opts.follow !== false) {
    if (hops >= 6) throw new Error('That address redirects too many times');
    const next = new URL(res.headers.location, url);
    // Keys are for the host they were meant for.
    const headers = next.host === url.host ? opts.headers : opts.headers?.Accept ? { Accept: opts.headers.Accept } : undefined;
    return fetchPublic(next.href, { ...opts, headers }, hops + 1);
  }
  return res;
}
