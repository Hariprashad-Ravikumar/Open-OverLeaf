import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';

export type Role = 'owner' | 'editor' | 'reviewer' | 'viewer';

export interface UserRow {
  id: string;
  username: string;
  name: string;
  email: string;
  password_hash: string;
  is_admin: number;
  created_at: number;
  github_token: string | null;
  zotero_key: string | null;
  github_login: string | null;
  /** Came in through a link without an account. Has no password and reaches only the projects of links they used. */
  guest: number;
}

export interface ProjectRow {
  id: string;
  name: string;
  owner_id: string;
  created_at: number;
  updated_at: number;
  main_file: string;
  compiler: string;
  trashed: number;
  remote_url: string | null;
  remote_branch: string | null;
  last_sync_at: number | null;
  auto_sync: number;
  /** Everyone's edits become suggestions, not only reviewers'. */
  track_all: number;
  spelling: string | null;
  /** Folder under the server's sync folder, when folder sync is on. */
  sync_folder: string | null;
  /** How many words the paper should have, or may have at most. */
  word_goal: number | null;
  word_goal_kind: string | null;
  /** Somebody beside the owner could write or suggest in it at some time, or it is a copy of a project like that. */
  was_shared: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  github_token TEXT,
  github_login TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  main_file TEXT NOT NULL DEFAULT 'main.tex',
  compiler TEXT NOT NULL DEFAULT 'pdflatex',
  trashed INTEGER NOT NULL DEFAULT 0,
  remote_url TEXT,
  remote_branch TEXT,
  last_sync_at INTEGER,
  auto_sync INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS members (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  PRIMARY KEY (project_id, user_id)
);
CREATE TABLE IF NOT EXISTS share_links (
  token TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL,
  file TEXT NOT NULL,
  anchor TEXT NOT NULL,
  quote TEXT NOT NULL DEFAULT '',
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS comments_project ON comments(project_id, thread_id);
CREATE TABLE IF NOT EXISTS chat (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_project ON chat(project_id, created_at);
CREATE TABLE IF NOT EXISTS tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used INTEGER
);
CREATE TABLE IF NOT EXISTS version_names (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  sha TEXT NOT NULL,
  name TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, sha)
);
CREATE TABLE IF NOT EXISTS ref_sources (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  file TEXT NOT NULL,
  config TEXT NOT NULL,
  last_at INTEGER,
  last_error TEXT,
  count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS library (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  authors TEXT NOT NULL,
  year TEXT NOT NULL,
  venue TEXT NOT NULL,
  hay TEXT NOT NULL,
  marks TEXT NOT NULL,
  bibtex TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS library_user ON library(user_id, created_at);
CREATE TABLE IF NOT EXISTS file_sources (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  kind TEXT NOT NULL,
  config TEXT NOT NULL,
  last_at INTEGER,
  last_error TEXT,
  UNIQUE (project_id, path)
);
-- A linked file belongs to the project. When the account of whoever linked it goes, the owner of the project has it.
CREATE TRIGGER IF NOT EXISTS keep_file_links BEFORE DELETE ON users BEGIN
  UPDATE file_sources SET user_id = (SELECT owner_id FROM projects WHERE id = project_id) WHERE user_id = OLD.id;
END;
CREATE TABLE IF NOT EXISTS reply_points (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ord INTEGER NOT NULL,
  reviewer TEXT NOT NULL,
  part TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  answer TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'todo',
  links TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  by_name TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS reply_project ON reply_points(project_id, ord);
CREATE TABLE IF NOT EXISTS project_tags (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY (user_id, project_id, tag)
);
CREATE TABLE IF NOT EXISTS access_requests (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, user_id)
);
CREATE TABLE IF NOT EXISTS waiting (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  who TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file TEXT,
  thread_id TEXT,
  comment_id TEXT,
  text TEXT NOT NULL DEFAULT '',
  role TEXT,
  count INTEGER NOT NULL DEFAULT 1,
  at INTEGER NOT NULL,
  seen INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS waiting_user ON waiting(user_id, at);
CREATE INDEX IF NOT EXISTS waiting_project ON waiting(project_id, kind);
CREATE TABLE IF NOT EXISTS finished (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  remarks INTEGER NOT NULL DEFAULT 0,
  body TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (project_id, user_id)
);
CREATE TABLE IF NOT EXISTS decided (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  who TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file TEXT NOT NULL,
  inserted TEXT NOT NULL,
  deleted TEXT NOT NULL,
  accepted INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (project_id, id)
);
CREATE INDEX IF NOT EXISTS decided_user ON decided(project_id, user_id, at);
CREATE TABLE IF NOT EXISTS deleted_comments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  who TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  quote TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS deleted_comments_user ON deleted_comments(project_id, user_id, at);
CREATE TABLE IF NOT EXISTS device_links (
  hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  until INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS archived (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, project_id)
);
CREATE TABLE IF NOT EXISTS project_facts (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  words INTEGER,
  pages INTEGER,
  state TEXT,
  errors INTEGER NOT NULL DEFAULT 0,
  compiled_at INTEGER
);
CREATE TABLE IF NOT EXISTS open_suggestions (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  file TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (project_id, file)
);
CREATE TABLE IF NOT EXISTS visits (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  PRIMARY KEY (user_id, project_id)
);
-- A token for each git host besides GitHub, whose own is with the user. Sealed, like that one.
CREATE TABLE IF NOT EXISTS git_hosts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  origin TEXT NOT NULL,
  kind TEXT NOT NULL,
  login TEXT NOT NULL,
  token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, origin)
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export type DB = DatabaseSync;

/**
 * Marks a data folder as in use for as long as this server runs, even when it ends without a word. Two servers on one folder
 * would write over each other. The desktop app takes any free port, so unlike two servers on the same port they would not
 * notice. The app never shares a folder. Servers without the app go on as they always did.
 */
export function holdFolder(dataDir: string, app: boolean): () => void {
  fs.mkdirSync(dataDir, { recursive: true });
  const held: DatabaseSync[] = [];
  const letGo = () => held.splice(0).forEach((db) => db.close());
  /** Whether nobody else has this mark. The system takes it away when its program ends, however that happens. */
  const hold = (name: string): boolean => {
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(path.join(dataDir, name));
      db.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE');
      held.push(db);
      return true;
    } catch (e) {
      db?.close();
      // Some shared disks have no locks. That is no sign of another server.
      return !/locked|busy/i.test((e as Error).message);
    }
  };
  const alone = hold('in-use.db');
  const mine = held.length;
  const noApp = app || fs.existsSync(path.join(dataDir, 'in-app.db')) ? hold('in-app.db') : true;
  // Another server without the app may look at the same mark.
  if (!app) held.splice(mine).forEach((db) => db.close());
  if (noApp && (alone || !app)) return letGo;
  letGo();
  throw new Error(`The folder ${dataDir} is already open in another Open-OverLeaf. Close that one first.`);
}

export function openDb(dataDir: string): DB {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'ool.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

/** Columns added after 0.1.0. Each is added once; the data already there is untouched. */
const ADDED_COLUMNS: [table: string, column: string, type: string][] = [
  ['projects', 'track_all', 'INTEGER NOT NULL DEFAULT 0'],
  ['projects', 'sync_folder', 'TEXT'],
  ['users', 'guest', 'INTEGER NOT NULL DEFAULT 0'],
  ['share_links', 'guests', 'INTEGER NOT NULL DEFAULT 0'],
  // The link a guest came through. Their access ends with it.
  ['members', 'link', 'TEXT'],
  // Given out when someone first needs one. See colors.ts.
  ['members', 'color', 'TEXT'],
  // Sealed, like the GitHub token.
  ['users', 'zotero_key', 'TEXT'],
  // When a point was deleted. It can be brought back for a while.
  ['reply_points', 'gone', 'INTEGER'],
  // The name and the contents of the zip it came from.
  ['projects', 'print', 'TEXT'],
  // The language of the spelling check, or off. Empty goes by the document.
  ['projects', 'spelling', 'TEXT'],
  ['projects', 'word_goal', 'INTEGER'],
  ['projects', 'word_goal_kind', 'TEXT'],
  // Set for the remarks in the example paper, which nobody here wrote.
  ['comments', 'author', 'TEXT'],
  // What stood at its place when a comment was made on the page.
  ['comments', 'source', 'TEXT'],
  // The point that someone chose on a figure, counted from the caption.
  ['comments', 'spot', 'TEXT'],
  // The last words of someone who has read the paper. They are no comment that waits for something.
  ['comments', 'closing', 'INTEGER'],
  // The version that someone had read.
  ['finished', 'version', 'TEXT'],
  // When a thread was resolved, and by whom.
  ['comments', 'resolved_at', 'INTEGER'],
  ['comments', 'resolved_by', 'TEXT'],
  ['comments', 'edited_at', 'INTEGER'],
  ['projects', 'was_shared', 'INTEGER NOT NULL DEFAULT 0'],
];

/** People come into a project in several ways, and leave again. This way none of them is forgotten. */
const WAS_SHARED = ['INSERT', 'UPDATE OF role']
  .map(
    (when, i) => `CREATE TRIGGER IF NOT EXISTS members_shared_${i} AFTER ${when} ON members WHEN NEW.role IN ('editor', 'reviewer')
      BEGIN UPDATE projects SET was_shared = 1 WHERE id = NEW.project_id AND was_shared = 0; END;`,
  )
  .join('\n');

function migrate(db: DB) {
  for (const [table, column, type] of ADDED_COLUMNS) {
    const have = db.prepare(`PRAGMA table_info(${table})`).all() as unknown as { name: string }[];
    if (!have.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
  db.exec(WAS_SHARED);
  db.exec("UPDATE projects SET was_shared = 1 WHERE was_shared = 0 AND id IN (SELECT project_id FROM members WHERE role IN ('editor', 'reviewer'))");
}

export function getSetting(db: DB, key: string): string | undefined {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value;
}

export function setSetting(db: DB, key: string, value: string): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}
