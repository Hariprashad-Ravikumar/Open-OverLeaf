/** The browser's folder handles, over a real folder on this disk, with a disk that can be full, gone or closed. */
import fs from 'node:fs';
import path from 'node:path';

const no = (name: string) => new DOMException(name, name);
const known = (e: unknown) => {
  const code = (e as NodeJS.ErrnoException).code;
  if (code === 'ENOENT') return no('NotFoundError');
  if (code === 'ENOTDIR' || code === 'EISDIR') return no('TypeMismatchError');
  if (code === 'ENOTEMPTY') return no('InvalidModificationError');
  return e;
};
const guard = <T>(fn: () => T): T => {
  try {
    return fn();
  } catch (e) {
    throw known(e);
  }
};

export interface Disk {
  allowed: PermissionState;
  full: boolean;
  /** Called before each file is read, by its name. */
  reading: (name: string) => void;
  /** Called when a file is about to take the place of another. */
  closing: (name: string) => void;
}

class FileHandle {
  readonly kind = 'file';
  constructor(
    readonly at: string,
    readonly disk: Disk,
  ) {}
  get name() {
    return path.basename(this.at);
  }
  async getFile() {
    if (this.disk.allowed !== 'granted') throw no('NotAllowedError');
    const st = guard(() => fs.statSync(this.at));
    return {
      size: st.size,
      lastModified: Math.round(st.mtimeMs),
      arrayBuffer: async () => {
        this.disk.reading(this.name);
        const now = guard(() => fs.statSync(this.at));
        // A file that changed since getFile can't be read any more.
        if (now.mtimeMs !== st.mtimeMs || now.size !== st.size) throw no('NotReadableError');
        const b = fs.readFileSync(this.at);
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
      },
    };
  }
  async createWritable() {
    if (this.disk.allowed !== 'granted') throw no('NotAllowedError');
    const swap = `${this.at}.crswap`;
    guard(() => fs.writeFileSync(swap, ''));
    return {
      write: async (d: Uint8Array) => {
        if (this.disk.full) throw no('QuotaExceededError');
        fs.writeFileSync(swap, d);
      },
      close: async () => {
        this.disk.closing(this.name);
        guard(() => fs.renameSync(swap, this.at));
      },
      abort: async () => fs.rmSync(swap, { force: true }),
    };
  }
}

export class FolderHandle {
  readonly kind = 'directory';
  constructor(
    readonly at: string,
    readonly disk: Disk = { allowed: 'granted', full: false, reading: () => {}, closing: () => {} },
  ) {}
  get name() {
    return path.basename(this.at);
  }
  private open() {
    if (this.disk.allowed !== 'granted') throw no('NotAllowedError');
  }
  async *entries(): AsyncGenerator<[string, FileHandle | FolderHandle]> {
    this.open();
    for (const e of guard(() => fs.readdirSync(this.at, { withFileTypes: true }))) {
      await null;
      if (e.isDirectory()) yield [e.name, new FolderHandle(path.join(this.at, e.name), this.disk)];
      else if (e.isFile()) yield [e.name, new FileHandle(path.join(this.at, e.name), this.disk)];
    }
  }
  async getDirectoryHandle(name: string, { create = false } = {}) {
    this.open();
    const at = path.join(this.at, name);
    if (create && !fs.existsSync(at)) guard(() => fs.mkdirSync(at));
    if (!guard(() => fs.statSync(at)).isDirectory()) throw no('TypeMismatchError');
    return new FolderHandle(at, this.disk);
  }
  async getFileHandle(name: string, { create = false } = {}) {
    this.open();
    if (/[:*?"<>|]|[. ]$/.test(name)) throw new TypeError('Name is not allowed');
    const at = path.join(this.at, name);
    if (create && !fs.existsSync(at)) guard(() => fs.writeFileSync(at, ''));
    if (!guard(() => fs.statSync(at)).isFile()) throw no('TypeMismatchError');
    return new FileHandle(at, this.disk);
  }
  async removeEntry(name: string) {
    this.open();
    const at = path.join(this.at, name);
    guard(() => (fs.statSync(at).isDirectory() ? fs.rmdirSync(at) : fs.rmSync(at)));
  }
  async isSameEntry(other: FolderHandle) {
    return other.at === this.at;
  }
  async resolve(other: FolderHandle) {
    const rel = path.relative(this.at, other.at);
    return !rel ? [] : rel.startsWith('..') ? null : rel.split(path.sep);
  }
  async queryPermission() {
    return this.disk.allowed;
  }
  async requestPermission() {
    return (this.disk.allowed = 'granted');
  }
}
