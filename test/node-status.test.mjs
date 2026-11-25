import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate, setTimeout } from 'node:timers/promises';
import { openStore } from '../src/storage/store.mjs';
import { nodeStatusService } from '../src/services/node-status.mjs';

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
  const service = nodeStatusService({ store, ...dependencies });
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
  return { store, service, source };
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
