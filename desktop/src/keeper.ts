import { app, MessageChannelMain, utilityProcess, type UtilityProcess } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Line, type Server } from './line.js';
import type { FromServer, ToServer } from './server.js';

const LOG_LIMIT = 5_000_000;

/** Starts the server, has the lines to it, and says when it ends by itself. */
export class Keeper implements Server {
  private child: UtilityProcess | null = null;
  readonly log = path.join(app.getPath('logs'), 'server.log');
  port = 0;
  key = '';
  newer: string | null = null;
  private up = false;
  private waiting: (() => void)[] = [];
  private lines = new Set<Line>();

  constructor(
    private script: string,
    private onCrash: () => void,
  ) {}

  get running() {
    return this.up;
  }

  /** Settles once the server runs. */
  async whenUp(): Promise<void> {
    while (!this.up) await new Promise<void>((r) => this.waiting.push(r));
  }

  /** A connection to the server that is running now, and to nobody else. */
  line(): Line {
    if (!this.up || !this.child) throw new Error('The server is not running');
    const { port1, port2 } = new MessageChannelMain();
    this.child.postMessage({ line: true } satisfies ToServer, [port2]);
    const line = new Line(port1);
    this.lines.add(line);
    return line.once('close', () => this.lines.delete(line));
  }

  /** Where git and assistants on this computer find the server. The windows don't use it. */
  get address() {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(dataDir: string, port: number, env: Record<string, string>): Promise<void> {
    // A key is good for one start, so nobody can use one that an earlier server had.
    this.key = crypto.randomBytes(32).toString('base64url');
    fs.mkdirSync(path.dirname(this.log), { recursive: true });
    if ((fs.statSync(this.log, { throwIfNoEntry: false })?.size ?? 0) > LOG_LIMIT) fs.renameSync(this.log, `${this.log}.old`);
    const log = fs.createWriteStream(this.log, { flags: 'a' });
    log.on('error', () => {});
    log.write(`\n${new Date().toISOString()} Open-OverLeaf ${app.getVersion()} starts\n`);

    const child = utilityProcess.fork(this.script, [], { env, stdio: 'pipe', serviceName: 'Open-OverLeaf server', cwd: app.getPath('userData') });
    child.stdout?.pipe(log, { end: false });
    child.stderr?.pipe(log, { end: false });
    this.child = child;
    let ready = false;
    try {
      this.port = await new Promise<number>((resolve, reject) => {
        child.on('message', (said: FromServer) => ('port' in said ? resolve(said.port) : reject(new Error(said.failed))));
        child.once('exit', (code) => reject(new Error(`It ended with the code ${code}.`)));
        this.tell({ begin: { dataDir, key: this.key, port } });
      });
      ready = true;
      this.tell({ newer: this.newer });
      this.up = true;
      for (const go of this.waiting.splice(0)) go();
    } finally {
      child.once('exit', (code) => {
        log.end(`${new Date().toISOString()} The server ended with the code ${code}\n`);
        if (this.child !== child) return;
        this.child = null;
        this.key = '';
        this.up = false;
        for (const line of this.lines) line.destroy(new Error('The server has ended'));
        if (ready) this.onCrash();
      });
      if (!ready) {
        this.child = null;
        child.kill();
      }
    }
  }

  tell(what: ToServer) {
    this.child?.postMessage(what);
  }

  knowNewer(version: string | null) {
    this.newer = version;
    this.tell({ newer: version });
  }

  /** Lets the server save everything. After ten seconds it is ended. */
  async stop(): Promise<void> {
    const child = this.child;
    this.child = null;
    if (!child?.pid) return;
    await new Promise<void>((done) => {
      const late = setTimeout(() => (child.kill(), done()), 10_000);
      child.once('exit', () => (clearTimeout(late), done()));
      child.postMessage({ stop: true } satisfies ToServer);
    });
  }

  /** For the smoke test: the server ends without a word. */
  crash() {
    this.child?.kill();
  }
}
