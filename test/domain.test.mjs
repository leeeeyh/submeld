import test from 'node:test';
import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { parse } from 'yaml';
import { parseSubscription } from '../src/domain/parse-nodes.mjs';
import { buildClash, mergeNodes, yamlText } from '../src/domain/clash-profile.mjs';
import { runPipeline, validatePipeline } from '../src/domain/processors.mjs';
import { createPublicLookup, subscriptionUrl } from '../src/services/fetch-upstream.mjs';

const hk = {
  name: '香港 01',
  type: 'ss',
  server: 'hk.example.com',
  port: 443,
  cipher: 'aes-128-gcm',
  password: 'fixture',
};
const jp = { ...hk, name: '日本 01', server: 'jp.example.com' };

test('accepts YAML, plaintext links and Base64 with coherent protocol fields', () => {
  const key = Buffer.from('aes-128-gcm:binary-test').toString('base64url');
  const links = [
    `ss://${key}@hk.example.com:443#香港%2001`,
    'vless://6c04eb49-141f-4126-8c00-798372e5b433@jp.example.com:443?security=tls&type=ws&sni=jp.example.com&path=%2Frelay#日本%2001',
  ].join('\n');
  for (const input of [links, Buffer.from(links).toString('base64')]) {
    const result = parseSubscription(input);
    assert.equal(result.skipped, 0);
    assert.equal(result.nodes[0].password, 'binary-test');
    assert.equal(result.nodes[1]['ws-opts'].path, '/relay');
    assert.equal(result.nodes[1].servername, 'jp.example.com');
  }

  const parsed = parseSubscription(
    yamlText({
      proxies: [hk, { name: 'Invalid', type: 'no-such-type' }],
      'proxy-providers': { extra: { type: 'http', url: 'https://example.com/nodes' } },
    }),
  );
  assert.deepEqual(parsed.nodes, [hk]);
  assert.equal(parsed.skipped, 1);
  assert.equal(parsed.providers.length, 1);
});

test('reserves built-ins, deduplicates across sources and keeps group references valid', () => {
  const nodes = mergeNodes([
    { name: 'A', nodes: [hk, { ...jp, name: 'DIRECT' }] },
    {
      name: 'B',
      nodes: [
        { ...hk, name: '重复节点' },
        { ...jp, name: '香港 01', port: 8443 },
      ],
    },
  ]);
  assert.equal(nodes.length, 3);
  assert.equal(new Set(nodes.map(({ name }) => name)).size, 3);
  assert.ok(!nodes.some(({ name }) => name === 'DIRECT'));
  const result = parse(yamlText(buildClash(nodes, 'smart')));
  const references = new Set([
    'DIRECT',
    ...[...result.proxies, ...result['proxy-groups']].map(({ name }) => name),
  ]);
  for (const group of result['proxy-groups'])
    assert.ok(group.proxies.every((name) => references.has(name)));
  assert.ok(result.rules.includes('GEOSITE,cn,DIRECT'));
  assert.equal(result.rules.at(-1), 'MATCH,海外代理');
});

test('pipeline applies ordered mutations without changing upstream node data', async () => {
  const pipeline = validatePipeline([
    { type: 'region', value: 'HK, CN' },
    { type: 'rename', value: '01$', replacement: '边缘' },
    { type: 'set', value: '{"udp":true}' },
  ]);
  assert.deepEqual(await runPipeline([hk, jp], pipeline), [
    { ...hk, name: '香港 边缘', udp: true },
  ]);
  assert.throws(() => validatePipeline([{ type: 'keep', value: '(' }]), /正则/);
});

test('only accepts HTTP(S) upstreams and rejects local address literals', () => {
  for (const address of [
    'http://127.1/abc',
    'http://169.254.169.254',
    'https://[::ffff:10.0.0.1]',
    'http://api.localhost/',
    'file:///etc/hosts',
    'https://a:b@example.com',
  ]) {
    assert.throws(() => subscriptionUrl(address));
  }
  assert.equal(subscriptionUrl('https://example.com/sub#local').href, 'https://example.com/sub');
});

test('Fake IP is opt-in for hostname resolution and leaves private addresses blocked', async () => {
  const lookup = (addresses, allowFakeIp) =>
    promisify(
      createPublicLookup({
        allowFakeIp,
        resolve: (_host, _options, callback) =>
          callback(
            null,
            addresses.map((address) => ({ address, family: 4 })),
          ),
      }),
    )('provider.example.com', { all: true });

  await assert.rejects(lookup(['198.18.16.145'], false), /Fake IP/);
  assert.deepEqual(await lookup(['198.18.16.145'], true), [
    { address: '198.18.16.145', family: 4 },
  ]);
  await assert.rejects(lookup(['198.18.16.145', '127.0.0.1'], true), /非公网/);
  await assert.rejects(lookup(['198.19.0.1'], true), /非公网/);
  assert.throws(() => subscriptionUrl('https://198.18.16.145/'), /公网/);
});

test('omits invalid chained proxies without leaving dangling references in the export', () => {
  const nodes = mergeNodes([
    {
      name: 'Test',
      nodes: [
        hk,
        { ...hk, name: 'Through HK', 'dialer-proxy': hk.name, port: 8443 },
        { ...hk, name: 'Missing', 'dialer-proxy': 'Nothing', port: 8444 },
        { ...hk, name: 'Through missing', 'dialer-proxy': 'Missing', port: 8445 },
        { ...hk, name: 'Cycle A', 'dialer-proxy': 'Cycle B', port: 8446 },
        { ...hk, name: 'Cycle B', 'dialer-proxy': 'Cycle A', port: 8447 },
      ],
    },
  ]);
  assert.deepEqual(
    nodes.map((proxy) => proxy.name),
    [hk.name, 'Through HK'],
  );
  assert.equal(nodes[1]['dialer-proxy'], hk.name);
});
