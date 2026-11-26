import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { newToken, openStore } from '../src/storage/store.mjs';

const version = (id, text) => ({
  id,
  createdAt: new Date().toISOString(),
  config: { target: 'mihomo', preset: 'smart' },
  artifact: { text, type: 'text/yaml', filename: 'clash.yaml' },
  preview: { total: 1, nodeDetails: [{ name: 'Fixture' }] },
  rules: ['MATCH,DIRECT'],
});

test('download lookup reads only the indexed current publication while retaining management history', (t) => {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const token = newToken();
  let profile = store.create('profile', { name: 'Fixture', target: 'mihomo', token });
  const active = version('active', 'proxies: []');
  store.saveSnapshot('profile', profile, {
    active: active.id,
    versions: [
      active,
      ...Array.from({ length: 4 }, (_, i) => version('old-' + i, 'x'.repeat(256 * 1024))),
    ],
  });
  const other = store.create('profile', { name: 'Other', token: newToken() });
  store.saveSnapshot('profile', other, {
    active: 'unrelated',
    versions: [version('unrelated', 'y'.repeat(512 * 1024))],
  });
  const sizes = [];
  const parse = JSON.parse;
  JSON.parse = (text) => {
    sizes.push(Buffer.byteLength(text));
    return parse(text);
  };
  let downloaded;
  try {
    downloaded = store.profileByToken(token);
  } finally {
    JSON.parse = parse;
  }
  assert.ok(sizes.reduce((sum, n) => sum + n, 0) < 2048);
  assert.equal(downloaded.snapshot.versions.length, 1);
  assert.equal(downloaded.snapshot.versions[0].artifact.text, active.artifact.text);
  assert.deepEqual(downloaded.snapshot.versions[0].preview, { total: 1 });
  assert.equal(store.get('profile', profile.id).snapshot.versions.length, 5);
  assert.equal(store.profileByToken('missing'), undefined);
  profile = store.get('profile', profile.id);
  const oldToken = profile.config.token;
  const newValue = newToken();
  profile = store.edit('profile', profile, { ...profile.config, token: newValue });
  assert.equal(store.profileByToken(oldToken), undefined);
  assert.equal(store.profileByToken(newValue).id, profile.id);
  const changed = version('next', 'new content');
  store.saveSnapshot('profile', profile, { active: changed.id, versions: [changed, active] });
  assert.equal(
    store.profileForDownload(profile.id).snapshot.versions[0].artifact.text,
    'new content',
  );
  store.saveSnapshot('profile', profile, { active: active.id, versions: [changed, active] });
  assert.equal(
    store.profileByToken(newValue).snapshot.versions[0].artifact.text,
    active.artifact.text,
  );
  assert.throws(
    () =>
      store.transaction(() => {
        store.edit('profile', profile, { ...profile.config, token: 'rolled-back' });
        throw new Error('Fixture rollback');
      }),
    /Fixture rollback/,
  );
  assert.equal(store.profileByToken('rolled-back'), undefined);
  assert.equal(store.profileByToken(newValue).id, profile.id);
  const saved = store.get('profile', profile.id);
  store.remove('profile', profile.id);
  assert.equal(store.profileByToken(newValue), undefined);
  assert.equal(store.exists('profile', profile.id), false);
  store.restoreRecord('profile', saved);
  assert.equal(store.profileByToken(newValue).snapshot.versions[0].id, active.id);
  store.clearKinds(['profile']);
  assert.equal(store.profileByToken(newValue), undefined);
});

test('existing databases are backfilled without discarding rollback history', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'submeld-projections-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'state.sqlite');
  let store = openStore(path);
  const token = newToken();
  const profile = store.create('profile', { name: 'Fixture', token });
  store.saveSnapshot('profile', profile, {
    active: 'current',
    versions: [version('current', 'current'), version('old', 'previous')],
  });
  store.close();
  const db = new DatabaseSync(path);
  db.exec(
    'DROP TRIGGER profile_download_insert; DROP TRIGGER profile_download_update; DROP TRIGGER profile_download_delete; DROP VIEW profile_download_projection; DROP TABLE profile_downloads;',
  );
  db.close();
  store = openStore(path);
  try {
    assert.equal(store.profileByToken(token).snapshot.versions[0].artifact.text, 'current');
    assert.equal(store.get('profile', profile.id).snapshot.versions.length, 2);
  } finally {
    store.close();
  }
  store = openStore(path);
  try {
    assert.equal(store.profileForDownload(profile.id).snapshot.versions.length, 1);
  } finally {
    store.close();
  }
});
