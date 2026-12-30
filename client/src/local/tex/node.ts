import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'fflate';
import { Engine, type Factory, type Files, type Program } from './engine';
import { openFormat, openPack } from './packs';

/** The browser's TeX, run by Node from a folder that browser/pack.mjs wrote. For building the format and for tests. */
export async function nodeEngine(dir: string): Promise<Engine> {
  const g = globalThis as Record<string, unknown>;
  // The programs are built for a web worker and look for one.
  g.self ??= { location: { href: pathToFileURL(dir).href } };
  g.importScripts ??= () => {};
  const programs = new Map<Program, { make: Factory; wasm: WebAssembly.Module }>();
  const packs = new Map<string, Files>();
  const format = path.join(dir, 'pdflatex.fmt.pack');
  return new Engine({
    index: JSON.parse(new TextDecoder().decode(gunzipSync(fs.readFileSync(path.join(dir, 'index.pack'))))),
    format: fs.existsSync(format) ? openFormat(fs.readFileSync(format)) : new Uint8Array(),
    async program(name) {
      const known = programs.get(name);
      if (known) return known;
      const { default: make } = await import(/* @vite-ignore */ pathToFileURL(path.join(dir, `${name}.mjs`)).href);
      const p = { make: make as Factory, wasm: new WebAssembly.Module(fs.readFileSync(path.join(dir, `${name}.wasm`))) };
      programs.set(name, p);
      return p;
    },
    pack(name) {
      let p = packs.get(name);
      if (!p) packs.set(name, (p = openPack(fs.readFileSync(path.join(dir, 'packs', `${name}.pack`)))));
      return p;
    },
  });
}
