import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { parse } from 'yaml';
import { createApp } from '../src/app.mjs';
import {
  buildClash,
  explainDomain,
  mergeNodes,
  validateRouting,
  yamlText,
} from '../src/domain/clash-profile.mjs';

const node = (name, server) => ({
  name,
  server,
  type: 'ss',
  port: 443,
  cipher: 'aes-128-gcm',
  password: 'fixture',
});

const hongKong = node('HK Test', 'hk.example');
const unitedStates = node('US Test', 'us.example');

function groupDefaults(profile) {
  return new Map(profile['proxy-groups'].map(({ name, proxies }) => [name, proxies[0]]));
}

test('the QX preset supplies distinct service selectors and region-aware defaults', () => {
  const routing = validateRouting({}, 'qx');
  const profile = buildClash([hongKong, unitedStates], 'qx', { routing });
  const defaults = groupDefaults(profile);
  for (const name of ['Speedtest', 'Apple', 'Microsoft', '漏网之鱼']) {
    assert.equal(defaults.get(name), 'DIRECT', name);
  }
  for (const name of [
    'AI 服务',
    'Telegram',
    'Google',
    'YouTube',
    'Netflix',
    'Disney+',
    'TikTok',
    'Spotify',
    'GitHub',
    '国际社交',
    '流媒体',
  ]) {
    assert.equal(defaults.get(name), '海外代理', name);
  }
  assert.equal(defaults.get('Google Voice'), '🇺🇸 美国测速');
  const noUs = buildClash([hongKong], 'qx', { routing });
  assert.equal(groupDefaults(noUs).get('Google Voice'), '海外代理');
  const noRegions = buildClash([hongKong, unitedStates], 'qx', { routing, regions: false });
  assert.equal(groupDefaults(noRegions).get('Google Voice'), '海外代理');
});

test('the QX preset matches user exceptions and specific services before broad rules', () => {
  const routing = validateRouting(
    { exceptions: [{ match: 'exact', domain: 'voice.google.com', target: 'direct' }] },
    'qx',
  );
  const profile = buildClash([unitedStates], 'qx', { routing });
  const plain = buildClash([unitedStates], 'qx');
  const { rules } = profile;
  assert.equal(explainDomain(rules, 'voice.google.com').target, 'DIRECT');
  for (const [domain, group] of [
    ['voice.google.com', 'Google Voice'],
    ['gemini.google.com', 'AI 服务'],
    ['accounts.google.com', 'Google'],
    ['www.youtube.com', 'YouTube'],
    ['www.netflix.com', 'Netflix'],
    ['www.disneyplus.com', 'Disney+'],
    ['www.tiktok.com', 'TikTok'],
    ['open.spotify.com', 'Spotify'],
    ['www.speedtest.net', 'Speedtest'],
    ['github.com', 'GitHub'],
    ['telegram.org', 'Telegram'],
  ]) {
    assert.equal(explainDomain(plain.rules, domain).target, group, domain);
  }

  const exception = rules.indexOf('DOMAIN,voice.google.com,DIRECT');
  const voice = rules.findIndex((rule) =>
    /^(?:DOMAIN|DOMAIN-SUFFIX),[^,]+,Google Voice$/.test(rule),
  );
  const youtube = rules.findIndex((rule) => /^GEOSITE,[^,]+,YouTube$/.test(rule));
  const google = rules.findIndex((rule) => /^GEOSITE,[^,]+,Google$/.test(rule));
  const googleLiteral = rules.indexOf('DOMAIN-SUFFIX,googleapis.com,Google');
  const broadRoutes = ['GEOSITE,cn,DIRECT', 'GEOSITE,geolocation-!cn,海外代理'];
  assert.ok(exception >= 0 && exception < voice, 'the local override precedes Google Voice');
  assert.ok(
    youtube >= 0 && youtube < Math.min(google, googleLiteral),
    'YouTube GeoSite precedes broad Google matches',
  );
  for (const rule of broadRoutes) {
    const index = rules.indexOf(rule);
    assert.ok(index > Math.max(voice, google) && index < rules.length - 1, rule);
  }
  assert.equal(rules.at(-1), 'MATCH,漏网之鱼');
  assert.equal(Object.hasOwn(profile, 'rule-providers'), false);
});

test('QX-only group names are reserved without losing a node or breaking its dialer references', () => {
  const batches = [
    {
      name: 'Fixture',
      nodes: [
        node('YouTube', 'one.example'),
        { ...node('Relay', 'two.example'), 'dialer-proxy': 'YouTube' },
      ],
    },
  ];
  const qx = mergeNodes(batches, 'qx');
  assert.equal(qx.length, 2);
  assert.notEqual(qx[0].name, 'YouTube');
  assert.equal(qx[1]['dialer-proxy'], qx[0].name);
  for (const preset of ['smart', 'proxy']) {
    const merged = mergeNodes(batches, preset);
    assert.equal(merged[0].name, 'YouTube', preset);
    assert.equal(merged[1]['dialer-proxy'], 'YouTube', preset);
  }

  const routing = { tagGroup: { name: 'YouTube', tag: 'fixture' } };
  assert.throws(() => validateRouting(routing, 'qx'), /重名/);
  assert.equal(validateRouting(routing, 'smart').tagGroup.name, 'YouTube');
});

test('the QX preset is exposed in workspace state and can be previewed, published, and rolled back', async (t) => {
  const server = createApp({
    dataPath: ':memory:',
    schedule: false,
    upstream: { homeOnline: async () => false },
    validateClash: async () => 'fixture',
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = (path, method = 'GET', body) =>
    fetch(new URL(path, base), {
      method,
      headers: body && { 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
  const state = async () => (await api('/api/state')).json();

  const created = await api('/api/sources', 'POST', {
    name: 'Fixture',
    content: yamlText([unitedStates, node('YouTube', 'youtube.example')]),
  });
  assert.equal(created.status, 201);
  let workspace;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    workspace = await state();
    if (workspace.profiles[0].active) break;
    await setTimeout(10);
  }
  const initial = workspace.profiles[0];
  assert.ok(initial.active);
  assert.ok(workspace.presets.some(({ id }) => id === 'qx'));
  const { servicesByPreset } = workspace.routing;
  assert.ok(Array.isArray(servicesByPreset.smart));
  assert.deepEqual(servicesByPreset.proxy, []);
  const voice = servicesByPreset.qx.find(([, label]) => label === 'Google Voice');
  assert.ok(voice);

  const published = async () => (await api(initial.path)).text();
  const before = await published();
  const draft = {
    id: initial.id,
    name: initial.name,
    sources: null,
    preset: 'qx',
    routing: { services: { [voice[0]]: 'direct' } },
  };
  const preview = await api('/api/profiles/preview', 'POST', draft);
  assert.equal(preview.status, 200);
  const voicePreview = (await preview.json()).groups.find(({ name }) => name === 'Google Voice');
  assert.equal(voicePreview.default, 'DIRECT');
  const path = `/api/profiles/${initial.id}`;
  assert.equal((await api(path, 'PUT', draft)).status, 200);
  const edited = (await state()).profiles.find(({ id }) => id === initial.id);
  assert.equal(edited.preset, 'qx');
  assert.equal(edited.routing.services[voice[0]], 'direct');
  assert.equal(await published(), before);

  assert.equal((await api(`${path}/publish`, 'POST')).status, 200);
  const publishedQx = parse(await published());
  assert.equal(groupDefaults(publishedQx).get('Google Voice'), 'DIRECT');
  assert.equal(publishedQx.rules.at(-1), 'MATCH,漏网之鱼');
  assert.equal(publishedQx.proxies.length, 2);
  assert.ok(publishedQx.proxies.every(({ name }) => name !== 'YouTube'));

  const rollback = await api(`${path}/rollback`, 'POST', { versionId: initial.active.id });
  assert.equal(rollback.status, 200);
  assert.equal(await published(), before);
});
