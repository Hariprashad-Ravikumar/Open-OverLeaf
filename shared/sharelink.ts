import { b64, unb64 } from './room.js';
import { isRoom } from './relay.js';

/** 32 bytes, written in the only way there is. The last letter could otherwise be another one and mean the same. */
const KEY = '[\\w-]{42}[AEIMQUYcgkosw048]';
const SECRET = new RegExp(`^(w\\.${KEY}\\.${KEY}|r\\.${KEY})$`);

/**
 * The link to a shared project: #/shared/<room>/<secret>/<address of the relay, base64url>. Everything stands after the #,
 * which a browser sends to nobody.
 */
export interface SharedLink {
  room: string;
  secret: string;
  address: string;
}

const OWN = /^(localhost|127\.0\.0\.1|\[::1\]|[\w-]+\.localhost)$/i;

/** The address of a relay as it is kept, or an error that says what is wrong with it. */
export function relayAddress(input: unknown): string {
  const no = (why: string) => new Error(`${why} It looks like wss://papers.example.org.`);
  if (typeof input !== 'string' || !input.trim() || input.length > 500) throw no('Give the address of a relay.');
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    throw no('This is not the address of a relay.');
  }
  if (u.username || u.password) throw no('The address of a relay has no name or password in it.');
  if (u.protocol !== 'wss:' && !(u.protocol === 'ws:' && OWN.test(u.hostname))) throw no('The address of a relay has to start with wss://.');
  if (u.search || u.hash) throw no('The address of a relay ends after its path.');
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
}

/** The same for what someone typed, who may have copied the address of their server from the browser. */
export function typedAddress(input: string): string {
  const s = input.trim();
  return relayAddress(
    /^https:\/\//i.test(s)
      ? s.replace(/^https/i, 'wss')
      : /^http:\/\//i.test(s)
        ? s.replace(/^http/i, 'ws')
        : /^[\w.-]+(:\d+)?(\/|$)/.test(s)
          ? `wss://${s}`
          : s,
  );
}

export const relayHost = (address: string) => new URL(address).host;
export const roomAddress = (address: string, room: string) => `${relayAddress(address)}/relay/v1/${room}`;

export const linkPath = ({ room, secret, address }: SharedLink) => `/shared/${room}/${secret}/${b64(new TextEncoder().encode(address))}`;

/** Null when the path is no such link. An incomplete one is an error that can be shown. */
export function readLink(path: string): SharedLink | null {
  const m = /^\/shared(?:\/|$)([^/]*)\/?([^/]*)\/?([^/?]*)$/.exec(path);
  if (!m) return null;
  const broken = new Error('This link is not complete. Ask for it again.');
  const [, room, secret, at] = m;
  if (!isRoom(room) || !SECRET.test(secret) || !at) throw broken;
  let address: string;
  try {
    address = new TextDecoder('utf-8', { fatal: true }).decode(unb64(at));
  } catch {
    throw broken;
  }
  return { room, secret, address: relayAddress(address) };
}
