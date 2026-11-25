import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { archiveService } from '../src/services/archive.mjs';
import { nodeAttributesService, parseNodeMultiplier } from '../src/services/node-attributes.mjs';
import { openStore } from '../src/storage/store.mjs';

const DAY = 24 * 60 * 60 * 1000;
const PROFILE = {
  name: 'Frankfurt 0.5×',
  server: 'fixture-edge.example.net',
  port: 2443,
  type: 'ss',
  cipher: 'aes-128-gcm',
  password: 'fixture-private-password',
};

function setup(t) {
  const store = openStore(':memory:');
  let time = 12_000;
  const attributes = nodeAttributesService({ store, now: () => time });
  t.after(() => store.close());
  return {
    store,
    attributes,
    advance: (milliseconds) => {
      time += milliseconds;
    },
  };
}

test('extracts only recognized multiplier patterns and treats conflicts as unknown', () => {
  for (const [label, expected] of [
    ['Frankfurt 0.5×', 0.5],
    ['新加坡 | 2倍', 2],
    ['伦敦 x2', 2],
    ['纽约 0.5x', 0.5],
    ['纽约 ０．５ｘ 套餐', 0.5],
    ['香港 X 2 和 2.0倍', 2],
    ['自带IP IPv6 香港', null],
    ['日常 x2 和 3倍', null],
    ['含字母 prefixx2suffix', null],
  ])
    assert.equal(parseNodeMultiplier(label), expected, label);
});

test('tags and observations use durable connection identity across renames and database reopen', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'submeld-attributes-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, 'db.sqlite');
  const original = openStore(path);
  try {
    const attributes = nodeAttributesService({ store: original });
    const selection = [{ sourceId: 'source-a', node: PROFILE }];
    attributes.edit(selection, { tags: ['手动', '备用', '手动'] });
    attributes.recordSample('source-a', PROFILE, {
      ok: true,
      latencyMs: 18,
      exitIp: '::ffff:203.0.113.23',
      countryCode: 'de',
      country: 'Germany',
      region: 'Hesse',
      city: 'Frankfurt am Main',
      checkedAt: '2026-11-25T06:35:00Z',
    });
    attributes.recordMedia('source-a', PROFILE, {
      netflix: { status: 'reachable', detail: 'TLS 成功' },
    });
    assert.doesNotMatch(
      JSON.stringify(original.list('node-attributes')),
      /fixture-private-password|fixture-edge\.example\.net/,
    );
  } finally {
    original.close();
  }
  const reopened = openStore(path);
  try {
    const attributes = nodeAttributesService({ store: reopened });
    const renamed = { ...PROFILE, name: '重命名 2倍', _subDisplayName: '来源更新' };
    const annotation = attributes.describe('source-a', renamed);
    assert.equal(annotation.multiplier, 2);
    assert.deepEqual(annotation.tags, ['手动', '备用']);
    assert.equal(annotation.countryCode, 'DE');
    assert.deepEqual(annotation.exitLocation, {
      ip: '203.0.113.23',
      countryCode: 'DE',
      country: 'Germany',
      region: 'Hesse',
      city: 'Frankfurt am Main',
      checkedAt: '2026-11-25T06:35:00.000Z',
    });
    assert.equal(annotation.media.netflix.probe.status, 'reachable');
    assert.equal(annotation.media.netflix.probe.stale, false);
    assert.deepEqual(attributes.describe('source-b', renamed).tags, []);
    assert.deepEqual(
      attributes.describe('source-a', { ...renamed, password: 'different' }).tags,
      [],
    );
  } finally {
    reopened.close();
  }
});

test('exit location retains its measurement through failures and drops old geography on a change', (t) => {
  const { attributes, advance } = setup(t);
  const describe = () => attributes.describe('source', PROFILE);
  const record = (result) => attributes.recordSample('source', PROFILE, result);
  assert.equal(describe().exitLocation, null);
  record({
    ok: true,
    exitIp: '2001:0db8:0:0:0:0:0:23',
    countryCode: 'DE',
    country: ' Germany ',
    region: 'Hesse',
    city: 'Frankfurt am Main',
  });
  const first = describe().exitLocation;
  assert.deepEqual(first, {
    ip: '2001:db8::23',
    countryCode: 'DE',
    country: 'Germany',
    region: 'Hesse',
    city: 'Frankfurt am Main',
    checkedAt: new Date(12_000).toISOString(),
  });
  advance(1000);
  record({ ok: false, exitIp: '2001:db8::24', city: 'Berlin' });
  record({ ok: true, exitIp: '2001:db8::23' });
  assert.deepEqual(describe().exitLocation, first);

  advance(1000);
  record({ ok: true, exitIp: '2001:db8::23', countryCode: 'DE', city: 'Berlin' });
  assert.deepEqual(describe().exitLocation, {
    ip: '2001:db8::23',
    countryCode: 'DE',
    country: null,
    region: null,
    city: 'Berlin',
    checkedAt: new Date(14_000).toISOString(),
  });

  advance(1000);
  record({ ok: true, exitIp: '2001:db8::24', city: 'https://example.com/location' });
  assert.equal(describe().countryCode, null);
  assert.deepEqual(describe().exitLocation, {
    ip: '2001:db8::24',
    countryCode: null,
    country: null,
    region: null,
    city: null,
    checkedAt: new Date(15_000).toISOString(),
  });
});

test('existing exit records preserve the saved country and acknowledge an unknown measurement time', (t) => {
  const { attributes, store } = setup(t);
  attributes.edit([{ sourceId: 'source', node: PROFILE }], { tags: [] });
  const record = store.list('node-attributes').find(({ snapshot }) => snapshot);
  store.saveSnapshot('node-attributes', record, {
    exit: { address: '203.0.113.23', generation: 0, countryCode: 'DE' },
  });
  const annotation = attributes.describe('source', PROFILE);
  assert.equal(annotation.countryCode, 'DE');
  assert.deepEqual(annotation.exitLocation, {
    ip: '203.0.113.23',
    countryCode: 'DE',
    country: null,
    region: null,
    city: null,
    checkedAt: null,
  });
});

test('stability summarizes the past 24 hours and bounds per-node sample history', (t) => {
  const { attributes, store, advance } = setup(t);
  assert.deepEqual(attributes.describe('a', PROFILE).stability, {
    samples: 0,
    successRate: null,
    medianMs: null,
  });
  attributes.recordSample('a', PROFILE, { ok: true, latencyMs: 10 });
  advance(1000);
  attributes.recordSample('a', PROFILE, { ok: false, latencyMs: 1000 });
  advance(1000);
  attributes.recordSample('a', PROFILE, { ok: true, latencyMs: 30 });
  assert.deepEqual(attributes.describe('a', PROFILE).stability, {
    samples: 3,
    successRate: 66.7,
    medianMs: 20,
  });
  advance(DAY - 2000);
  assert.deepEqual(attributes.describe('a', PROFILE).stability, {
    samples: 2,
    successRate: 50,
    medianMs: 30,
  });
  advance(2000);
  assert.equal(attributes.describe('a', PROFILE).stability.samples, 0);

  for (let index = 0; index < 300; index++) {
    attributes.recordSample('a', PROFILE, { ok: true, latencyMs: 20 });
  }
  assert.equal(attributes.describe('a', PROFILE).stability.samples, 288);
  assert.equal(
    store.list('node-attributes').find((record) => record.snapshot).snapshot.samples.length,
    288,
  );
});

test('media and playback confirmations become stale on exit changes or after seven days', (t) => {
  const { attributes, advance } = setup(t);
  const selection = [{ sourceId: 'a', node: PROFILE }];
  attributes.recordSample('a', PROFILE, { ok: true, exitIp: '203.0.113.1', countryCode: 'US' });
  attributes.recordMedia('a', PROFILE, {
    netflix: { status: 'reachable', detail: 'TLS' },
    disney: { status: 'failed', detail: 'https://example.com/?secret=original' },
  });
  attributes.edit(selection, { playback: { service: 'netflix', confirmed: true, region: '美国' } });
  let details = attributes.describe('a', PROFILE);
  assert.equal(details.media.netflix.probe.stale, false);
  assert.equal(details.media.netflix.confirmation.region, '美国');
  assert.equal(details.media.netflix.confirmation.stale, false);
  assert.equal(details.media.disney.probe.detail, null);
  assert.equal(details.media.youtube.probe, null);

  attributes.recordSample('a', PROFILE, { ok: true, exitIp: '203.0.113.2' });
  details = attributes.describe('a', PROFILE);
  assert.equal(details.countryCode, null);
  assert.equal(details.media.netflix.probe.stale, true);
  assert.equal(details.media.netflix.confirmation.stale, true);
  attributes.recordSample('a', PROFILE, { ok: true, exitIp: '203.0.113.1', countryCode: 'US' });
  assert.equal(attributes.describe('a', PROFILE).media.netflix.confirmation.stale, true);

  attributes.recordMedia('a', PROFILE, { netflix: { status: 'reachable' } });
  advance(7 * DAY + 1);
  assert.equal(attributes.describe('a', PROFILE).media.netflix.probe.stale, true);
  attributes.edit(selection, { playback: { service: 'netflix', confirmed: false } });
  assert.equal(attributes.describe('a', PROFILE).media.netflix.confirmation, null);
});

test('first exit detection preserves playback confirmation and adds country information', (t) => {
  const { attributes } = setup(t);
  attributes.edit([{ sourceId: 'a', node: PROFILE }], {
    playback: { service: 'disney', confirmed: true, region: '日本' },
  });
  attributes.recordSample('a', PROFILE, { ok: true, exitIp: '203.0.113.15', countryCode: 'JP' });
  const initial = attributes.describe('a', PROFILE);
  assert.equal(initial.countryCode, 'JP');
  assert.equal(initial.media.disney.confirmation.stale, false);
  attributes.recordSample('a', PROFILE, { ok: true, exitIp: '203.0.113.16', countryCode: 'JP' });
  assert.equal(attributes.describe('a', PROFILE).media.disney.confirmation.stale, true);
});

test('invalid tag payloads and over-limit bulk edits leave previous entries untouched', (t) => {
  const { attributes } = setup(t);
  const other = { ...PROFILE, port: 3443 };
  const first = { sourceId: 'a', node: PROFILE };
  const second = { sourceId: 'a', node: other };
  const tags = Array.from({ length: 24 }, (_, index) => `标签${index}`);
  attributes.edit([first], { tags: ['one'] });
  attributes.edit([second], { tags });
  assert.throws(
    () => attributes.edit([first, second], { tags: ['extra'], operation: 'add' }),
    /最多保留/,
  );
  assert.deepEqual(attributes.describe('a', PROFILE).tags, ['one']);
  assert.deepEqual(attributes.describe('a', other).tags, tags);
  assert.throws(() => attributes.edit([first], { tags: ['https://example.com/'] }), /标签/);
  assert.throws(
    () => attributes.edit([first], { playback: { service: 'custom', confirmed: true } }),
    /流媒体服务/,
  );
  attributes.edit([first, second], { tags: ['one', '标签0'], operation: 'remove' });
  assert.deepEqual(attributes.describe('a', PROFILE).tags, []);
  assert.equal(attributes.describe('a', other).tags.length, 23);
});

test('encrypted full restore preserves the private metadata key and original source identity', async (t) => {
  const source = openStore(':memory:');
  const destination = openStore(':memory:');
  t.after(() => {
    source.close();
    destination.close();
  });
  const record = source.create('source', { name: 'Credential fixture' });
  const attributes = nodeAttributesService({ store: source });
  const entries = Array.from({ length: 1001 }, (_, index) => ({
    sourceId: record.id,
    node: { ...PROFILE, port: PROFILE.port + index },
  }));
  attributes.edit(entries, { tags: ['保留'] });
  const password = 'fixture-security-only';
  const encrypted = await archiveService({ store: source }).fullBackup(password);
  const restored = await archiveService({ store: destination }).fullRestore(
    encrypted.text,
    password,
  );
  assert.equal(restored['node-attributes'], 1002);
  assert.equal(destination.get('source', record.id).id, record.id);
  assert.deepEqual(
    nodeAttributesService({ store: destination }).describe(record.id, PROFILE).tags,
    ['保留'],
  );
});
