import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate, setTimeout } from 'node:timers/promises';
import { openStore } from '../src/storage/store.mjs';
import { nodeStatusService } from '../src/services/node-status.mjs';
import { nodeAttributesService } from '../src/services/node-attributes.mjs';

function node(index, extra = {}) {
  return {
    name: `Test node ${index}`,
    type: 'ss',
    server: `node-${index}.example.net`,
    port: 443,
    cipher: 'aes-128-gcm',
    password: `test-password-${index}`,
    ...extra,
  };
}

function driver(t, dependencies = {}) {
  const store = openStore(':memory:');
  const { annotate, ...options } = dependencies;
  const attributes = annotate ? nodeAttributesService({ store, now: options.now }) : undefined;
  const service = nodeStatusService({ store, attributes, concurrency: 4, ...options });
  t.after(() => {
    service.stop();
    store.close();
  });
  function source(name, nodes, enabled = true) {
    const record = store.create('source', {
      name,
      enabled,
      urls: ['https://source.example.net/config?token=fixture'],
    });
    store.saveSnapshot('source', record, { nodes });
    return record;
  }
  return { store, service, source, attributes };
}

async function finished(service) {
  for (let index = 0; index < 50; index += 1) {
    const result = service.view();
    if (result.job?.status !== 'running') return result;
    await setTimeout(5);
  }
  assert.fail('Node status job did not complete');
}

function deferred() {
  let resolve;
  const promise = new Promise((complete) => {
    resolve = complete;
  });
  return { resolve, promise };
}

test('default job includes all 64 cached nodes, reports progress and bounds probe concurrency', async (t) => {
  const firstBatch = deferred();
  let calls = 0;
  let parallel = 0;
  let peak = 0;
  let locationCalls = 0;
  const { source, service } = driver(t, {
    async probe() {
      calls += 1;
      parallel += 1;
      peak = Math.max(peak, parallel);
      if (calls <= 4) await firstBatch.promise;
      parallel -= 1;
      return { ip: '203.0.113.42', latencyMs: 55 };
    },
    async locate(ip) {
      assert.equal(ip, '203.0.113.42');
      locationCalls += 1;
      return {
        country: '示例国家',
        city: '示例市',
        region: '示例区',
        latitude: 39,
        asn: 64500,
        provider: 'mmdb',
      };
    },
  });
  const first = source(
    'A',
    Array.from({ length: 32 }, (_, index) => node(index)),
  );
  source(
    'B',
    Array.from({ length: 32 }, (_, index) => node(index + 32)),
  );
  source('Disabled', [node(64)], false);
  assert.equal(service.view().rows.length, 64);
  assert.equal(service.view(first.id).rows.length, 32);
  assert.equal(calls, 0);

  const { job } = service.start();
  assert.equal(job.sourceId, 'all');
  assert.equal(job.total, 64);
  assert.equal(job.completed, 0);
  const progress = service.view();
  assert.equal(progress.rows.filter(({ status }) => status === 'running').length, 4);
  assert.equal(progress.rows.filter(({ status }) => status === 'queued').length, 60);
  assert.throws(() => service.start(), { status: 409 });

  firstBatch.resolve();
  const result = await finished(service);
  assert.deepEqual(
    [
      result.job.status,
      result.job.completed,
      result.job.ok,
      result.job.failed,
      peak,
      locationCalls,
    ],
    ['completed', 64, 64, 0, 4, 1],
  );
  assert.equal(calls, 64);
  assert.ok(
    result.rows.every(
      ({ exitIp, latencyMs, checkedAt, locationProvider }) =>
        exitIp === '203.0.113.42' &&
        latencyMs === 55 &&
        Boolean(checkedAt) &&
        locationProvider === 'mmdb',
    ),
  );
  assert.ok(!JSON.stringify(result).includes('test-password'));
  assert.ok(!JSON.stringify(result).includes('token=fixture'));
});

test('cancellation stops queued work, aborts active probes and waits for their cleanup', async (t) => {
  const clean = deferred();
  let calls = 0;
  let aborted = 0;
  const { source, service } = driver(t, {
    async probe(_node, { signal }) {
      calls += 1;
      if (calls > 4) return { ip: '2001:db8::42', latencyMs: 25 };
      try {
        await setTimeout(10_000, undefined, { signal });
      } catch {
        aborted += 1;
        await clean.promise;
        throw new Error('exited after cleanup');
      }
    },
  });
  source(
    'Batch',
    Array.from({ length: 8 }, (_, index) => node(index)),
  );
  const { job } = service.start();
  assert.throws(() => service.cancel({ id: 'stale' }), { status: 404 });
  const cancelled = service.cancel({ id: job.id });
  assert.equal(cancelled.job.status, 'cancelled');
  assert.equal(cancelled.job.completed, 0);
  assert.equal(service.view().rows.filter(({ status }) => status === 'cancelled').length, 8);
  assert.throws(() => service.start(), { status: 409 });
  await setImmediate();
  assert.equal(calls, 4);
  assert.equal(aborted, 4);

  clean.resolve();
  await setImmediate();
  const selectedId = service.view().rows[0].id;
  assert.equal(service.start({ nodeIds: [selectedId] }).job.total, 1);
  const result = await finished(service);
  assert.equal(result.job.ok, 1);
  assert.equal(result.rows.find(({ id }) => id === selectedId).exitIp, '2001:db8::42');
  assert.equal(calls, 5);
  service.stop();
  assert.equal(service.view().available, false);
});

test('row identities distinguish duplicates, invalidate changed credentials and expire results', async (t) => {
  let time = 1000;
  const { store, service, source } = driver(t, {
    now: () => time,
    async probe() {
      return { ip: '203.0.113.42', latencyMs: 0 };
    },
  });
  const duplicate = node(1);
  const record = source('Duplicates', [duplicate, duplicate]);
  const [first, second] = service.view().rows;
  assert.notEqual(first.id, second.id);
  assert.equal(service.view().rows[0].id, first.id);
  service.start({ nodeIds: [first.id, first.id, second.id] });
  const old = await finished(service);
  assert.deepEqual(
    old.rows.map(({ status }) => status),
    ['success', 'success'],
  );

  store.saveSnapshot('source', record, { nodes: [node(1, { password: 'changed' }), duplicate] });
  const changed = service.view();
  assert.notEqual(changed.rows[0].id, first.id);
  assert.equal(changed.rows[0].status, 'unchecked');
  assert.throws(() => service.start({ nodeIds: [second.id] }), { status: 409 });

  time += 24 * 60 * 60 * 1000;
  assert.ok(service.view().rows.every(({ status }) => status === 'unchecked'));
});

test('unsupported nodes are not probed and internal errors never appear in results', async (t) => {
  const { service, source } = driver(t, {
    async probe(proxy) {
      if (proxy.name === 'Broken') throw new Error('https://agent.example.net/?secret=probe-token');
      return { ip: '192.0.2.10', latencyMs: 45 };
    },
    async locate() {
      throw new Error('location credential');
    },
  });
  const record = source('Fixtures', [
    node(1, { name: 'Broken' }),
    node(2, { name: 'Location unavailable' }),
    node(3, { name: 'Chain', 'dialer-proxy': 'other' }),
    node(4, { server: 'https://example.net/?password=url-token', name: 'ss://node-key' }),
    node(5, { type: 'direct' }),
  ]);
  assert.equal(service.start({ sourceId: record.id }).job.total, 2);
  const result = await finished(service);
  assert.deepEqual(
    result.rows.map(({ status }) => status),
    ['failed', 'success', 'unsupported', 'unsupported', 'unsupported'],
  );
  assert.equal(result.rows[1].country, null);
  assert.equal(result.rows[3].host, null);
  assert.equal(result.rows[3].name, '未命名节点');
  for (const secret of ['probe-token', 'location credential', 'url-token', 'node-key']) {
    assert.ok(!JSON.stringify(result).includes(secret));
  }
});

test('cancelling during optional location lookup lets the job stop without waiting for that provider', async (t) => {
  const lookupStarted = deferred();
  const { service, source } = driver(t, {
    async probe() {
      return { ip: '192.0.2.10', latencyMs: 25 };
    },
    async locate() {
      lookupStarted.resolve();
      return new Promise(() => {});
    },
  });
  source('A', [node(1)]);
  const { job } = service.start();
  await lookupStarted.promise;
  service.cancel({ id: job.id });
  await setImmediate();
  assert.equal(service.view().rows[0].status, 'cancelled');
  assert.equal(service.start().job.status, 'running');
});

test('manual IP quality can be available without batch and uses only current enabled rows', async (t) => {
  let called = 0;
  const { store, service, source } = driver(t, {
    async checkQuality(proxy) {
      called += 1;
      assert.equal(proxy.password, 'test-password-1');
      return { ip: '203.0.113.42', fraudScore: 0, isResidential: false, isBroadcast: false };
    },
  });
  const record = source('Fixture', [node(1), node(2, { type: 'direct' })]);
  const view = service.view();
  assert.equal(view.available, false);
  assert.equal(view.ipPureAvailable, true);
  const [valid, unsupported] = view.rows;
  assert.equal(called, 0);
  await assert.rejects(service.checkIppure({ nodeId: 'raw-node-url' }), { status: 400 });
  await assert.rejects(service.checkIppure({ nodeId: unsupported.id }), { status: 422 });
  assert.equal(called, 0);
  assert.deepEqual(await service.checkIppure({ nodeId: valid.id }), {
    id: valid.id,
    ip: '203.0.113.42',
    fraudScore: 0,
    isResidential: false,
    isBroadcast: false,
  });
  assert.deepEqual(service.view(), view);
  store.edit('source', store.get('source', record.id), { name: 'Fixture', enabled: false });
  await assert.rejects(service.checkIppure({ nodeId: valid.id }), { status: 409 });
  assert.equal(called, 1);
});

test('manual IP quality discards a result if the row changes while it is being checked', async (t) => {
  const pending = deferred();
  const { store, service, source } = driver(t, {
    async checkQuality() {
      return pending.promise;
    },
  });
  const record = source('Fixture', [node(1)]);
  const { id: nodeId } = service.view().rows[0];
  const result = service.checkIppure({ nodeId });
  store.saveSnapshot('source', record, { nodes: [node(1, { password: 'changed' })] });
  pending.resolve({ ip: '203.0.113.42', fraudScore: 0 });
  await assert.rejects(result, { status: 409 });
  assert.equal(service.view().rows[0].status, 'unchecked');
});

test('regular batch records measured exit location and stability for the node’s attributes', async (t) => {
  const { service, source } = driver(t, {
    annotate: true,
    async probe(proxy) {
      if (proxy.name === 'Broken') throw new Error('internal');
      return { ip: '203.0.113.51', latencyMs: 29 };
    },
    async locate() {
      return { countryCode: 'JP', country: 'Japan', region: 'Tokyo', city: 'Chiyoda' };
    },
  });
  source('A', [node(1), node(2, { name: 'Broken' })]);
  service.start();
  const result = await finished(service);
  assert.deepEqual(
    result.rows.map(({ attributes }) => attributes.stability),
    [
      { samples: 1, successRate: 100, medianMs: 29 },
      { samples: 1, successRate: 0, medianMs: null },
    ],
  );
  assert.equal(result.rows[0].attributes.countryCode, 'JP');
  assert.equal(result.rows[1].attributes.countryCode, null);
  assert.deepEqual(result.rows[0].attributes.exitLocation, {
    ip: '203.0.113.51',
    countryCode: 'JP',
    country: 'Japan',
    region: 'Tokyo',
    city: 'Chiyoda',
    checkedAt: result.rows[0].checkedAt,
  });
  assert.equal(result.rows[1].attributes.exitLocation, null);
});

test('media detection only probes selected nodes and selected fixed services', async (t) => {
  const initial = deferred();
  const calls = [];
  let running = 0;
  let peak = 0;
  const { service, source } = driver(t, {
    annotate: true,
    async mediaProbe(proxy, { services }) {
      calls.push([proxy.name, ...services]);
      running += 1;
      peak = Math.max(peak, running);
      await initial.promise;
      running -= 1;
      return { netflix: { status: 'reachable', detail: 'TLS' } };
    },
  });
  source(
    'Media',
    Array.from({ length: 6 }, (_, index) => node(index)),
  );
  const view = service.view();
  const selected = view.rows.filter((_node, index) => index !== 0 && index !== 5);
  const nodeIds = selected.map(({ id }) => id);
  assert.equal(view.mediaAvailable, true);
  assert.equal(view.available, false);
  assert.equal(calls.length, 0);
  assert.throws(() => service.startMedia({ services: ['netflix'] }), { status: 400 });
  assert.throws(() => service.startMedia({ nodeIds, services: ['https://custom.example.net'] }), {
    status: 400,
  });
  assert.throws(() => service.startMedia({ nodeIds, services: ['youtube'] }), { status: 400 });
  assert.throws(
    () => service.startMedia({ nodeIds: [nodeIds[0], 'missing'], services: ['netflix'] }),
    { status: 409 },
  );
  assert.equal(calls.length, 0);

  const { job } = service.startMedia({ nodeIds, services: ['netflix', 'netflix'] });
  assert.equal(job.total, 4);
  assert.equal(service.view().rows.filter(({ mediaState }) => mediaState === 'running').length, 2);
  assert.equal(service.view().rows.filter(({ mediaState }) => mediaState === 'queued').length, 2);
  initial.resolve();
  for (let attempt = 0; attempt < 20 && service.view().mediaJob.status === 'running'; attempt++) {
    await setTimeout(5);
  }
  const result = service.view();
  assert.equal(result.mediaJob.status, 'completed');
  assert.equal(result.mediaJob.ok, 4);
  assert.equal(peak, 2);
  assert.deepEqual(
    calls,
    selected.map(({ name }) => [name, 'netflix']),
  );
  assert.equal(result.rows[0].attributes.media.netflix.probe, null);
  assert.equal(result.rows[1].attributes.media.netflix.probe.status, 'reachable');
  assert.equal(result.rows[1].attributes.media.netflix.confirmation, null);
  assert.equal(result.rows[1].attributes.media.disney.probe, null);
  assert.equal(result.rows[1].attributes.stability.samples, 0);
});

test('media cancellation preserves old observations and prevents unstarted probes', async (t) => {
  let calls = 0;
  const { service, source, attributes } = driver(t, {
    annotate: true,
    async probe() {
      return { ip: '203.0.113.17', latencyMs: 1 };
    },
    async mediaProbe(_node, { signal }) {
      calls += 1;
      await setTimeout(10_000, undefined, { signal });
    },
  });
  const proxies = [node(1), node(2), node(3)];
  const record = source('A', proxies);
  attributes.recordMedia(record.id, proxies[0], { netflix: { status: 'reachable' } });
  const nodeIds = service.view().rows.map(({ id }) => id);
  const { job } = service.startMedia({ nodeIds });
  assert.throws(() => service.start(), { status: 409 });
  assert.equal(service.cancelMedia({ id: job.id }).job.status, 'cancelled');
  await setImmediate();
  const { rows, mediaJob } = service.view();
  assert.equal(calls, 2);
  assert.equal(mediaJob.completed, 0);
  assert.ok(rows.every(({ mediaState }) => mediaState === 'cancelled'));
  assert.equal(rows[0].attributes.media.netflix.probe.status, 'reachable');
  assert.equal(rows[1].attributes.media.netflix.probe, null);
});

test('bulk tags and confirmations return updated rows and fail on stale IDs before any changes', (t) => {
  const { service, source } = driver(t, { annotate: true });
  source('A', [node(1), node(2)]);
  const nodeIds = service.view().rows.map(({ id }) => id);
  assert.throws(() => service.editTags({ nodeIds: [nodeIds[0], 'stale'], tags: ['暂不使用'] }), {
    status: 409,
  });
  assert.deepEqual(
    service.view().rows.map(({ attributes }) => attributes.tags),
    [[], []],
  );
  const updated = service.editTags({
    nodeIds,
    tags: ['手动'],
    operation: 'add',
    playback: { service: 'youtube', confirmed: true },
  });
  assert.deepEqual(
    updated.rows.map(({ attributes }) => attributes.tags),
    [['手动'], ['手动']],
  );
  assert.ok(
    updated.rows.every(({ attributes }) =>
      Boolean(attributes.media.youtube.confirmation.checkedAt),
    ),
  );
});

async function updated(service) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const result = service.view();
    if (result.updateJob?.status !== 'running') return result;
    await setTimeout(5);
  }
  assert.fail('Unified node update did not complete');
}

test('unified update runs enabled stages in order, scopes to explicit rows, and returns expiring quality', async (t) => {
  const calls = [];
  let timestamp = 5_000;
  let qualityActive = 0;
  let qualityPeak = 0;
  const { service, source, store } = driver(t, {
    annotate: true,
    now: () => timestamp,
    async probe(proxy) {
      calls.push(['exit', proxy.name]);
      return { ip: '203.0.113.10', latencyMs: 15 };
    },
    async locate() {
      return { countryCode: 'US' };
    },
    async mediaProbe(proxy, { services }) {
      assert.deepEqual(services, ['netflix', 'disney', 'openai', 'claude', 'gemini']);
      calls.push(['media', proxy.name]);
      return Object.fromEntries(
        services.map((id) => [id, { status: 'reachable', detail: 'fixture' }]),
      );
    },
    async checkQualityBatch(proxy, { signal }) {
      assert.equal(signal.aborted, false);
      calls.push(['quality', proxy.name]);
      qualityActive += 1;
      qualityPeak = Math.max(qualityPeak, qualityActive);
      await setImmediate();
      qualityActive -= 1;
      return {
        ip: '203.0.113.10',
        fraudScore: 0,
        isResidential: false,
        isBroadcast: false,
        privateMetadata: 'not-returned',
      };
    },
  });
  const first = source('A', [node(1), node(2), node(3)]);
  const second = source('B', [node(4)]);
  const view = service.view();
  assert.equal(view.ipPureBatchAvailable, true);
  assert.equal(view.ipPureAvailable, false);
  assert.equal(calls.length, 0);
  assert.throws(
    () =>
      service.startUpdate({ sourceId: first.id, nodeIds: [service.view(second.id).rows[0].id] }),
    { status: 409 },
  );
  const selection = view.rows.filter(({ name }) => ['Test node 1', 'Test node 3'].includes(name));
  const nodeIds = selection.map(({ id }) => id);
  const { job } = service.startUpdate({ sourceId: first.id, nodeIds });
  assert.equal(job.nodeCount, 2);
  assert.equal(job.total, 6);
  assert.equal(job.stages.exit.status, 'running');
  assert.equal(job.stages.quality.status, 'queued');
  assert.throws(() => service.start(), { status: 409 });
  assert.throws(() => service.startMedia({ nodeIds }), { status: 409 });
  assert.throws(() => service.startUpdate(), { status: 409 });

  const finished = await updated(service);
  assert.equal(finished.updateJob.status, 'completed');
  assert.equal(finished.updateJob.completed, 6);
  assert.equal(finished.updateJob.ok, 6);
  assert.equal(finished.updateJob.failed, 0);
  assert.equal(qualityPeak, 1);
  assert.deepEqual(
    calls.map(([phase]) => phase),
    ['exit', 'exit', 'media', 'media', 'quality', 'quality'],
  );
  assert.ok(calls.every(([, name]) => selection.some((row) => row.name === name)));
  for (const result of finished.rows.filter(({ id }) => nodeIds.includes(id))) {
    assert.equal(result.attributes.countryCode, 'US');
    assert.equal(result.attributes.media.netflix.probe.status, 'reachable');
    assert.deepEqual(result.quality, {
      ip: '203.0.113.10',
      fraudScore: 0,
      isResidential: false,
      isBroadcast: false,
      checkedAt: new Date(timestamp).toISOString(),
    });
  }
  assert.ok(
    finished.rows.filter(({ id }) => !nodeIds.includes(id)).every((entry) => !entry.quality),
  );
  assert.equal(store.list('node-attributes').length, 3);
  assert.doesNotMatch(JSON.stringify(store.list('node-attributes')), /fraudScore|privateMetadata/);
  assert.doesNotMatch(JSON.stringify(finished), /not-returned|test-password/);
  timestamp += 15 * 60 * 1000;
  assert.ok(service.view().rows.every((entry) => !entry.quality));
});

test('unified update remains available with standalone-only provider and defaults to every enabled node', async (t) => {
  let qualityCalls = 0;
  const { service, source } = driver(t, {
    async probe() {
      return { ip: '192.0.2.1', latencyMs: 0 };
    },
    async checkQuality() {
      qualityCalls += 1;
      return { ip: '192.0.2.1' };
    },
  });
  source(
    'A',
    Array.from({ length: 33 }, (_, index) => node(index)),
  );
  source(
    'B',
    Array.from({ length: 31 }, (_, index) => node(33 + index)),
  );
  source('Disabled', [node(64)], false);
  assert.equal(service.view().ipPureAvailable, true);
  assert.equal(service.view().ipPureBatchAvailable, false);
  assert.deepEqual(Object.keys(service.startUpdate().job.stages), ['exit']);
  const result = await updated(service);
  assert.equal(result.updateJob.total, 64);
  assert.equal(result.updateJob.completed, 64);
  assert.equal(qualityCalls, 0);
});

test('quality stage stops at rate limit, keeps the first result, and leaves later rows untested', async (t) => {
  const qualityCalls = [];
  const { service, source } = driver(t, {
    async probe({ name }) {
      if (name === 'Test node 2') throw new Error('cannot reach exit');
      return { ip: '192.0.2.10' };
    },
    async checkQualityBatch(proxy) {
      qualityCalls.push(proxy.name);
      if (qualityCalls.length === 2) {
        throw Object.assign(new Error('internal-provider-response'), {
          status: 429,
          code: 'IPPURE_RATE_LIMIT',
        });
      }
      return { ip: '2001:db8::1', fraudScore: 42 };
    },
  });
  source('A', [node(1), node(2), node(3), node(4)]);
  service.startUpdate();
  const result = await updated(service);
  assert.equal(result.updateJob.status, 'completed');
  assert.deepEqual(result.updateJob.stages.quality, {
    total: 4,
    completed: 3,
    ok: 1,
    failed: 1,
    skipped: 1,
    status: 'limited',
  });
  assert.equal(result.updateJob.completed, 7);
  assert.deepEqual(qualityCalls, ['Test node 1', 'Test node 3']);
  assert.equal(result.rows[1].downstreamSkipped, true);
  assert.equal(result.rows[0].quality.fraudScore, null);
  assert.ok(result.rows.slice(1).every((row) => !row.quality));
  assert.doesNotMatch(JSON.stringify(result), /internal-provider-response/);
});

test('cancelling unified media preserves exit results, cancels queued quality and holds the job lock for cleanup', async (t) => {
  const started = deferred();
  const cleaned = deferred();
  let qualityCalls = 0;
  const { service, source } = driver(t, {
    annotate: true,
    async probe() {
      return { ip: '192.0.2.25', latencyMs: 2 };
    },
    async mediaProbe(_node, { signal }) {
      started.resolve();
      try {
        await setTimeout(10_000, undefined, { signal });
      } catch {
        await cleaned.promise;
        throw new Error('probe stopped');
      }
    },
    async checkQualityBatch() {
      qualityCalls += 1;
      return { ip: '192.0.2.25' };
    },
  });
  source('A', [node(1), node(2), node(3)]);
  const { job } = service.startUpdate();
  await started.promise;
  assert.throws(() => service.cancelUpdate({ id: 'stale' }), { status: 404 });
  assert.equal(service.cancelUpdate({ id: job.id }).job.status, 'cancelled');
  assert.throws(() => service.startUpdate(), { status: 409 });
  let state = service.view();
  assert.equal(state.updateJob.stages.exit.status, 'completed');
  assert.equal(state.updateJob.stages.media.status, 'cancelled');
  assert.equal(state.updateJob.stages.quality.status, 'cancelled');
  assert.ok(
    state.rows.every(
      ({ status, mediaState }) => status === 'success' && mediaState === 'cancelled',
    ),
  );
  assert.equal(qualityCalls, 0);
  cleaned.resolve();
  await setImmediate();
  state = service.view();
  assert.equal(state.updateJob.completed, 3);
  assert.equal(state.updateJob.status, 'cancelled');
});

test('a later exit change invalidates recent quality for the same node', async (t) => {
  let exitIp = '192.0.2.1';
  const { service, source } = driver(t, {
    async probe() {
      return { ip: exitIp, latencyMs: 0 };
    },
    async checkQualityBatch() {
      return { ip: '192.0.2.41', fraudScore: 1 };
    },
  });
  source('A', [node(1)]);
  service.startUpdate();
  assert.equal((await updated(service)).rows[0].quality.ip, '192.0.2.41');
  exitIp = '192.0.2.2';
  service.start();
  const { rows } = await finished(service);
  assert.equal(rows[0].exitIp, '192.0.2.2');
  assert.equal(rows[0].quality, undefined);
});

test('unified update continues after individual failures and only publishes completed quality on cancel', async (t) => {
  const runningQuality = deferred();
  const qualityCalls = [];
  const { service, source } = driver(t, {
    async probe(proxy) {
      if (proxy.name === 'Test node 1') throw new Error('exit probe fault');
      return { ip: '192.0.2.20', latencyMs: 1 };
    },
    async checkQualityBatch(proxy, { signal }) {
      qualityCalls.push(proxy.name);
      if (proxy.name === 'Test node 2') throw new Error('quality probe fault');
      if (proxy.name === 'Test node 4') {
        runningQuality.resolve();
        await setTimeout(10_000, undefined, { signal });
      }
      return { ip: '192.0.2.20', fraudScore: 1 };
    },
  });
  source('A', [node(1), node(2), node(3), node(4)]);
  service.startUpdate();
  await runningQuality.promise;
  service.cancelUpdate();
  await setImmediate();
  const { updateJob, rows } = service.view();
  assert.equal(updateJob.status, 'cancelled');
  assert.deepEqual(updateJob.stages.exit, {
    total: 4,
    completed: 4,
    ok: 3,
    failed: 1,
    skipped: 0,
    status: 'completed',
  });
  assert.deepEqual(updateJob.stages.quality, {
    total: 4,
    completed: 3,
    ok: 1,
    failed: 1,
    skipped: 1,
    status: 'cancelled',
  });
  assert.equal(updateJob.completed, 7);
  assert.equal(rows[2].quality.ip, '192.0.2.20');
  assert.ok(rows.filter((_, index) => index !== 2).every((row) => !row.quality));
  assert.deepEqual(qualityCalls, ['Test node 2', 'Test node 3', 'Test node 4']);
});

test('quality stays visible throughout a long batch and expires after completion without touching old rows', async (t) => {
  const waiting = deferred();
  const release = deferred();
  const fifteenMinutes = 15 * 60 * 1000;
  const fourteenMinutes = 14 * 60 * 1000;
  let timestamp = 4000;
  const { service, source } = driver(t, {
    now: () => timestamp,
    async probe() {
      return { ip: '192.0.2.54' };
    },
    async checkQualityBatch(proxy) {
      if (proxy.name === 'Test node 2') {
        waiting.resolve();
        await release.promise;
      }
      return { ip: '192.0.2.54', fraudScore: 2 };
    },
  });
  source('A', [node(1), node(2), node(3)]);
  const ids = service.view().rows.map(({ id }) => id);
  const checkedAt = new Date(timestamp).toISOString();
  service.startUpdate({ nodeIds: ids.slice(0, 2) });
  await waiting.promise;
  timestamp += fifteenMinutes + 60000;
  assert.equal(service.view().rows[0].quality.checkedAt, checkedAt);
  release.resolve();
  await updated(service);

  timestamp += fourteenMinutes;
  assert.deepEqual(
    service.view().rows.map(({ quality }) => Boolean(quality)),
    [true, true, false],
  );
  service.startUpdate({ nodeIds: [ids[2]] });
  await updated(service);

  timestamp += 60_000;
  assert.deepEqual(
    service.view().rows.map(({ quality }) => Boolean(quality)),
    [false, false, true],
  );
  timestamp += fourteenMinutes;
  assert.ok(service.view().rows.every(({ quality }) => !quality));
});

test('node rows preserve valid timezone names and safely classify their source', async (t) => {
  const locations = new Map([
    ['192.0.2.1', { timezone: 'Asia/Tokyo', timezoneSource: 'mmdb' }],
    ['192.0.2.2', { timezone: 'America/Indiana/Indianapolis', timezoneSource: 'coordinates' }],
    ['192.0.2.3', { timezone: 'GMT', timezoneSource: 'mmdb' }],
    ['192.0.2.4', { timezone: 'UTC', timezoneSource: 'unrecognized' }],
    ['192.0.2.5', { timezone: 'Mars/Unknown', timezoneSource: 'coordinates' }],
    ['192.0.2.6', { timezone: 'Asia/' + 'X'.repeat(130), timezoneSource: 'mmdb' }],
    ['192.0.2.7', { timezone: 'file:///path', timezoneSource: 'mmdb' }],
    ['192.0.2.8', { timezone: 'Etc/GMT+5', timezoneSource: 'coordinates' }],
    ['192.0.2.9', {}],
  ]);
  const { service, source } = driver(t, {
    async probe({ name }) {
      return { ip: '192.0.2.' + name.split(' ').at(-1), latencyMs: 10 };
    },
    async locate(ip) {
      return locations.get(ip);
    },
  });
  source(
    'A',
    Array.from({ length: locations.size }, (_, index) => node(index + 1)),
  );
  assert.ok(
    service.view().rows.every(({ timezone, timezoneSource }) => !timezone && !timezoneSource),
  );
  service.start();
  const result = await finished(service);
  assert.deepEqual(
    result.rows.map(({ timezone, timezoneSource }) => [timezone, timezoneSource]),
    [
      ['Asia/Tokyo', 'mmdb'],
      ['America/Indiana/Indianapolis', 'coordinates'],
      ['GMT', 'mmdb'],
      ['UTC', null],
      [null, null],
      [null, null],
      [null, null],
      ['Etc/GMT+5', 'coordinates'],
      [null, null],
    ],
  );
});

test('unified update requires an exit probe even when downstream providers are configured', (t) => {
  const { service, source } = driver(t, {
    annotate: true,
    async mediaProbe() {
      assert.fail('Media should not be called');
    },
    async checkQualityBatch() {
      assert.fail('Quality should not be called');
    },
  });
  source('A', [node(1)]);
  assert.equal(service.view().mediaAvailable, true);
  assert.equal(service.view().ipPureBatchAvailable, true);
  assert.throws(() => service.startUpdate(), { status: 503 });
  assert.equal(service.view().updateJob, null);
});

test('unified update skips all downstream work after all exits fail, yet completes progress', async (t) => {
  const calls = [];
  const { service, source } = driver(t, {
    annotate: true,
    async probe({ name }) {
      if (name === 'Test node 1') throw new Error('cannot connect');
      return { ip: 'not an IP address' };
    },
    async locate() {
      calls.push('location');
    },
    async mediaProbe() {
      calls.push('media');
    },
    async checkQualityBatch() {
      calls.push('quality');
    },
  });
  source('A', [node(1), node(2)]);
  service.startUpdate();
  const { updateJob, rows } = await updated(service);
  assert.deepEqual(calls, []);
  assert.equal(updateJob.completed, 6);
  assert.equal(updateJob.total, 6);
  assert.equal(updateJob.skipped, 4);
  assert.equal(updateJob.failed, 2);
  assert.equal(updateJob.ok, 0);
  assert.deepEqual(updateJob.stages.media, {
    services: ['netflix', 'disney', 'openai', 'claude', 'gemini'],
    total: 2,
    completed: 2,
    ok: 0,
    failed: 0,
    skipped: 2,
    status: 'completed',
  });
  assert.deepEqual(updateJob.stages.quality, {
    total: 2,
    completed: 2,
    ok: 0,
    failed: 0,
    skipped: 2,
    status: 'completed',
  });
  for (const row of rows) {
    assert.equal(row.status, 'failed');
    assert.equal(row.downstreamSkipped, true);
    assert.equal(row.mediaState, 'unchecked');
    assert.equal(row.quality, undefined);
  }
});

test('unified update uses only successful exits from this run and preserves skipped rows’ historical details', async (t) => {
  let phase = 'original';
  const calls = [];
  const { service, source } = driver(t, {
    annotate: true,
    async probe({ name }) {
      if (phase === 'later' && name === 'Test node 1') throw new Error('new connection failure');
      return { ip: '192.0.2.' + name.split(' ').at(-1), latencyMs: 10 };
    },
    async locate(ip) {
      calls.push(['location', ip]);
      return { country: 'US' };
    },
    async mediaProbe({ name }, { services }) {
      calls.push(['media', name, ...services]);
      return { netflix: { status: 'reachable', detail: phase } };
    },
    async checkQualityBatch({ name }) {
      calls.push(['quality', name]);
      return { ip: '192.0.2.' + name.split(' ').at(-1), fraudScore: phase === 'original' ? 1 : 2 };
    },
  });
  const record = source('A', [node(1), node(2)]);
  source('B', [node(3)]);
  const ids = service.view(record.id).rows.map(({ id }) => id);
  service.editTags({
    nodeIds: [ids[0]],
    playback: { service: 'netflix', confirmed: true, region: 'US' },
  });
  service.startUpdate({ sourceId: record.id });
  const earlier = (await updated(service)).rows.find(({ id }) => id === ids[0]);
  assert.equal(earlier.quality.fraudScore, 1);
  assert.equal(earlier.attributes.media.netflix.probe.detail, 'original');

  phase = 'later';
  calls.length = 0;
  service.startUpdate({ sourceId: record.id, nodeIds: ids });
  const { updateJob, rows } = await updated(service);
  const failed = rows.find(({ id }) => id === ids[0]);
  const succeeded = rows.find(({ id }) => id === ids[1]);
  assert.deepEqual(calls, [
    ['location', '192.0.2.2'],
    ['media', 'Test node 2', 'netflix', 'disney', 'openai', 'claude', 'gemini'],
    ['quality', 'Test node 2'],
  ]);
  assert.equal(updateJob.completed, updateJob.total);
  assert.equal(updateJob.skipped, 2);
  assert.equal(failed.downstreamSkipped, true);
  assert.equal(failed.mediaState, earlier.mediaState);
  assert.deepEqual(failed.quality, earlier.quality);
  assert.deepEqual(failed.attributes.media, earlier.attributes.media);
  assert.equal(succeeded.downstreamSkipped, undefined);
  assert.equal(succeeded.quality.fraudScore, 2);
  assert.equal(rows.find(({ sourceId }) => sourceId !== record.id).status, 'unchecked');

  phase = 'recovered';
  service.startUpdate({ sourceId: record.id, nodeIds: [ids[0]] });
  assert.equal(
    (await updated(service)).rows.find(({ id }) => id === ids[0]).downstreamSkipped,
    undefined,
  );
});

test('a configured single worker bounds a full source refresh', async (t) => {
  let active = 0,
    peak = 0;
  const { service, source } = driver(t, {
    concurrency: 1,
    async probe() {
      active++;
      peak = Math.max(peak, active);
      await setTimeout(5);
      active--;
      return { ip: '203.0.113.2', latencyMs: 10 };
    },
  });
  const record = source('Constrained', [node(1), node(2), node(3)]);
  const result = await service.checkSource(record.id);
  assert.equal(result.total, 3);
  assert.equal(result.failed, 0);
  assert.equal(peak, 1);
});
