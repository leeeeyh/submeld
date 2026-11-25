import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout } from 'node:timers/promises';
import test from 'node:test';
import { parse } from 'yaml';
import { createApp } from '../src/app.mjs';

const node = (name) => ({
  name,
  type: 'ss',
  server: name.toLowerCase() + '.example.com',
  port: 443,
  cipher: 'aes-128-gcm',
  password: 'fixture',
});

test('refresh probes the complete source, filters only exports and reintroduces recovered nodes', async (t) => {
  let release;
  let pending = new Promise((resolve) => {
    release = resolve;
  });
  let recovered = false;
  let allFailed = false;
  const calls = [];
  const fetched = [];
  const app = createApp({
    dataPath: ':memory:',
    schedule: false,
    upstream: {
      homeOnline: async () => false,
      async fetchText(url) {
        fetched.push(url);
        return {
          text: JSON.stringify([
            node(url.includes('a.example') ? 'Good' : 'Unscreened'),
            ...(url.includes('a.example') ? [node('Bad')] : []),
          ]),
          url,
          headers: {},
        };
      },
    },
    async exitProbe(entry) {
      calls.push(entry.name);
      await pending;
      if (allFailed || (entry.name === 'Bad' && !recovered)) throw new Error('Fixture failure');
      return { ip: '192.0.2.1', latencyMs: 10 };
    },
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => new Promise((resolve) => app.close(resolve)));
  const base = 'http://127.0.0.1:' + app.address().port;
  const send = (path, method = 'GET', body) =>
    fetch(base + path, {
      method,
      headers: body && { 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
  const state = async () => (await send('/api/state')).json();
  async function until(predicate) {
    for (let i = 0; i < 200; i += 1) {
      const value = await state();
      if (predicate(value)) return value;
      await setTimeout(10);
    }
    assert.fail('Refresh or publication did not settle');
  }
  const b = await (
    await send('/api/sources', 'POST', { name: 'B', url: 'https://b.example/sub' })
  ).json();
  const baseline = await until(
    (s) => s.profiles[0].active && !s.sources[0].busy && !s.profiles[0].busy,
  );
  const path = baseline.profiles[0].path;
  const exported = async () => parse(await (await send(path)).text()).proxies;
  assert.equal(baseline.sources[0].hideFailedNodes, false);
  const a = await (
    await send('/api/sources', 'POST', {
      name: 'A',
      url: 'https://a.example/sub',
      hideFailedNodes: true,
    })
  ).json();
  await until((s) => s.sources.find((x) => x.id === a.id)?.connectivityPending);
  assert.equal((await send('/api/profiles/default/publish', 'POST', {})).status, 409);
  assert.equal((await exported()).length, 1);
  release();
  pending = null;
  const first = await until(
    (s) =>
      !s.sources.some((x) => x.busy) &&
      !s.profiles[0].busy &&
      s.sources.find((x) => x.id === a.id)?.connectivity?.total === 2,
  );
  assert.equal(first.sources.find((x) => x.id === a.id).count, 2);
  assert.equal(first.sources.find((x) => x.id === a.id).exportCount, 1);
  assert.equal((await exported()).length, 2);
  const rows = (await (await send('/api/advanced/node-status')).json()).rows;
  assert.equal(rows.length, 3);
  assert.equal(rows.find((x) => x.name === 'Bad').status, 'failed');
  assert.ok(!calls.includes('Unscreened'));

  recovered = true;
  await send('/api/sources/' + a.id + '/refresh', 'POST', {});
  await until(
    (s) =>
      !s.sources.some((x) => x.busy) &&
      !s.profiles[0].busy &&
      s.sources.find((x) => x.id === a.id)?.exportCount === 2,
  );
  assert.equal(fetched.filter((url) => url.includes('a.example')).length, 2);
  assert.equal(calls.filter((name) => name === 'Bad').length, 2);
  assert.equal((await exported()).length, 3);

  allFailed = true;
  await send('/api/sources/' + a.id + '/refresh', 'POST', {});
  await until(
    (s) =>
      !s.sources.some((x) => x.busy) &&
      !s.profiles[0].busy &&
      s.sources.find((x) => x.id === a.id)?.exportCount === 0,
  );
  assert.equal((await exported()).length, 1);
  const configB = await (await send('/api/sources/' + b.id)).json();
  assert.equal(
    (
      await send('/api/sources/' + b.id, 'PUT', {
        ...configB,
        urls: configB.urls.join('\n'),
        enabled: false,
      })
    ).status,
    200,
  );
  await until((s) => !s.profiles[0].busy && s.profiles[0].active.total === 0);
  assert.equal((await exported()).length, 0);
  const share = await (
    await send('/api/shares', 'POST', { name: 'Nodes', platform: 'clash', includeConfig: false })
  ).json();
  const links = (await state()).shares;
  const only = parse(await (await send(links.find((x) => x.id === share.id).path)).text());
  assert.deepEqual(only.proxies, []);

  const probesBeforeDisabling = calls.length;
  const configA = await (await send('/api/sources/' + a.id)).json();
  assert.equal(
    (
      await send('/api/sources/' + a.id, 'PUT', {
        ...configA,
        urls: configA.urls.join('\n'),
        hideFailedNodes: false,
      })
    ).status,
    200,
  );
  await until((s) => !s.profiles[0].busy && s.profiles[0].active.total === 2);
  assert.equal((await exported()).length, 2);
  assert.equal(calls.length, probesBeforeDisabling);
});
