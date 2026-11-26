import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { AppError } from '../domain/errors.mjs';
import { profileDownloads } from './profile-downloads.mjs';

export function newToken() {
  return randomBytes(32).toString('base64url');
}

export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      config TEXT NOT NULL,
      snapshot TEXT,
      created_at TEXT NOT NULL,
      changed_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS items_kind ON items(kind, created_at);
    CREATE TABLE IF NOT EXISTS history (
      id INTEGER PRIMARY KEY,
      entry TEXT NOT NULL
    );
  `);

  const downloads = profileDownloads(db);
  const exists = db.prepare('SELECT 1 FROM items WHERE kind = ? AND id = ?');
  const all = db.prepare('SELECT * FROM items WHERE kind = ? ORDER BY created_at, id');
  const one = db.prepare('SELECT * FROM items WHERE kind = ? AND id = ?');
  const insert = db.prepare(
    'INSERT INTO items (id, kind, config, created_at, changed_at) VALUES (?, ?, ?, ?, ?)',
  );
  const update = db.prepare(`
    UPDATE items SET config = ?, snapshot = ?, changed_at = ?, revision = revision + 1
    WHERE kind = ? AND id = ? AND revision = ?
  `);
  const remove = db.prepare('DELETE FROM items WHERE kind = ? AND id = ?');
  const setSnapshot = db.prepare(
    'UPDATE items SET snapshot = ? WHERE kind = ? AND id = ? AND revision = ?',
  );
  const restore = db.prepare(`
    INSERT INTO items (id, kind, revision, config, snapshot, created_at, changed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const clearKind = db.prepare('DELETE FROM items WHERE kind = ?');
  let restoredRevision = Date.now();
  let observer;

  function read(row) {
    return (
      row && {
        id: row.id,
        revision: row.revision,
        createdAt: row.created_at,
        changedAt: row.changed_at,
        config: JSON.parse(row.config),
        snapshot: row.snapshot ? JSON.parse(row.snapshot) : null,
      }
    );
  }

  function list(kind) {
    return all.all(kind).map(read);
  }

  function get(kind, id) {
    const record = read(one.get(kind, id));
    if (!record) throw new AppError('找不到这条记录', 404);
    return record;
  }

  function create(kind, config, id = randomUUID()) {
    const now = new Date().toISOString();
    insert.run(id, kind, JSON.stringify(config), now, now);
    return get(kind, id);
  }

  function restoreRecord(kind, record) {
    const revision = Math.max(Date.now(), record.revision + 1 || 1, restoredRevision + 1);
    restoredRevision = revision;
    restore.run(
      record.id,
      kind,
      revision,
      JSON.stringify(record.config),
      record.snapshot == null ? null : JSON.stringify(record.snapshot),
      record.createdAt,
      record.changedAt,
    );
    return get(kind, record.id);
  }

  function edit(kind, existing, config, { reset = false } = {}) {
    const snapshot = reset ? null : existing.snapshot;
    const changes = update.run(
      JSON.stringify(config),
      snapshot && JSON.stringify(snapshot),
      new Date().toISOString(),
      kind,
      existing.id,
      existing.revision,
    ).changes;
    if (!changes) throw new AppError('记录已修改，请重新加载', 409);
    return get(kind, existing.id);
  }

  function saveSnapshot(kind, record, snapshot) {
    return Boolean(
      setSnapshot.run(JSON.stringify(snapshot), kind, record.id, record.revision).changes,
    );
  }

  function record(entry) {
    const event = { ...entry, at: new Date().toISOString() };
    db.prepare('INSERT INTO history (entry) VALUES (?)').run(JSON.stringify(event));
    db.exec('DELETE FROM history WHERE id <= (SELECT MAX(id) - 250 FROM history)');
    if (observer)
      void Promise.resolve()
        .then(() => observer(event))
        .catch(() => {});
  }

  function recent() {
    return db
      .prepare('SELECT entry FROM history ORDER BY id DESC LIMIT 50')
      .all()
      .map(({ entry }) => JSON.parse(entry));
  }

  function transaction(action) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  if (!list('profile').length) {
    create(
      'profile',
      {
        name: '我的 Clash 订阅',
        target: 'mihomo',
        preset: 'smart',
        sources: null,
        pipeline: [],
        regions: true,
        token: newToken(),
      },
      'default',
    );
  }

  return {
    list,
    get,
    exists: (kind, id) => Boolean(exists.get(kind, id)),
    profileByToken: (token) => read(downloads.byToken.get(token)),
    profileForDownload(id) {
      const value = read(downloads.byId.get(id));
      if (!value) throw new AppError('找不到这条记录', 404);
      return value;
    },
    create,
    restoreRecord,
    clearKinds: (kinds) => kinds.forEach((kind) => clearKind.run(kind)),
    edit,
    remove: (kind, id) => Boolean(remove.run(kind, id).changes),
    saveSnapshot,
    record,
    observe: (listener) => {
      observer = listener;
    },
    recent,
    transaction,
    close: () => db.close(),
  };
}
