/**
 * What goes between the people of a shared project, and how it is closed and signed. Runs unchanged in browsers, Node 22 and Cloudflare Workers, because all three have WebCrypto.
 *
 * A room is known by its public key (Ed25519). The relay never sees a key that opens anything:
 *   edit link  #/shared/<room>/w.<content key>.<signing seed>
 *   read link  #/shared/<room>/r.<content key>
 * What stands after the # is not sent to any server.
 */
const subtle = crypto.subtle;
type Bytes = Uint8Array<ArrayBuffer>;

/** What a signed frame is for. The number is the first byte of a frame. */
export const Kind = {
  /** A change that is kept: [doc name, Yjs update]. */
  LOG: 1,
  /** One part of everything up to a number, which takes the place of the log up to there. */
  SNAPSHOT: 2,
  /** One part of a picture or another file that is no text. */
  BLOB: 3,
  /** Cursors and names. Sealed but not signed, so readers can be seen too. Never kept. */
  LIVE: 4,
} as const;
export type Kind = (typeof Kind)[keyof typeof Kind];

export interface RoomKeys {
  room: string;
  content: CryptoKey;
  /** Gives files that are no text their names, so that the relay can't tell whether two rooms hold the same one. */
  names: CryptoKey;
  /** Missing for someone who may only read. */
  sign?: CryptoKey;
  verify: CryptoKey;
  /** What everybody with a link shows the relay to be let in, and the public half of it, by which the relay knows them. */
  enter: CryptoKey;
  readers: string;
}

export const b64 = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
export function unb64(s: string): Bytes {
  if (!/^[\w-]*$/.test(s)) throw new Error('Not base64url');
  return Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
}

/** The fixed start of an Ed25519 key in PKCS #8. The 32 bytes of the seed follow. */
const PKCS8 = Uint8Array.from([0x30, 0x2e, 2, 1, 0, 0x30, 5, 6, 3, 0x2b, 0x65, 0x70, 4, 0x22, 4, 0x20]);
const join = (...parts: Uint8Array[]): Bytes => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

const utf8 = (s: string) => new TextEncoder().encode(s);

export interface RoomLinks {
  room: string;
  edit: string;
  read: string;
}

/** Makes a new room. Its two secrets are the last part of the two links. */
export async function newRoom(): Promise<RoomLinks> {
  const pair = (await subtle.generateKey('Ed25519', true, ['sign', 'verify'])) as CryptoKeyPair;
  const room = b64(new Uint8Array((await subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer));
  const seed = new Uint8Array((await subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer).slice(-32);
  const content = b64(crypto.getRandomValues(new Uint8Array(32)));
  return { room, edit: `w.${content}.${b64(seed)}`, read: `r.${content}` };
}

export async function openRoom(room: string, secret: string): Promise<RoomKeys> {
  const [what, content, seed] = secret.split('.');
  const raw = unb64(room);
  const key = unb64(content ?? '');
  if (raw.length !== 32 || key.length !== 32 || (what !== 'r' && what !== 'w')) throw new Error('This link is not complete. Ask for it again.');
  const enter = (await subtle.importKey(
    'pkcs8',
    join(PKCS8, new Uint8Array(await subtle.digest('SHA-256', join(utf8('open-overleaf readers'), key)))),
    'Ed25519',
    true,
    ['sign'],
  )) as CryptoKey;
  const keys: RoomKeys = {
    room,
    enter,
    readers: ((await subtle.exportKey('jwk', enter)) as JsonWebKey).x!,
    content: await subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt']),
    names: await subtle.importKey(
      'raw',
      await subtle.digest('SHA-256', join(utf8('open-overleaf file names'), key)),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    ),
    verify: await subtle.importKey('raw', raw, 'Ed25519', true, ['verify']),
  };
  if (what === 'w') {
    const s = unb64(seed ?? '');
    if (s.length !== 32) throw new Error('This link is not complete. Ask for it again.');
    keys.sign = await subtle.importKey('pkcs8', join(PKCS8, s), 'Ed25519', false, ['sign']);
    // A link put together from two others would make frames that everybody turns away.
    const probe = Uint8Array.of(1);
    if (!(await subtle.verify('Ed25519', keys.verify, await subtle.sign('Ed25519', keys.sign, probe), probe)))
      throw new Error('This link is not complete. Ask for it again.');
  }
  return keys;
}

/** The secret of the read link, from either of the two. */
export const readOnly = (secret: string) => `r.${secret.split('.')[1]}`;

/** What a file of the room is called on the relay. */
export const fileName = async (keys: RoomKeys, data: Uint8Array) => b64(new Uint8Array(await subtle.sign('HMAC', keys.names, data as Bytes)));

/**
 * Shows the relay that this person may write, or may read, without giving away more than that. A frame begins with a byte
 * from 1 to 4 and this with 255, so a relay can't get a frame signed by asking for a proof.
 */
const claim = (what: 'write' | 'read', room: string, nonce: string) => join(Uint8Array.of(255), utf8(`open-overleaf may ${what}\n${room}\n${nonce}`));
export async function prove(keys: RoomKeys, nonce: string, what: 'write' | 'read' = 'write'): Promise<string> {
  const key = what === 'write' ? keys.sign : keys.enter;
  if (!key) throw new Error('This link is for reading');
  return b64(new Uint8Array(await subtle.sign('Ed25519', key, claim(what, keys.room, nonce))));
}
/** `verify` is the key of the room for a proof about writing, and the key of its readers for one about reading. */
export async function proven(verify: CryptoKey, room: string, nonce: string, proof: string, what: 'write' | 'read' = 'write'): Promise<boolean> {
  return /^[\w-]{86}$/.test(proof) && subtle.verify('Ed25519', verify, unb64(proof), claim(what, room, nonce));
}

const SIG = 64;
const NONCE = 12;

/** frame = kind (1) | header length (2) | header | nonce (12) | sealed text | signature (64, not for LIVE) */
export async function seal(keys: RoomKeys, kind: Kind, header: Uint8Array, plain: Uint8Array): Promise<Bytes> {
  if (header.length > 0xffff) throw new Error('Header too long');
  const head = join(Uint8Array.of(kind, header.length >> 8, header.length & 255), header);
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE));
  const closed = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: head }, keys.content, plain as Bytes));
  const body = join(head, nonce, closed);
  if (kind === Kind.LIVE) return body;
  if (!keys.sign) throw new Error('This link is for reading');
  return join(body, new Uint8Array(await subtle.sign('Ed25519', keys.sign, body)));
}

export const kindOf = (frame: Uint8Array) => frame[0] as Kind;
/** The part of a frame that the relay reads too. It is signed, but anyone can read it. */
export const headerOf = (frame: Uint8Array) => frame.subarray(3, 3 + ((frame[1] << 8) | frame[2]));

/** Whether somebody with the edit link made this frame. The relay asks this as well, with nothing but the room's name. */
export async function signed(verify: CryptoKey, frame: Uint8Array): Promise<boolean> {
  const least = 3 + headerOf(frame).length + NONCE + 16 + SIG;
  if (kindOf(frame) === Kind.LIVE || frame.length < least) return false;
  return subtle.verify('Ed25519', verify, frame.slice(-SIG), frame.slice(0, -SIG));
}

/**
 * Points of the curve that are no key: a signature that anybody can make fits them. Written as y, without the sign, which is
 * the first bit of the last byte.
 */
const NO_KEYS = new Set([
  '0000000000000000000000000000000000000000000000000000000000000000',
  '0100000000000000000000000000000000000000000000000000000000000000',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
]);
/** Whether this is the name of a key, 32 bytes in the one way that base64url writes them. */
export function isKey(s: unknown): s is string {
  if (typeof s !== 'string' || !/^[\w-]{42}[AEIMQUYcgkosw048]$/.test(s)) return false;
  const y = unb64(s);
  y[31] &= 127;
  return !NO_KEYS.has(Array.from(y, (b) => b.toString(16).padStart(2, '0')).join(''));
}
export const roomKey = (room: string) => subtle.importKey('raw', unb64(room), 'Ed25519', true, ['verify']);

/**
 * Opens a frame of one of these kinds, or answers null when it is of another, is not from this room, was changed on the
 * way, or is not signed. Only LIVE frames never are, so whoever wants one has to say so.
 */
export async function open(keys: RoomKeys, frame: Uint8Array, ...kinds: Kind[]): Promise<Uint8Array | null> {
  if (frame.length < 3 + NONCE + 16 || !kinds.includes(kindOf(frame))) return null;
  const live = kindOf(frame) === Kind.LIVE;
  if (!live && !(await signed(keys.verify, frame))) return null;
  const at = 3 + headerOf(frame).length;
  const end = live ? frame.length : frame.length - SIG;
  try {
    return new Uint8Array(
      await subtle.decrypt(
        { name: 'AES-GCM', iv: frame.slice(at, at + NONCE), additionalData: frame.slice(0, at) },
        keys.content,
        frame.slice(at + NONCE, end),
      ),
    );
  } catch {
    return null;
  }
}
