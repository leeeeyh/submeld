// Keep the current download separate from the management snapshot and rollback history.
// Triggers update this projection in the same transaction as every source record change.
export function profileDownloads(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS profile_downloads (
      id TEXT PRIMARY KEY,
      token TEXT,
      revision INTEGER NOT NULL,
      config TEXT NOT NULL,
      snapshot TEXT,
      created_at TEXT NOT NULL,
      changed_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS profile_downloads_token ON profile_downloads(token);
    CREATE VIEW IF NOT EXISTS profile_download_projection AS
    SELECT item.id, json_extract(item.config, '$.token') AS token,
      item.revision, item.config,
      CASE WHEN version.value IS NULL THEN NULL ELSE json_object(
        'active', json_extract(item.snapshot, '$.active'),
        'versions', json_array(json_object(
          'id', json_extract(version.value, '$.id'),
          'config', json_extract(version.value, '$.config'),
          'artifact', json_extract(version.value, '$.artifact'),
          'dataset', json_extract(version.value, '$.dataset'),
          'conversionNodes', json_extract(version.value, '$.conversionNodes'),
          'preview', json_object('total', json_extract(version.value, '$.preview.total'))
        ))
      ) END AS snapshot,
      item.created_at, item.changed_at
    FROM items AS item
    LEFT JOIN json_each(item.snapshot, '$.versions') AS version
      ON json_extract(version.value, '$.id') = json_extract(item.snapshot, '$.active')
    WHERE item.kind = 'profile';
    CREATE TRIGGER IF NOT EXISTS profile_download_insert AFTER INSERT ON items
    WHEN NEW.kind = 'profile' BEGIN
      INSERT OR REPLACE INTO profile_downloads
        SELECT * FROM profile_download_projection WHERE id = NEW.id;
    END;
    CREATE TRIGGER IF NOT EXISTS profile_download_update AFTER UPDATE ON items
    WHEN NEW.kind = 'profile' OR OLD.kind = 'profile' BEGIN
      DELETE FROM profile_downloads WHERE id = OLD.id;
      INSERT INTO profile_downloads
        SELECT * FROM profile_download_projection WHERE id = NEW.id;
    END;
    CREATE TRIGGER IF NOT EXISTS profile_download_delete AFTER DELETE ON items
    WHEN OLD.kind = 'profile' BEGIN
      DELETE FROM profile_downloads WHERE id = OLD.id;
    END;
    INSERT INTO profile_downloads
      SELECT * FROM profile_download_projection
      WHERE NOT EXISTS (SELECT 1 FROM profile_downloads WHERE id = profile_download_projection.id);
  `);
  return {
    byId: db.prepare('SELECT * FROM profile_downloads WHERE id = ?'),
    byToken: db.prepare(
      'SELECT * FROM profile_downloads WHERE token = ? ORDER BY created_at, id LIMIT 1',
    ),
  };
}
