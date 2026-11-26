import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { openStore } from '../src/storage/store.mjs';
import { probeRouting } from '../src/services/probe-routing.mjs';
import { nodeStatusService } from '../src/services/node-status.mjs';
import { nodeAttributesService } from '../src/services/node-attributes.mjs';
import { ippureService } from '../src/services/ippure.mjs';

const node = {
  name: 'Fixture',
  type: 'ss',
  server: 'node.example',
  port: 443,
  cipher: 'aes-128-gcm',
  password: 'fixture',
};

test('per-source home routing covers exits, media and quality without leaking tunnel settings into nodes', async (t) => {
  const store = openStore(':memory:');
  const attributes = nodeAttributesService({ store });
  t.after(() => store.close());
  let online = true;
  const calls = [];
  const routing = probeRouting({
    store,
    homeProxy: 'socks5h://127.0.0.1:1080',
    homeOnline: async () => online,
  });
  function source(name, probeRoute) {
    const record = store.create('source', { name, enabled: true, probeRoute });
    store.saveSnapshot('source', record, { nodes: [node] });
    return record;
  }
  const home = source('Home', 'home');
  const cloud = source('Cloud', 'cloud');
  const callback = (stage) =>
    routing.wrap(async (entry, options) => {
      calls.push({ stage, sourceId: options.sourceId, home: options.upstreamProxy });
      assert.equal(entry['dialer-proxy'], undefined);
      if (stage === 'media')
        return { netflix: { status: 'reachable' }, disney: { status: 'reachable' } };
      return { ip: '203.0.113.6', latencyMs: 12, fraudScore: 10 };
    });
  const service = nodeStatusService({
    store,
    attributes,
    probe: callback('exit'),
    mediaProbe: callback('media'),
    checkQuality: callback('manual'),
    checkQualityBatch: callback('quality'),
  });
  t.after(() => service.stop());
  service.startUpdate();
  for (let i = 0; i < 100 && service.view().updateJob.status === 'running'; i++)
    await setTimeout(5);
  assert.equal(service.view().updateJob.status, 'completed');
  assert.equal(service.view().updateJob.failed, 0);
  const homeRow = service.view(home.id).rows[0];
  await service.checkIppure({ nodeId: homeRow.id });
  assert.equal(calls.filter((c) => c.sourceId === home.id).length, 4);
  assert.ok(
    calls.filter((c) => c.sourceId === home.id).every((c) => c.home === 'socks5h://127.0.0.1:1080'),
  );
  assert.ok(calls.filter((c) => c.sourceId === cloud.id).every((c) => !c.home));

  const samples = attributes.describe(home.id, node).stability;
  online = false;
  const before = calls.length;
  service.start({ sourceId: home.id });
  for (let i = 0; i < 100 && service.view().job.status === 'running'; i++) await setTimeout(5);
  assert.equal(calls.length, before);
  assert.equal(service.view(home.id).rows[0].status, 'unavailable');
  assert.deepEqual(attributes.describe(home.id, node).stability, samples);
  await assert.rejects(service.checkSource(home.id), { status: 503 });
  assert.equal(calls.length, before);
  online = true;
  const interrupted = routing.wrap(async () => {
    online = false;
    throw new Error('private diagnostic');
  });
  await assert.rejects(interrupted(node, { sourceId: home.id }), { code: 'PROBE_HOME_OFFLINE' });
  const udp = store.create('source', { name: 'UDP', probeRoute: 'home' });
  store.saveSnapshot('source', udp, { nodes: [{ ...node, type: 'hysteria2' }] });
  assert.equal(service.view(udp.id).rows[0].status, 'unsupported');
});

test('IPPure standalone and serialized batch preserve source routing and tunnel-offline errors', async (t) => {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const record = store.create('source', { name: 'Home', probeRoute: 'home' });
  store.saveSnapshot('source', record, { nodes: [node], exportKey: 'fixture' });
  let online = true;
  let time = 10000;
  const calls = [];
  const routing = probeRouting({
    store,
    homeProxy: 'socks5h://127.0.0.1:1080',
    homeOnline: async () => online,
  });
  const service = ippureService({
    store,
    batchAuthorized: true,
    now: () => time,
    probe: routing.wrap(async (entry, options) => {
      calls.push(options);
      return { ip: '203.0.113.6' };
    }),
  });
  await service.check({ sourceId: record.id, nodeIndex: 0, version: 'fixture' });
  time += 3001;
  await service.checkBatchNode(node, { sourceId: record.id });
  assert.ok(calls.every((c) => c.upstreamProxy === 'socks5h://127.0.0.1:1080'));
  online = false;
  time += 3001;
  await assert.rejects(service.check({ sourceId: record.id, nodeIndex: 0, version: 'fixture' }), {
    code: 'PROBE_HOME_OFFLINE',
  });
  assert.equal(calls.length, 2);
});

test('the shared probe limit covers different providers and cancellation releases queued work', async (t) => {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const routing = probeRouting({ store, concurrency: 1 });
  let active = 0,
    peak = 0,
    started = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const first = routing.wrap(async () => {
    started++;
    active++;
    peak = Math.max(peak, active);
    await gate;
    active--;
    return 'first';
  });
  const second = routing.wrap(async () => {
    started++;
    active++;
    peak = Math.max(peak, active);
    active--;
    return 'second';
  });
  const running = first({});
  const abort = new AbortController();
  const cancelled = second({}, { signal: abort.signal });
  const waiting = second({});
  await setTimeout(5);
  assert.equal(started, 1);
  abort.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  release();
  assert.deepEqual(await Promise.all([running, waiting]), ['first', 'second']);
  assert.equal(peak, 1);
  assert.equal(started, 2);
  assert.throws(() => probeRouting({ store, concurrency: 0 }), { status: 400 });
});
