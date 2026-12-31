import fs from 'node:fs';
import path from 'node:path';

/** What the app remembers between two starts. The papers and everything about them are in the data folder. */
export interface Settings {
  /** The folder with the projects, when it isn't the app's own. */
  dataDir?: string;
  /** A copy of a project that git made remembers the server's address, so the server takes the same port again when it can. */
  port?: number;
  bounds?: { x: number; y: number; width: number; height: number };
  maximized?: boolean;
  /** Look for a newer version once a day. */
  lookForNew?: boolean;
  lookedAt?: number;
  newest?: string;
}

export class SettingsFile {
  readonly now: Settings;

  constructor(private file: string) {
    try {
      this.now = JSON.parse(fs.readFileSync(file, 'utf8')) as Settings;
    } catch {
      this.now = {};
    }
  }

  save(change: Settings) {
    Object.assign(this.now, change);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.now, null, 2));
      fs.renameSync(`${this.file}.tmp`, this.file);
    } catch (e) {
      // The app works without it. It only forgets where its window was.
      console.error('[settings]', (e as Error).message);
    }
  }
}
