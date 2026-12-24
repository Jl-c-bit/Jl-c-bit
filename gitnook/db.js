import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

export const token = (n = 24) => randomBytes(n).toString('hex');
export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const kdf = promisify(scrypt);
export async function hashPassword(pw) {
  const salt = token(16);
  return `${salt}:${(await kdf(pw, salt, 64)).toString('hex')}`;
}
const DUMMY = `${'0'.repeat(32)}:${'0'.repeat(128)}`;
// Does the same work for an unknown user, so timing doesn't reveal who exists.
export async function checkPassword(pw, stored) {
  const [salt, hash] = (stored ?? DUMMY).split(':');
  return timingSafeEqual(await kdf(pw, salt, 64), Buffer.from(hash, 'hex')) && !!stored;
}

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password TEXT NOT NULL, admin INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS invites (hash TEXT PRIMARY KEY, admin INTEGER NOT NULL DEFAULT 0, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tokens (id INTEGER PRIMARY KEY, hash TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, label TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS repos (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER NOT NULL REFERENCES users,
      name TEXT NOT NULL COLLATE NOCASE, description TEXT NOT NULL DEFAULT '', private INTEGER NOT NULL,
      created INTEGER NOT NULL, UNIQUE (owner_id, name));
    CREATE TABLE IF NOT EXISTS members (repo_id INTEGER NOT NULL REFERENCES repos ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, PRIMARY KEY (repo_id, user_id));
    -- Issues and pull requests share one number sequence. Pull requests have a head branch.
    CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, repo_id INTEGER NOT NULL REFERENCES repos ON DELETE CASCADE,
      number INTEGER NOT NULL, user_id INTEGER NOT NULL REFERENCES users, title TEXT NOT NULL, body TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'open', base TEXT, head TEXT, base_sha TEXT, head_sha TEXT,
      created INTEGER NOT NULL, UNIQUE (repo_id, number));
    CREATE TABLE IF NOT EXISTS comments (id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users, body TEXT NOT NULL, created INTEGER NOT NULL);
  `);
  const cache = new Map();
  const st = (sql) => cache.get(sql) ?? cache.set(sql, db.prepare(sql)).get(sql);
  return {
    get: (sql, ...a) => st(sql).get(...a),
    all: (sql, ...a) => st(sql).all(...a),
    run: (sql, ...a) => st(sql).run(...a),
    close: () => db.close(),
  };
}
