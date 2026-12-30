import fs from 'node:fs';
import path from 'node:path';
import { hidePdfAuthor } from '../../shared/blind.js';
import { anonymousReport, packFiles, type AnonymousReport } from '../../shared/report.js';
import { compile, outputBase, servedDir, type Engine } from './compile.js';
import type { Config } from './config.js';
import { rmrf, writeFileAtomic } from './fsutil.js';
import { resolveInside } from './paths.js';
import { lookInside } from './pdfinfo.js';
import type { Workspace } from './service.js';

export const anonymousDir = (config: Config, projectId: string) => path.join(config.dataDir, 'builds', `${projectId}-anonymous`);

interface Made {
  /** The check it was made from. A new check means a new copy. */
  of: unknown;
  report: AnonymousReport;
  file: string | null;
}

/** The paper without its authors, compiled as reviewers will get it. */
export class AnonymousCopies {
  private made = new Map<string, Made>();
  private running = new Map<string, Promise<Made>>();

  constructor(
    private config: Config,
    private core: Workspace,
  ) {}

  /** Two people who ask at once get the same copy. */
  async make(projectId: string): Promise<Made> {
    const checked = await this.core.submission(projectId);
    const known = this.made.get(projectId);
    if (known?.of === checked && (!known.file || fs.existsSync(known.file))) return known;
    const running = this.running.get(projectId);
    if (running) return running.then(() => this.make(projectId));
    const mine = this.build(projectId, checked).finally(() => this.running.delete(projectId));
    this.running.set(projectId, mine);
    return mine;
  }

  private async build(projectId: string, checked: Awaited<ReturnType<Workspace['submission']>>): Promise<Made> {
    const project = this.core.project(projectId);
    const root = anonymousDir(this.config, projectId);
    const [src, out, file] = [path.join(root, 'src'), path.join(root, 'out'), path.join(root, 'anonymous.pdf')];
    rmrf(root);
    try {
      const files = packFiles(checked.report, project.main_file, checked.bbl, (rel) => fs.readFileSync(resolveInside(this.core.dir(projectId), rel)), {
        blind: true,
      });
      for (const [rel, data] of Object.entries(files)) writeFileAtomic(resolveInside(src, rel), Buffer.from(data));
      const opts = {
        projectDir: src,
        buildDir: out,
        mainFile: project.main_file,
        engine: project.compiler as Engine,
        timeoutSec: this.config.compileTimeout,
        shellEscape: false,
        once: true,
        allowUnsandboxedLua: this.config.singleUser || this.config.sandbox === 'off',
      };
      const r = await this.core.compileSlot((signal) => compile(opts, signal), projectId);
      const base = outputBase(project.main_file);
      if (r.pdf) {
        const pdf = fs.readFileSync(path.join(servedDir(out), `${base}.pdf`));
        writeFileAtomic(file, Buffer.from(hidePdfAuthor(pdf) ?? pdf));
      }
      const toc = path.join(out, `${base}.toc`);
      const report = anonymousReport(
        checked.report,
        {
          ...r,
          toc: fs.existsSync(toc) ? fs.readFileSync(toc, 'utf8').slice(0, 200_000) : '',
          texts: r.pages ? (await lookInside(out, `${base}.pdf`)).texts : undefined,
        },
        this.core.writers(projectId),
      );
      const made = { of: checked, report, file: r.pdf ? file : null };
      this.made.set(projectId, made);
      return made;
    } finally {
      rmrf(src);
      rmrf(out);
    }
  }
}
