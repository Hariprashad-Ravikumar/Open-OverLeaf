import { fromBlob, listZip, type Source } from '../../../shared/zip';

export interface Dropped {
  files: { name: string; data: Source }[];
  refused: { name: string; why: string }[];
}

const isZip = (name: string) => /\.zip$/i.test(name);
const MOST = 2000;

export const chosen = (list: FileList | File[]): Dropped => ({ files: [...list].map((f) => ({ name: f.name, data: fromBlob(f) })), refused: [] });

/** The files of a drop, and the zips inside any folder in it. The browser forgets a drop as soon as its event ends, so the first step doesn't wait. */
export async function filesOf(dt: DataTransfer): Promise<Dropped> {
  const entries = [...(dt.items ?? [])].filter((i) => i.kind === 'file').map((i) => i.webkitGetAsEntry?.() ?? null);
  const plain = [...(dt.files ?? [])];
  if (!entries.some((e) => e?.isDirectory)) if (plain.length || !entries.length) return chosen(plain);
  const out: Dropped = { files: [], refused: [] };
  const take = (e: FileSystemEntry) =>
    new Promise<void>((resolve, reject) => (e as FileSystemFileEntry).file((f) => (out.files.push({ name: e.name, data: fromBlob(f) }), resolve()), reject));
  const visit = async (dir: FileSystemDirectoryEntry, depth: number): Promise<void> => {
    const reader = dir.createReader();
    for (;;) {
      const some = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!some.length) return;
      for (const e of some) {
        if (out.files.length >= MOST) return;
        if (e.isDirectory && depth < 4) await visit(e as FileSystemDirectoryEntry, depth + 1);
        else if (e.isFile && isZip(e.name)) await take(e);
      }
    }
  };
  for (const e of entries) {
    if (!e) continue;
    if (e.isFile) {
      await take(e);
      continue;
    }
    const before = out.files.length;
    await visit(e as FileSystemDirectoryEntry, 0);
    if (out.files.length === before) out.refused.push({ name: e.name, why: 'There is no .zip in this folder. Zip the project and drop that file.' });
  }
  return out;
}

/** Whether a drop is more than one project, so that opening it right away would make no sense. */
export async function isMany(d: Dropped): Promise<boolean> {
  if (d.refused.length || d.files.length !== 1) return true;
  if (!isZip(d.files[0].name)) return false;
  const list = await listZip(d.files[0].data).catch(() => []);
  return list.some((e) => isZip(e.name)) && !list.some((e) => /\.(tex|ltx)$/i.test(e.name));
}
