import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createApp } from '../src/app.mjs';
import { AppError } from '../src/domain/errors.mjs';
import { ippureService } from '../src/services/ippure.mjs';
import { openStore } from '../src/storage/store.mjs';

const node = {
  name: 'Exit fixture',
  type: 'ss',
  server: 'example.com',
  port: 443,
  cipher: 'aes-128-gcm',
  password: 'private-fixture',
};

test('IPPure selection is tied to the source version and submits one node to the probe', async (t) => {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const source = store.create('source', { name: 'Fixture' });
  store.saveSnapshot('source', source, {
    exportKey: 'first',
    nodes: [node, { ...node, type: 'direct' }],
  });
  const calls = [];
  let time = 10_000;
  const service = ippureService({
    store,
    now: () => time,
    probe: async (selected) => {
      calls.push(selected);
      return {
        ip: '203.0.113.4',
        asn: 64501,
        countryCode: 'US',
        fraudScore: 0,
        isResidential: false,
        isBroadcast: true,
        userAgent: 'excluded',
      };
    },
  });
  const available = service.list(source.id);
  assert.deepEqual(
    available.nodes.map(({ supported }) => supported),
    [true, false],
  );
  assert.doesNotMatch(JSON.stringify(available), /private-fixture|example\.com/);
  const request = { sourceId: source.id, version: available.version, nodeIndex: 0 };
  await assert.rejects(service.check({ ...request, version: 'old' }), { status: 409 });
  await assert.rejects(service.check({ ...request, nodeIndex: 1 }), /独立代理入口/);
  const answer = await service.check(request);
  assert.equal(answer.fraudScore, 0);
  assert.equal(answer.isResidential, false);
  assert.equal(answer.region, null);
  assert.doesNotMatch(JSON.stringify(answer), /excluded|private-fixture/);
  assert.deepEqual(calls, [node]);
  await assert.rejects(service.check(request), { status: 429 });
  time += 3001;
  await service.check(request);
  assert.deepEqual(store.get('source', source.id).snapshot.nodes, [
    node,
    { ...node, type: 'direct' },
  ]);
});

test('IPPure quota responses suppress immediate retries and IPv6 has no risk score', async (t) => {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const source = store.create('source', { name: 'Fixture' });
  store.saveSnapshot('source', source, { nodes: [node], exportKey: 'unique' });
  let time = 4000;
  let limited = true;
  const service = ippureService({
    store,
    now: () => time,
    probe: async () => {
      if (limited) {
        const error = new AppError('rate limit', 429);
        error.retryMs = 30_000;
        throw error;
      }
      return { ip: '2001:db8::1', fraudScore: 0 };
    },
  });
  const payload = { sourceId: source.id, version: 'unique', nodeIndex: 0 };
  await assert.rejects(service.check(payload), { status: 429 });
  limited = false;
  time += 10_000;
  await assert.rejects(service.check(payload), { status: 429 });
  time += 20_000;
  const answer = await service.check(payload);
  assert.equal(answer.fraudScore, null);
});

test('IPPure HTTP endpoints select a cached node and need no HTTP-META service', async (t) => {
  const app = createApp({
    dataPath: ':memory:',
    schedule: false,
    advancedOptions: { ipPureProbe: async () => ({ ip: '203.0.113.4', city: 'Example' }) },
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => new Promise((resolve) => app.close(resolve)));
  const base = `http://127.0.0.1:${app.address().port}`;
  const post = (path, input) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
  const { id } = await (
    await post('/api/sources', { name: 'Mock', content: JSON.stringify([node]) })
  ).json();
  let listing;
  for (let i = 0; i < 20; i += 1) {
    listing = await fetch(base + '/api/advanced/ippure-nodes/' + id).then((response) =>
      response.json(),
    );
    if (listing.nodes.length) break;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  const result = await post('/api/advanced/ippure-exit', {
    sourceId: id,
    version: listing.version,
    nodeIndex: 0,
  });
  assert.equal(result.status, 200);
  assert.equal((await result.json()).city, 'Example');
  const state = await fetch(base + '/api/state').then((response) => response.json());
  assert.equal(state.advanced.ipPure, true);
  assert.equal(state.advanced.httpMeta, false);
});

test('per-row IPPure is authenticated and shares the manual rate limit without automatic lookups', async (t) => {
  let qualityCalls = 0;
  let batchCalls = 0;
  const password = 'test-administrator';
  const app = createApp({
    password,
    dataPath: ':memory:',
    schedule: false,
    exitProbe: async () => {
      batchCalls += 1;
      return { ip: '192.0.2.9', latencyMs: 20 };
    },
    advancedOptions: {
      ipPureProbe: async (selected) => {
        qualityCalls += 1;
        assert.equal(selected.password, node.password);
        return {
          ip: '2001:db8::1',
          asn: 64501,
          asOrganization: 'Example Company',
          fraudScore: 43,
          isResidential: false,
          isBroadcast: false,
          userAgent: 'excluded',
        };
      },
    },
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => new Promise((resolve) => app.close(resolve)));
  const base = `http://127.0.0.1:${app.address().port}`;
  const statusPath = '/api/advanced/node-status';
  const post = (path, body, headers = {}) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  const login = await post('/api/session', { password });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const auth = { cookie };
  const { id } = await (
    await post('/api/sources', { name: 'Fixture', content: JSON.stringify([node]) }, auth)
  ).json();
  const getStatus = () => fetch(base + statusPath, { headers: auth }).then((res) => res.json());
  async function waitForStatus(predicate) {
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const view = await getStatus();
      if (predicate(view)) return view;
      await new Promise((resolve) => setTimeout(resolve, 12));
    }
    assert.fail('Node status was not ready');
  }
  const listing = await waitForStatus((view) => view.rows.length === 1);
  const { id: nodeId } = listing.rows[0];
  assert.equal(listing.ipPureAvailable, true);
  assert.doesNotMatch(JSON.stringify(listing), /private-fixture|fraudScore/);
  assert.equal(qualityCalls, 0);

  assert.equal((await post(statusPath, {}, auth)).status, 202);
  await waitForStatus((view) => view.job?.status === 'completed');
  assert.equal(batchCalls, 1);
  assert.equal(qualityCalls, 0);
  const endpoint = statusPath + '/ippure';
  assert.equal((await post(endpoint, { nodeId })).status, 401);
  assert.equal(
    (await post(endpoint, { nodeId }, { ...auth, origin: 'https://another.example' })).status,
    403,
  );
  assert.equal((await post(endpoint, { nodeId: 'A'.repeat(43) }, auth)).status, 409);
  assert.equal(qualityCalls, 0);

  const response = await post(endpoint, { nodeId, node: { server: 'ignore.example' } }, auth);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.id, nodeId);
  assert.equal(result.ip, '2001:db8::1');
  assert.equal(result.fraudScore, null);
  assert.equal(result.isResidential, false);
  assert.equal(result.isBroadcast, false);
  assert.equal(result.asOrganization, 'Example Company');
  assert.ok(Number.isFinite(Date.parse(result.checkedAt)));
  assert.doesNotMatch(JSON.stringify(result), /private-fixture|excluded|ignore\.example/);
  assert.equal(qualityCalls, 1);

  const manual = await fetch(base + '/api/advanced/ippure-nodes/' + id, { headers: auth }).then(
    (res) => res.json(),
  );
  const throttled = await post(
    '/api/advanced/ippure-exit',
    { sourceId: id, nodeIndex: 0, version: manual.version },
    auth,
  );
  assert.equal(throttled.status, 429);
  assert.equal(qualityCalls, 1);
  assert.doesNotMatch(JSON.stringify(await getStatus()), /fraudScore|Example Company/);
});

test('IPPure probe failures expose only a generic message and still enforce cooldown', async (t) => {
  const store = openStore(':memory:');
  t.after(() => store.close());
  let time = 4000;
  const service = ippureService({
    store,
    now: () => time,
    async probe() {
      throw new AppError('socks5://name:private-fixture@example.com:99', 502);
    },
  });
  await assert.rejects(service.checkNode(node), {
    message: '所选节点无法连接 IPPure 或未返回有效结果',
    status: 502,
  });
  time += 1000;
  await assert.rejects(service.checkNode(node), { status: 429 });
});

test('IPPure batch requires explicit authorization and a probe', () => {
  const probe = async () => ({ ip: '203.0.113.4' });
  assert.equal(ippureService({ probe }).checkBatchNode, undefined);
  assert.equal(ippureService({ probe, batchAuthorized: 'true' }).checkBatchNode, undefined);
  assert.equal(ippureService({ batchAuthorized: true }).checkBatchNode, undefined);
  assert.equal(typeof ippureService({ probe, batchAuthorized: true }).checkBatchNode, 'function');
});

test('authorized IPPure queries execute one at a time and share manual spacing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  const release = Promise.withResolvers();
  const calls = [];
  const service = ippureService({
    batchAuthorized: true,
    async probe({ name }) {
      calls.push({ name, at: Date.now() });
      if (name === node.name) await release.promise;
      return { ip: '203.0.113.4' };
    },
  });
  const manual = service.checkNode(node);
  const batch = [
    service.checkBatchNode({ ...node, name: 'First' }),
    service.checkBatchNode({ ...node, name: 'Second' }),
  ];
  await assert.rejects(service.checkNode(node), { status: 409 });
  assert.equal(calls.length, 1);
  release.resolve();
  await manual;
  await setImmediate();
  await assert.rejects(service.checkNode(node), { status: 429 });
  t.mock.timers.tick(2_999);
  await setImmediate();
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  await batch[0];
  await setImmediate();
  assert.equal(calls.length, 2);
  t.mock.timers.tick(3_000);
  await batch[1];
  assert.deepEqual(calls, [
    { name: node.name, at: 10_000 },
    { name: 'First', at: 13_000 },
    { name: 'Second', at: 16_000 },
  ]);
});

test('IPPure quota blocks current and incoming batch calls for the provider Retry-After', async () => {
  let time = 10_000;
  let calls = 0;
  const service = ippureService({
    batchAuthorized: true,
    now: () => time,
    async probe() {
      calls += 1;
      if (calls === 1) {
        const error = new AppError('upstream detail private-fixture', 429);
        error.retryMs = 56_000;
        throw error;
      }
      return { ip: '203.0.113.4' };
    },
  });
  const quota = {
    code: 'IPPURE_RATE_LIMIT',
    status: 429,
    retryMs: 56_000,
    message: 'IPPure 返回请求频率限制，请稍后再试',
  };
  await Promise.all([
    assert.rejects(service.checkBatchNode(node), quota),
    assert.rejects(service.checkBatchNode(node), quota),
  ]);
  time += 55_000;
  await assert.rejects(service.checkBatchNode(node), { ...quota, retryMs: 1_000 });
  await assert.rejects(service.checkNode(node), { status: 429 });
  assert.equal(calls, 1);
  time += 1_000;
  assert.equal((await service.checkBatchNode(node)).ip, '203.0.113.4');
  assert.equal(calls, 2);
});

test('IPPure batch cancels waiting work and holds the active guard until cleanup', async () => {
  let time = 10_000;
  const active = new AbortController();
  const queued = new AbortController();
  const cooldown = new AbortController();
  const cleanup = Promise.withResolvers();
  const cancellation = { name: 'AbortError', status: 409, message: '已取消 IPPure 出口检测' };
  const calls = [];
  const service = ippureService({
    batchAuthorized: true,
    now: () => time,
    async probe(_node, { signal } = {}) {
      calls.push(signal);
      if (signal) {
        await once(signal, 'abort');
        await cleanup.promise;
        throw new Error('upstream detail private-fixture');
      }
      return { ip: '203.0.113.4' };
    },
  });
  const stopped = assert.rejects(
    service.checkBatchNode(node, { signal: active.signal }),
    cancellation,
  );
  const skipped = assert.rejects(
    service.checkBatchNode(node, { signal: queued.signal }),
    cancellation,
  );
  queued.abort('private-fixture');
  await skipped;
  active.abort('private-fixture');
  await assert.rejects(service.checkNode(node), { status: 409 });
  cleanup.resolve();
  await stopped;
  const delayed = assert.rejects(
    service.checkBatchNode(node, { signal: cooldown.signal }),
    cancellation,
  );
  cooldown.abort('private-fixture');
  await delayed;
  assert.deepEqual(calls, [active.signal]);
  time += 3_000;
  assert.equal((await service.checkNode(node)).ip, '203.0.113.4');
});
