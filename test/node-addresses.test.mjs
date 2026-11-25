import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../src/app.mjs';
import { inspectNodeAddresses, nodeAddressResolver } from '../src/services/node-addresses.mjs';

test('batch resolves each distinct host once per family and separates Fake IPs', async () => {
  const nodes = [
    { name: 'One', type: 'ss', server: 'EDGE.example.', password: 'fixture-secret' },
    { name: 'Two', type: 'ss', server: 'edge.example' },
    { name: 'Fake', type: 'ss', server: 'fake.example' },
    { name: 'Broken', type: 'ss', server: 'broken.example' },
    { name: 'Literal', type: 'vless', server: '[2001:db8::2]' },
    { name: 'No endpoint', type: 'direct' },
  ];
  const calls = [];
  const addresses = [];
  const result = await inspectNodeAddresses(nodes, {
    resolver: {
      async resolve(host, { version }) {
        calls.push([host, version]);
        if (host === 'broken.example')
          throw Object.assign(new Error('private diagnostic'), { code: 'ETIMEOUT' });
        if (host === 'fake.example')
          return version === 4 ? ['198.18.12.3', '198.19.1.1'] : ['fdfe:dcba:9876::3'];
        return version === 4 ? ['203.0.113.3', '203.0.113.3', '198.18.16.1'] : ['2001:db8::2'];
      },
    },
    databases: { country: false, asn: true },
    metadata(ip) {
      addresses.push(ip);
      return { ip, country: null, asn: { number: 64500, organization: 'Fixture Network' } };
    },
  });

  assert.equal(result.totalNodes, 6);
  assert.equal(result.distinctHosts, 4);
  assert.deepEqual(
    result.rows.map(({ status }) => status),
    ['partial', 'partial', 'fake-ip', 'unresolved', 'resolved', 'no-host'],
  );
  assert.equal(calls.length, 6);
  assert.deepEqual(new Set(addresses), new Set(['203.0.113.3', '2001:db8::2']));
  assert.equal(addresses.length, 2);
  assert.deepEqual(result.rows[2].fakeIps, ['198.18.12.3', '198.19.1.1', 'fdfe:dcba:9876::3']);
  assert.deepEqual(result.rows[3].issues[0], { family: 'IPv4', message: 'DNS 查询超时' });
  assert.doesNotMatch(JSON.stringify(result), /fixture-secret|private diagnostic/);
});

test('public DNS queries use the selected family, suppress ECS, and keep local names local', async () => {
  const requests = [];
  const resolver = nodeAddressResolver('google', {
    request: async (url, options) => {
      requests.push(url);
      assert.equal(url.origin, 'https://dns.google');
      assert.equal(url.searchParams.get('edns_client_subnet'), '0.0.0.0/0');
      assert.equal(options.redirect, 'error');
      return Response.json({
        Status: 0,
        Answer: [
          { type: 5, data: 'cname.example.com.' },
          { type: 28, data: '2001:db8::2' },
        ],
      });
    },
  });
  const signal = AbortSignal.timeout(2_000);
  assert.deepEqual(await resolver.resolve('edge.example.com', { record: 28 }, signal), [
    '2001:db8::2',
  ]);
  assert.equal(requests[0].searchParams.get('type'), '28');
  await assert.rejects(resolver.resolve('router.home.arpa', { record: 1 }, signal), {
    code: 'PRIVATE_HOST',
  });
  assert.equal(requests.length, 1);
});

test('authenticated batch route uses the snapshot and leaves it byte-for-byte unchanged', async (t) => {
  const node = {
    name: 'Literal',
    server: '203.0.113.8',
    port: 443,
    type: 'ss',
    cipher: 'aes-128-gcm',
    password: 'unchanged-fixture',
  };
  const server = createApp({
    dataPath: ':memory:',
    schedule: false,
    password: 'password-fixture',
    advancedOptions: { countryDbPath: '/unavailable/submeld-test.mmdb' },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, cookie) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(cookie && { cookie }) },
      body: JSON.stringify(body),
    });
  assert.equal((await post('/api/advanced/node-addresses', {})).status, 401);
  const login = await post('/api/session', { password: 'password-fixture' });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const created = await post(
    '/api/sources',
    { name: 'Fixture', content: JSON.stringify([node]) },
    cookie,
  );
  const { id } = await created.json();
  const state = async () =>
    fetch(base + '/api/state', { headers: { cookie } }).then((r) => r.json());
  let before;
  for (let i = 0; i < 50; i += 1) {
    before = await state();
    if (before.profiles[0].active && !before.sources[0].busy) break;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  const profileUrl = base + before.profiles[0].path;
  const published = await fetch(profileUrl).then((r) => r.text());
  const response = await post('/api/advanced/node-addresses', { sourceId: id }, cookie);
  assert.equal(response.status, 200);
  const answer = await response.json();
  assert.equal(answer.resolver, 'system');
  assert.deepEqual(answer.rows[0].ipv4, [{ ip: node.server, country: null, asn: null }]);
  assert.match(answer.metadataIssues[0], /MMDB/);
  assert.doesNotMatch(JSON.stringify(answer), /unchanged-fixture/);
  const after = await state();
  assert.deepEqual(after.sources, before.sources);
  assert.equal(await fetch(profileUrl).then((r) => r.text()), published);
});
