import assert from 'node:assert/strict';
import test from 'node:test';
import { buildClash, yamlText } from '../src/domain/clash-profile.mjs';
import { parseSubscription } from '../src/domain/parse-nodes.mjs';
import {
  COMPATIBILITY_MATRIX,
  EXTRA_TARGETS,
  compatibilityService,
} from '../src/services/compatibility.mjs';
import { syncService } from '../src/services/sync.mjs';
import { openStore } from '../src/storage/store.mjs';

const proxy = {
  type: 'ss',
  name: 'Osaka Edge',
  server: 'relay.example.com',
  port: 2027,
  cipher: 'aes-128-gcm',
  password: 'fixture',
};
const ss = `ss://${Buffer.from('aes-128-gcm:fixture').toString('base64url')}@relay.example.com:2027#Osaka%20Edge`;
const uuid = '48dba35b-3956-445e-9f41-9639ad929df9';
const vmess = Buffer.from(
  JSON.stringify({
    ps: 'Example VMess',
    add: 'gateway.example.com',
    port: '443',
    id: uuid,
    aid: '0',
    net: 'ws',
    path: '/transport',
    tls: 'tls',
  }),
).toString('base64');
const ssr = Buffer.from(
  `legacy.example.com:8388:origin:aes-256-cfb:plain:${Buffer.from('fixture').toString('base64url')}/?remarks=${Buffer.from('Example SSR').toString('base64url')}`,
).toString('base64url');
const nativeInputs = [
  ['Clash YAML', yamlText({ proxies: [proxy] }), ['ss']],
  ['JSON node list', JSON.stringify([proxy]), ['ss']],
  ['Shadowsocks URI', ss, ['ss']],
  ['ShadowsocksR URI', `ssr://${ssr}`, ['ssr']],
  ['VMess URI', `vmess://${vmess}`, ['vmess']],
  [
    'VLESS URI',
    `vless://${uuid}@gateway.example.com:443?security=tls&type=grpc&serviceName=rpc#Gateway`,
    ['vless'],
  ],
  ['Trojan URI', 'trojan://example@trojan.example.com:443?sni=front.example.com#TLS', ['trojan']],
  [
    'Hysteria 2 URI',
    'hy2://example@quic.example.com:443?sni=front.example.com#QUIC',
    ['hysteria2'],
  ],
  [
    'Hysteria URI',
    'hysteria://relay.example.com:5443?auth=fixture&upmbps=10&downmbps=30#QUIC',
    ['hysteria'],
  ],
  ['AnyTLS URI', 'anytls://fixture@relay.example.com:443?sni=edge.example.com#TLS', ['anytls']],
  [
    'TUIC URI',
    `tuic://${uuid}:fixture@relay.example.com:5443?congestion_control=bbr#TUIC`,
    ['tuic'],
  ],
  [
    'HTTP and SOCKS5 URI',
    'https://fixture:key@relay.example.com:8443#Tunnel\nsocks5://fixture:key@relay.example.com:1080#SOCKS',
    ['http', 'socks5'],
  ],
  [
    'Base64 node list',
    Buffer.from(`${ss}\ntrojan://example@trojan.example.com:443#TLS`).toString('base64'),
    ['ss', 'trojan'],
  ],
];

test('native parser handles the input fixture matrix', () => {
  for (const [name, input, types] of nativeInputs) {
    const parsed = parseSubscription(input);
    assert.deepEqual(
      parsed.nodes.map(({ type }) => type),
      types,
      name,
    );
    assert.equal(parsed.skipped, 0, name);
  }
  const output = yamlText(buildClash([proxy], 'smart'));
  assert.deepEqual(parseSubscription(output).nodes, [proxy]);
  assert.deepEqual(
    COMPATIBILITY_MATRIX.outputs.filter(({ mode }) => mode === 'native').map(({ id }) => id),
    ['mihomo', 'yaml', 'json'],
  );
});

test('compatibility outputs select all declared targets through the adapter', async () => {
  const calls = [];
  const compatibility = compatibilityService('https://compat.example.com/engine/backend', {
    token: 'adapter-fixture',
    request: async (url, options) => {
      const data = JSON.parse(options.body);
      calls.push({ path: url.pathname, data });
      assert.equal(options.headers.authorization, 'Bearer adapter-fixture');
      assert.equal(options.redirect, 'error');
      return Response.json({ status: 'success', data: { par_res: `output for ${data.client}` } });
    },
  });
  const content = JSON.stringify([proxy]);
  for (const [target] of EXTRA_TARGETS) {
    assert.equal(await compatibility.convert(content, target), `output for ${target}`);
  }
  for (const target of COMPATIBILITY_MATRIX.rules) {
    assert.equal(
      await compatibility.convert('DOMAIN-SUFFIX,example.com', target, 'rule'),
      `output for ${target}`,
    );
  }
  assert.equal(
    calls.filter(({ path }) => path === '/engine/backend/api/proxy/parse').length,
    EXTRA_TARGETS.length,
  );
  assert.equal(
    calls.filter(({ path }) => path === '/engine/backend/api/rule/parse').length,
    COMPATIBILITY_MATRIX.rules.length,
  );
  assert.doesNotMatch(JSON.stringify(calls), /adapter-fixture/);
});

test(
  'optional real adapter validates every declared conversion with independent fixtures',
  { skip: !process.env.SUBMELD_TEST_COMPAT_URL },
  async () => {
    const compatibility = compatibilityService(process.env.SUBMELD_TEST_COMPAT_URL, {
      token: process.env.SUBMELD_TEST_COMPAT_TOKEN,
    });
    const yaml = yamlText({ proxies: [proxy] });
    for (const [target] of EXTRA_TARGETS) {
      const output = await compatibility.convert(yaml, target);
      assert.ok(output.trim().length > 8, target);
    }
    for (const target of COMPATIBILITY_MATRIX.rules) {
      const output = await compatibility.convert(
        'DOMAIN-SUFFIX,relay.example.com,PROXY',
        target,
        'rule',
      );
      assert.match(output, /relay\.example\.com/, target);
    }
    const qx =
      'shadowsocks=relay.example.com:2027, method=aes-128-gcm, password=fixture, tag=Osaka Native';
    const mihomo = await compatibility.convert(qx, 'ClashMeta');
    assert.equal(parseSubscription(mihomo).nodes[0].name, 'Osaka Native');
    const processed = await compatibility.process(yaml, [
      {
        type: 'Script Operator',
        args: {
          mode: 'script',
          content:
            'function operator(nodes) { return nodes.map(node => ({ ...node, name: "QA " + node.name })); }',
        },
      },
    ]);
    assert.equal(processed[0]?.name, 'QA Osaka Edge');
  },
);

test('sync exposes a Gist raw URL and a login-only GitLab page without serializing credentials', async (t) => {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const profiles = {
    get: (id) => store.get('profile', id),
    render: () => Promise.resolve({ filename: 'export.yaml', text: 'fixture' }),
  };
  const credentials = { gist: 'gist-fixture-key', gitlab: 'gitlab-fixture-key' };
  const sync = syncService({
    store,
    profiles,
    files: {},
    credentials,
    request: async (url, options) => {
      assert.equal(options.redirect, 'error');
      if (url === 'https://api.github.com/gists') {
        assert.equal(options.headers.authorization, 'Bearer gist-fixture-key');
        assert.equal(JSON.parse(options.body).public, false);
        return Response.json({
          id: '012abc',
          public: false,
          files: {
            'export.yaml': {
              raw_url: 'https://gist.githubusercontent.com/operator/012abc/raw/abcdef/export.yaml',
            },
          },
        });
      }
      assert.equal(url, 'https://gitlab.com/api/v4/snippets');
      assert.equal(options.headers['private-token'], 'gitlab-fixture-key');
      assert.equal(JSON.parse(options.body).visibility, 'private');
      return Response.json({
        id: 1234,
        visibility: 'private',
        raw_url: 'https://gitlab.com/-/snippets/1234/raw',
      });
    },
  });
  const gist = sync.create({
    name: 'Gist',
    kind: 'profile',
    provider: 'gist',
    resource: 'default',
  });
  const snippet = sync.create({
    name: 'GitLab',
    kind: 'profile',
    provider: 'gitlab',
    resource: 'default',
  });
  assert.equal((await sync.run(gist.id)).ok, true);
  assert.equal((await sync.run(snippet.id)).ok, true);

  const jobs = Object.fromEntries(sync.list().map((job) => [job.provider, job.status]));
  assert.equal(jobs.gist.linkAccess, 'link');
  assert.equal(jobs.gist.url, 'https://gist.githubusercontent.com/operator/012abc/raw/export.yaml');
  assert.equal(jobs.gitlab.linkAccess, 'account');
  assert.equal(jobs.gitlab.url, undefined);
  assert.equal(jobs.gitlab.webUrl, 'https://gitlab.com/-/snippets/1234');
  assert.doesNotMatch(JSON.stringify(jobs), /fixture-key/);
});
