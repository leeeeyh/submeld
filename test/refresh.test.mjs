import assert from 'node:assert/strict';
import test from 'node:test';
import { AppError } from '../src/domain/errors.mjs';
import { refreshScheduler } from '../src/services/scheduler.mjs';
import { subscriptionService } from '../src/services/subscriptions.mjs';
import { openStore } from '../src/storage/store.mjs';

const oldA = 'https://a.example.com/old?token=private-upstream-token';
const newA = 'https://a.example.com/new?token=private-upstream-token';
const linkB = 'https://b.example.com/sub';
const baseSubscription = { urls: `${oldA}\n${linkB}`, name: 'Synthetic', interval: 0 };

function node(name, server = 'server.example.com') {
  return {
    name,
    server,
    port: 443,
    type: 'ss',
    cipher: 'aes-128-gcm',
    password: 'private-node-password',
  };
}

function upstreamResponse(url, nodes) {
  return { text: JSON.stringify({ proxies: nodes }), url, headers: {} };
}

function makeServices(
  t,
  { upstream, compatibility = { enabled: false }, onChanged, advanced } = {},
) {
  const store = openStore(':memory:');
  const subscriptions = subscriptionService({
    store,
    upstream,
    compatibility,
    onChanged,
    advanced,
  });
  const scheduler = refreshScheduler({
    store,
    subscriptions,
    upstream,
    sync: { run() {} },
    enabled: false,
  });
  t.after(() => {
    scheduler.stop();
    store.close();
  });
  return { store, subscriptions, scheduler };
}

test('refreshes each upstream link independently and keeps its earlier successful data', async (t) => {
  let cycle = 1;
  let publications = 0;
  const { subscriptions } = makeServices(t, {
    upstream: {
      homeOnline: async () => false,
      async fetchText(url) {
        if (cycle === 2 && url === linkB) throw new AppError('上游返回 HTTP 503', 502);
        return upstreamResponse(url, [node(url === linkB ? 'Cached B' : `A v${cycle}`)]);
      },
    },
    onChanged: async () => {
      publications += 1;
    },
  });
  const { id } = subscriptions.create(baseSubscription);
  await subscriptions.refresh(id);
  assert.deepEqual(
    subscriptions.get(id).snapshot.nodes.map(({ name }) => name),
    ['A v1', 'Cached B'],
  );
  cycle = 2;
  await subscriptions.refresh(id);
  const [summary] = subscriptions.list();
  assert.equal(summary.status, 'partial');
  assert.equal(summary.count, 2);
  assert.deepEqual(
    summary.links.map(({ status }) => status),
    ['fresh', 'cached'],
  );
  assert.equal(summary.links[1].attempts[0].status, 503);
  assert.deepEqual(
    subscriptions.get(id).snapshot.nodes.map(({ name }) => name),
    ['A v2', 'Cached B'],
  );
  assert.equal(publications, 2);
  assert.doesNotMatch(JSON.stringify(summary), /private-/);
});

test('resumes only the link waiting for a residential connection, even with automatic refresh disabled', async (t) => {
  let online = false;
  const attempts = [];
  const { subscriptions, scheduler } = makeServices(t, {
    upstream: {
      homeOnline: async () => online,
      async fetchText(url, { route }) {
        attempts.push([url, route]);
        if (url === linkB && route === 'cloud') throw new AppError('上游返回 HTTP 403', 502);
        return upstreamResponse(url, [node(url === linkB ? 'Fetched on home' : 'Already fresh')]);
      },
    },
  });
  const { id } = subscriptions.create({ ...baseSubscription, route: 'auto' });
  await subscriptions.refresh(id);
  await scheduler.tick();
  const [partial] = subscriptions.list();
  assert.equal(partial.waitingForHome, true);
  assert.equal(partial.links[1].status, 'waiting-home');
  assert.deepEqual(
    partial.links[1].attempts.map(({ route, code }) => [route, code]),
    [
      ['cloud', 'http'],
      ['home', 'home-offline'],
    ],
  );
  assert.deepEqual(attempts, [
    [oldA, 'cloud'],
    [linkB, 'cloud'],
  ]);

  online = true;
  await scheduler.tick();
  const [fresh] = subscriptions.list();
  assert.equal(fresh.waitingForHome, false);
  assert.equal(fresh.lastRoute, 'mixed');
  assert.equal(fresh.count, 2);
  assert.deepEqual(
    fresh.links[1].attempts.map(({ route, ok }) => [route, ok]),
    [
      ['cloud', false],
      ['home', false],
      ['home', true],
    ],
  );
  assert.deepEqual(attempts, [
    [oldA, 'cloud'],
    [linkB, 'cloud'],
    [linkB, 'home'],
  ]);
});

test('changing an upstream URL keeps the current candidate until the replacement has usable data', async (t) => {
  let available = false;
  const { subscriptions } = makeServices(t, {
    upstream: {
      homeOnline: async () => false,
      async fetchText(url) {
        if (url === newA && !available) return { text: '<html>Unavailable</html>', url };
        const name = url === oldA ? 'Original A' : url === newA ? 'Replacement A' : 'B';
        return upstreamResponse(url, [node(name)]);
      },
    },
  });
  const { id } = subscriptions.create(baseSubscription);
  await subscriptions.refresh(id);
  subscriptions.edit(id, { ...baseSubscription, urls: `${newA}\n${linkB}` });
  await subscriptions.refresh(id);
  const cached = subscriptions.get(id).snapshot;
  assert.equal(cached.replacementPending, true);
  assert.equal(cached.links[0].issue.code, 'webpage');
  assert.deepEqual(
    cached.nodes.map(({ name }) => name),
    ['Original A', 'B'],
  );

  available = true;
  await subscriptions.refresh(id);
  const replacement = subscriptions.get(id).snapshot;
  assert.equal(replacement.replacementPending, false);
  assert.notEqual(replacement.exportKey, cached.exportKey);
  assert.deepEqual(
    replacement.nodes.map(({ name }) => name),
    ['Replacement A', 'B'],
  );
});

test('read-only preflight converts rejected entries and traces ordered node transformations', async (t) => {
  const config = {
    content: JSON.stringify({
      proxies: [node('Original'), { ...node('Legacy'), type: 'unsupported' }],
    }),
    pipeline: [
      { type: 'rename', value: '^Original$', replacement: 'Renamed' },
      { type: 'drop', value: '^Legacy$' },
    ],
  };
  const { subscriptions, store } = makeServices(t, {
    upstream: { homeOnline: async () => false },
    compatibility: {
      enabled: true,
      async convert(rejected) {
        assert.match(rejected, /Legacy/);
        assert.doesNotMatch(rejected, /Original/);
        return JSON.stringify({ proxies: [node('Legacy')] });
      },
    },
  });
  const result = await subscriptions.preview(config);
  assert.equal(result.count, 1);
  assert.deepEqual(result.links[0].protocols, { ss: 2 });
  assert.equal(result.links[0].format, 'clash-json');
  assert.equal(result.links[0].recovered, 1);
  assert.equal(result.links[0].skipped, 0);
  assert.deepEqual(
    result.trace.map(({ before, after }) => [before, after]),
    [
      [2, 2],
      [2, 1],
    ],
  );
  assert.deepEqual(result.trace[0].renamed, [{ from: 'Original', to: 'Renamed' }]);
  assert.deepEqual(result.trace[1].removed, ['Legacy']);
  assert.doesNotMatch(JSON.stringify(result), /private-node-password/);
  assert.equal(store.list('source').length, 0);
  assert.deepEqual(store.recent(), []);
});

test('a source applies its selected persistent processing module and traces the result', async (t) => {
  const { store, subscriptions } = makeServices(t, {
    upstream: { homeOnline: async () => false },
    advanced: {
      async applyModules(ids, nodes) {
        assert.deepEqual(ids, ['native-module']);
        return nodes.filter(({ name }) => name !== 'Skip');
      },
    },
  });
  store.create('module', { name: 'Fixture module', mode: 'native', steps: [] }, 'native-module');
  const input = {
    content: JSON.stringify({ proxies: [node('Keep'), node('Skip')] }),
    moduleIds: ['native-module'],
  };
  const preview = await subscriptions.preview(input);
  assert.equal(preview.count, 1);
  assert.deepEqual(preview.trace, [
    { type: 'module', before: 2, after: 1, removed: ['Skip'], renamed: [], name: 'Fixture module' },
  ]);
  const { id } = subscriptions.create(input);
  await subscriptions.refresh(id);
  assert.deepEqual(
    subscriptions.get(id).snapshot.nodes.map(({ name }) => name),
    ['Keep'],
  );
  assert.throws(() => subscriptions.create({ ...input, moduleIds: ['unknown-module'] }));
});
