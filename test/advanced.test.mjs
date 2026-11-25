import assert from 'node:assert/strict';
import test from 'node:test';
import { advancedService, describeExitLocation } from '../src/services/advanced.mjs';
import { openStore } from '../src/storage/store.mjs';

const node = {
  name: 'SG Edge',
  type: 'ss',
  server: 'relay.example.com',
  port: 443,
  cipher: 'aes-128-gcm',
  password: 'fixture-secret',
};

function workspace(t) {
  const store = openStore(':memory:');
  t.after(() => store.close());
  return store;
}

test('reuses a checked node module in previews and protects referenced definitions', async (t) => {
  const store = workspace(t);
  const advanced = advancedService({ store });
  const module = advanced.createModule({
    name: '节点名称规范',
    steps: JSON.stringify([{ type: 'rename', value: 'Edge$', replacement: 'Speed' }]),
  });
  assert.equal(advanced.modules()[0].stepCount, 1);
  const preview = await advanced.previewModule(module.id, { content: JSON.stringify([node]) });
  assert.deepEqual(preview.nodes, [{ name: 'SG Speed', type: 'ss' }]);
  assert.deepEqual(await advanced.applyModules([module.id], [node]), [
    { ...node, name: 'SG Speed' },
  ]);
  store.create('profile', { name: '引用', moduleIds: [module.id] });
  assert.throws(() => advanced.deleteModule(module.id), /仍在使用/);
  assert.throws(() => advanced.createModule({ name: '格式不对', steps: '[null]' }), /至少需要/);
});

test('HTTP-META scopes the probe to selected nodes and stops its own process', async (t) => {
  const store = workspace(t);
  const source = store.create('source', { name: '节点来源' });
  store.saveSnapshot('source', source, { nodes: [node, { ...node, name: 'Other' }] });
  const calls = [];
  const advanced = advancedService({
    store,
    httpMetaUrl: 'http://127.0.0.1:9876/control',
    httpMetaToken: 'meta-secret',
    request: async (url, options) => {
      calls.push({
        path: url.pathname,
        header: options.headers.authorization,
        body: JSON.parse(options.body),
      });
      switch (url.pathname) {
        case '/control/start':
          return Response.json({ pid: 12396, ports: [50436] });
        case '/control/udp':
          return Response.json({ data: 'ok' });
        case '/control/stop':
          return Response.json({ pid: null });
      }
      return new Response(null, { status: 404 });
    },
  });
  const result = await advanced.testNodes({ sourceId: source.id, names: ['SG Edge'], mode: 'udp' });
  assert.equal(result.totalNodes, 2);
  assert.equal(result.tested, 1);
  assert.equal(result.results[0].ok, true);
  assert.equal(calls[0].body.proxies[0].name, 'submeld-1');
  assert.deepEqual(
    calls.map(({ path }) => path),
    ['/control/start', '/control/udp', '/control/stop'],
  );
  assert.deepEqual(calls[2].body, { pid: [12396] });
  assert.equal(calls[1].header, 'meta-secret');
  assert.doesNotMatch(JSON.stringify(result), /secret/);
  assert.doesNotMatch(JSON.stringify(advanced.status()), /127\.0\.0\.1|secret/);
});

test('HTTP-META cleans up a process if the start response contains invalid ports', async (t) => {
  const store = workspace(t);
  const source = store.create('source', { name: '节点来源' });
  store.saveSnapshot('source', source, { nodes: [node] });
  let stopped = false;
  const advanced = advancedService({
    store,
    httpMetaUrl: 'http://127.0.0.1:9876/',
    request: async (url) => {
      if (url.pathname === '/start') return Response.json({ pid: 532, ports: [70000] });
      stopped = url.pathname === '/stop';
      return Response.json({});
    },
  });
  await assert.rejects(advanced.testNodes({ sourceId: source.id }), /有效的测试端口/);
  assert.equal(stopped, true);
});

test('IP lookup validates addresses and distinguishes unconfigured databases', async (t) => {
  const advanced = advancedService({ store: workspace(t) });
  await assert.rejects(advanced.lookupIp({ ip: 'localhost' }), /IPv4 或 IPv6/);
  await assert.rejects(advanced.lookupIp({ ip: '2001:db8::12' }), { status: 503 });
});

test('exit metadata uses city precision and retains country and ASN from separate databases', () => {
  const country = { iso_code: 'SG' };
  const network = {
    autonomous_system_number: 64500,
    autonomous_system_organization: 'Fixture Network',
  };
  const city = {
    country: { iso_code: 'GB' },
    subdivisions: [{ names: { en: 'England' } }, { names: { en: 'England' } }],
    city: { names: { 'zh-CN': '伦敦', en: 'London' } },
    postal: { code: 'TEST' },
    location: { latitude: 0, longitude: 0, accuracy_radius: 30, time_zone: 'Europe/London' },
  };
  assert.deepEqual(describeExitLocation(city, country, network, 'db-ip'), {
    country: '英国',
    countryCode: 'GB',
    region: 'England',
    city: '伦敦',
    postalCode: 'TEST',
    latitude: 0,
    longitude: 0,
    timezone: 'Europe/London',
    timezoneSource: 'mmdb',
    accuracyRadius: 30,
    asn: 64500,
    organization: 'Fixture Network',
    locationProvider: 'db-ip',
  });
  const fallback = describeExitLocation(undefined, country, network, 'db-ip');
  assert.equal(fallback.country, '新加坡');
  assert.equal(fallback.countryCode, 'SG');
  assert.equal(fallback.city, null);
  assert.equal(fallback.latitude, null);
  assert.equal(fallback.timezone, null);
  assert.equal(fallback.timezoneSource, null);
  assert.equal(fallback.locationProvider, 'mmdb');
});

test('exit timezone falls back to local coordinate lookup when the city database has no valid zone', () => {
  const metadata = describeExitLocation({
    location: {
      latitude: 35.6895,
      longitude: 139.6917,
      time_zone: 'zone not recognized',
    },
  });
  assert.equal(metadata.timezone, 'Asia/Tokyo');
  assert.equal(metadata.timezoneSource, 'coordinates');
  const incomplete = describeExitLocation({ location: { latitude: 35.6895 } });
  assert.equal(incomplete.timezone, null);
});

test('an unreadable optional city database leaves the exit IP check usable', async (t) => {
  const advanced = advancedService({
    store: workspace(t),
    cityDbPath: '/unavailable/submeld-test.mmdb',
  });
  const location = await advanced.lookupExitLocation('2001:db8::12');
  assert.equal(location.city, null);
  assert.equal(location.locationProvider, null);
});

test('webhooks emit failures and recovery without including the upstream error text', async (t) => {
  const payloads = [];
  const advanced = advancedService({
    store: workspace(t),
    webhookUrl: 'https://notifications.example.com/events',
    webhookToken: 'notify-secret',
    request: async (url, options) => {
      assert.equal(url.hostname, 'notifications.example.com');
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.authorization, 'Bearer notify-secret');
      payloads.push(JSON.parse(options.body));
      return new Response(null, { status: 204 });
    },
  });
  const event = {
    kind: 'source',
    ref: 'test-source',
    name: '测试来源',
    message: 'URL sensitive-token',
  };
  await advanced.notify({ ...event, ok: true });
  await advanced.notify({ ...event, ok: false });
  await advanced.notify({ ...event, ok: false });
  await advanced.notify({ ...event, ok: true });
  await advanced.testWebhook();
  assert.deepEqual(
    payloads.map(({ status }) => status),
    ['failed', 'recovered', 'ok'],
  );
  assert.doesNotMatch(JSON.stringify(payloads), /sensitive-token|notify-secret/);
});
