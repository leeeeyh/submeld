import assert from 'node:assert/strict';
import test from 'node:test';
import { openStore } from '../src/storage/store.mjs';
import { archiveService } from '../src/services/archive.mjs';
import { archivedItemsService } from '../src/services/archived-items.mjs';
import { sharingService } from '../src/services/sharing.mjs';
import { decryptBackup } from '../src/services/backup-crypto.mjs';

const passphrase = 'cinder-birch-pond-copper';
const sample = { text: 'proxies: []', filename: 'clash.yaml', type: 'text/yaml' };

function workspace(t, options) {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const crud = (kind) => ({
    get: (id) => store.get(kind, id),
    create: (body) => store.create(kind, body),
  });
  const profiles = {
    ...crud('profile'),
    render: options?.render ?? (async (profile) => profile.snapshot?.artifact ?? sample),
    renderTarget: async (_profile, target) => ({ ...sample, text: target }),
    targets: [['yaml'], ['mihomo'], ['Surge']],
  };
  const files = { ...crud('file'), render: async () => sample };
  const subscriptions = crud('source');
  const sync = crud('sync');
  const sharing = sharingService({ store, profiles, files, now: options?.now });
  const archived = archivedItemsService({ store });
  const archive = archiveService({
    store,
    profiles,
    files,
    subscriptions,
    sync,
    sharing,
    archived,
  });
  return { store, archive, archived, sharing };
}

test('complete encrypted backup preserves node snapshots, published output, and existing URLs', async (t) => {
  const original = workspace(t);
  const restored = workspace(t);
  const source = original.store.create('source', {
    name: 'Studio',
    urls: ['https://example.com/upstream'],
  });
  const profile = original.store.get('profile', 'default');
  const share = original.sharing.create({
    kind: 'profile',
    resource: profile.id,
    name: 'iPad',
    maxUses: 2,
  });
  const token = share.config.token;
  original.store.saveSnapshot('source', source, {
    nodes: [{ type: 'ss', name: 'London', secret: 'cache-only-value' }],
  });
  original.store.saveSnapshot('profile', profile, {
    artifact: { ...sample, text: 'current-release' },
  });
  assert.equal((await original.sharing.render(token)).text, 'current-release');

  const result = await original.archive.fullBackup(passphrase);
  assert.match(result.filename, /encrypted\.json$/);
  assert.ok(!result.text.includes('cache-only-value'));
  assert.ok(!result.text.includes(token));
  await assert.rejects(
    restored.archive.fullRestore(result.text, 'an incorrect and long password'),
    /无法解密/u,
  );

  const preview = await restored.archive.fullRestore(result.text, passphrase, { preview: true });
  assert.equal(preview.counts.source, 1);
  assert.equal(preview.requiresReplace, false);
  assert.equal(restored.store.list('source').length, 0);
  await restored.archive.fullRestore(result.text, passphrase);
  assert.equal(
    restored.store.get('source', source.id).snapshot.nodes[0].secret,
    'cache-only-value',
  );
  assert.equal(restored.store.get('profile', 'default').config.token, profile.config.token);
  assert.equal((await restored.sharing.render(token)).text, 'current-release');
  await assert.rejects(
    () => Promise.resolve().then(() => restored.sharing.render(token)),
    /不可用/u,
  );
  await assert.rejects(restored.archive.fullRestore(result.text, passphrase), /确认替换/u);
  await restored.archive.fullRestore(result.text, passphrase, { replace: true });
  assert.equal(restored.sharing.list()[0].remaining, 1);
});

test('the encrypted backup authenticates the ciphertext and rejects tampering', async (t) => {
  const { archive } = workspace(t);
  const artifact = await archive.fullBackup(passphrase);
  const data = JSON.parse(artifact.text);
  data.ciphertext = (data.ciphertext.startsWith('A') ? 'B' : 'A') + data.ciphertext.slice(1);
  await assert.rejects(decryptBackup(JSON.stringify(data), passphrase), /无法解密/u);
});

test('download limit is atomic, HEAD does not consume, and archive restore reactivates the device link', async (t) => {
  const { store, archived, sharing } = workspace(t);
  const share = sharing.create({
    kind: 'profile',
    resource: 'default',
    name: 'Tablet',
    maxUses: 1,
  });
  const { token } = share.config;
  await sharing.render(token, { method: 'HEAD' });
  assert.equal(sharing.list()[0].remaining, 1);
  const results = await Promise.allSettled([sharing.render(token), sharing.render(token)]);
  assert.equal(results.filter((entry) => entry.status === 'fulfilled').length, 1);
  assert.equal(sharing.list()[0].remaining, 0);
  sharing.edit(share.id, { maxUses: 2 });
  const archiveId = archived.archive('share', share.id);
  assert.throws(() => sharing.render(token), /不可用/u);
  assert.deepEqual(archived.restore(archiveId), { id: share.id, kind: 'share' });
  assert.equal(store.get('share', share.id).config.token, token);
  assert.equal(sharing.list()[0].remaining, 1);
  sharing.edit(share.id, { enabled: false });
  assert.throws(() => sharing.render(token), /不可用/u);
});

test('share timestamps expire on the boundary without sending the artifact', async (t) => {
  const expiresAt = Date.parse('2026-01-10T14:00:00Z');
  let now = expiresAt - 1;
  const { sharing } = workspace(t, { now: () => now });
  const row = sharing.create({ kind: 'profile', resource: 'default', name: 'Guest', expiresAt });
  assert.equal(sharing.list()[0].available, true);
  now += 1;
  assert.equal(sharing.list()[0].available, false);
  assert.throws(() => sharing.render(row.config.token), /过期/u);
});

test('a legacy import preview rolls back and preserves scoped link limits and old sync paths on import', async (t) => {
  const { archive, store, sharing } = workspace(t);
  const fixture = {
    subs: [
      {
        name: 'studio',
        displayName: 'Studio',
        url: 'https://example.com/studio',
        source: 'remote',
      },
    ],
    collections: [{ name: 'recipes', subscriptions: ['studio'] }],
    files: [{ name: 'rules.txt', content: 'DOMAIN-SUFFIX,example.com', source: 'local' }],
    artifacts: [
      {
        name: 'custom.yaml',
        displayName: 'Own backup',
        type: 'subscription',
        source: 'studio',
        platform: 'ClashMeta',
        url: 'https://gist.githubusercontent.com/person/123abcd/raw/custom.yaml',
        updated: Date.parse('2026-01-08T11:00:00Z'),
        cron: '0 2 * * *',
        sync: true,
      },
    ],
    tokens: [
      {
        name: 'recipes',
        type: 'col',
        token: 'legacy-token',
        mode: 'count',
        count: 4,
        usedCount: 2,
      },
      { name: 'rules.txt', type: 'file', token: 'legacy-token' },
    ],
    archives: [
      {
        name: 'old file',
        itemType: 'file',
        snapshot: { name: 'archive.txt', content: 'cached', source: 'local' },
      },
    ],
  };
  const preview = archive.preview(fixture);
  assert.equal(preview.format, 'sub-store');
  assert.equal(preview.counts.share, 2);
  assert.equal(preview.counts.archived, 1);
  assert.match(preview.warnings.join(','), /暂停旧定时任务/u);
  assert.equal(store.list('source').length, 0);
  assert.equal(store.list('sync').length, 0);

  assert.deepEqual(archive.restore(fixture), preview.counts);
  assert.equal(store.list('sync')[0].config.remoteId, '123abcd');
  assert.equal(store.list('sync')[0].config.filename, 'custom.yaml');
  assert.equal(store.list('sync')[0].config.interval, 0);
  assert.ok(
    sharing.list().some(({ legacyPath }) => legacyPath === '/share/col/recipes?token=legacy-token'),
  );
  const legacy = { type: 'col', name: 'recipes', token: 'legacy-token', target: 'Surge' };
  assert.equal((await sharing.renderLegacy(legacy)).text, 'Surge');
  assert.equal((await sharing.renderLegacy(legacy)).text, 'Surge');
  assert.throws(() => sharing.renderLegacy(legacy), /不可用/u);
  assert.equal(
    (await sharing.renderLegacy({ type: 'file', name: 'rules.txt', token: 'legacy-token' })).text,
    sample.text,
  );
});

test('HTTP backup and restore keep a published profile and its device URL usable', async (t) => {
  const { once } = await import('node:events');
  const { createApp } = await import('../src/app.mjs');
  async function server() {
    const app = createApp({
      dataPath: ':memory:',
      schedule: false,
      validateClash: async () => 'fixture',
    });
    t.after(() => new Promise((resolve) => app.close(resolve)));
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    const origin = `http://127.0.0.1:${app.address().port}`;
    return (path, method = 'GET', body) =>
      fetch(origin + path, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
  }

  const original = await server();
  const restored = await server();
  const local = 'ss://YWVzLTEyOC1nY206ZmFrZQ@fixture.example.com:443#Original';
  await original('/api/sources', 'POST', { name: 'Local', content: local });
  let state;
  for (let attempt = 0; attempt < 40; attempt++) {
    state = await (await original('/api/state')).json();
    const response = await original(state.profiles[0].path);
    await response.text();
    if (response.ok) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const profilePath = state.profiles[0].path;
  const created = await original('/api/shares', 'POST', {
    kind: 'profile',
    resource: 'default',
    name: 'Tablet',
  });
  assert.equal(created.status, 201);
  state = await (await original('/api/state')).json();
  const sharePath = state.shares[0].path;
  const baseline = await (await original(profilePath)).text();
  assert.match(baseline, /Original/);
  const backupResult = await original('/api/archive/full', 'POST', { passphrase });
  assert.equal(backupResult.status, 200);
  const text = await backupResult.text();
  const restoreResult = await restored('/api/archive/full-restore', 'POST', { text, passphrase });
  assert.equal(restoreResult.status, 201);
  assert.equal(await (await restored(profilePath)).text(), baseline);
  assert.equal(await (await restored(sharePath)).text(), baseline);
});
