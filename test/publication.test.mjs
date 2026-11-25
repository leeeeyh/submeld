import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout } from 'node:timers/promises';
import { parse } from 'yaml';
import { createApp } from '../src/app.mjs';
import { AppError } from '../src/domain/errors.mjs';
import { buildClash, explainDomain, validateRouting } from '../src/domain/clash-profile.mjs';
import { yamlText } from '../src/domain/clash-profile.mjs';

const node = (name, server) => ({
  name,
  server,
  type: 'ss',
  port: 443,
  cipher: 'aes-128-gcm',
  password: 'fixture',
});

test('routing serves overrides in order and points unavailable regional defaults to the proxy group', () => {
  const routing = validateRouting({
    services: { ai: 'JP' },
    regions: ['HK'],
    failover: true,
    exceptions: [
      { domain: 'cloud.example', match: 'suffix', target: 'direct' },
      { domain: 'gemini.google.com', match: 'exact', target: 'failover' },
    ],
  });
  const profile = buildClash([node('HK Test', 'one.example')], 'smart', { routing });
  assert.equal(
    profile['proxy-groups'].find(({ name }) => name === 'AI 服务').proxies[0],
    '海外代理',
  );
  assert.equal(profile['proxy-groups'].find(({ name }) => name === '故障切换').type, 'fallback');
  assert.equal(explainDomain(profile.rules, 'update.cloud.example').target, 'DIRECT');
  assert.equal(explainDomain(profile.rules, 'gemini.google.com').target, '故障切换');
  assert.deepEqual(explainDomain(profile.rules, 'unknown.example').unresolved, [
    'GEOSITE',
    'GEOIP',
  ]);
  assert.throws(
    () =>
      validateRouting({
        exceptions: [{ domain: 'evil.example,CHANGE,DIRECT', match: 'exact', target: 'direct' }],
      }),
    /域名/,
  );
});

test('An edited source leaves the active link usable through a failed replacement, publish and rollback', async (t) => {
  let replacementOnline = false;
  let allowValidation = true;
  let validations = 0;
  const upstream = {
    homeOnline: async () => replacementOnline,
    async fetchText(url, { route }) {
      const replacement = url.endsWith('/new');
      if (replacement && route === 'cloud') throw new AppError('源地址只接受家宽', 502);
      return {
        text: yamlText({
          proxies: [node(replacement ? '新节点' : '旧节点', new URL(url).hostname)],
        }),
        url,
        headers: {},
      };
    },
  };
  const server = createApp({
    dataPath: ':memory:',
    schedule: false,
    upstream,
    validateClash: async () => {
      validations += 1;
      if (!allowValidation) throw new AppError('模拟 Mihomo 校验失败', 422);
      return 'mihomo';
    },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const send = (path, method = 'GET', body) =>
    fetch(new URL(path, base), {
      method,
      headers: body && { 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
  const state = async () => (await send('/api/state')).json();
  async function until(predicate) {
    for (let i = 0; i < 75; i += 1) {
      const value = await state();
      if (predicate(value)) return value;
      await setTimeout(10);
    }
    assert.fail('Publish state did not settle');
  }
  const draft = { name: 'Test source', url: 'https://one.example/old', route: 'auto' };
  const { id } = await (await send('/api/sources', 'POST', draft)).json();
  const initial = (await until((value) => value.profiles[0].active)).profiles[0];
  const readProfile = async () => (await send(initial.path)).text();
  const before = await readProfile();
  assert.equal(parse(before).proxies[0].name, '旧节点');

  await send(`/api/sources/${id}`, 'PUT', { ...draft, url: 'https://two.example/new' });
  await send(`/api/sources/${id}/refresh`, 'POST');
  await until((value) => value.sources[0].waitingForHome);
  assert.equal(await readProfile(), before);
  assert.equal((await send('/api/profiles/default/publish', 'POST')).status, 409);

  replacementOnline = true;
  allowValidation = false;
  assert.equal((await send('/api/refresh/home', 'POST')).status, 202);
  await until((value) => value.profiles[0].error.includes('模拟'));
  assert.equal(await readProfile(), before);

  allowValidation = true;
  const fresh = await send('/api/profiles/default/publish', 'POST');
  assert.equal(fresh.status, 200);
  assert.equal(parse(await readProfile()).proxies[0].name, '新节点');
  assert.equal(
    (await send('/api/profiles/default/rollback', 'POST', { versionId: initial.active.id })).status,
    200,
  );
  assert.equal(await readProfile(), before);
  assert.equal((await state()).profiles[0].paused, true);
  assert.equal(validations, 3);
});

test('editing a profile does not replace published policy until explicit publish', async (t) => {
  const server = createApp({ dataPath: ':memory:', schedule: false });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = (path, method = 'GET', data) =>
    fetch(base + path, {
      method,
      headers: data && { 'content-type': 'application/json' },
      body: data && JSON.stringify(data),
    });
  await api('/api/sources', 'POST', { content: yamlText([node('HK Test', 'one.example')]) });
  let profile;
  for (let i = 0; i < 30; i += 1) {
    profile = (await (await api('/api/state')).json()).profiles[0];
    if (profile.active) break;
    await setTimeout(10);
  }
  assert.ok(profile.active);
  const draft = { name: profile.name, sources: null, routing: { services: { ai: 'direct' } } };
  const save = await api('/api/profiles/default', 'PUT', draft);
  assert.equal(save.status, 200);
  const findAi = async () =>
    parse(await (await api(profile.path)).text())['proxy-groups'].find(
      ({ name }) => name === 'AI 服务',
    ).proxies[0];
  assert.equal(await findAi(), '海外代理');
  const preview = await (await api('/api/profiles/preview', 'POST', draft)).json();
  assert.equal(preview.groups.find(({ name }) => name === 'AI 服务').default, 'DIRECT');
  assert.equal((await api('/api/profiles/default/publish', 'POST')).status, 200);
  assert.equal(await findAi(), 'DIRECT');
});
