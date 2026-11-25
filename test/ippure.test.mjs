import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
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
