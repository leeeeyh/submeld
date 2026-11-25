import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout } from 'node:timers/promises';
import test from 'node:test';
import { parse } from 'yaml';
import { createApp } from '../src/app.mjs';

const node = (name, port) => ({
  name,
  type: 'ss',
  server: 'fixture.example',
  port,
  cipher: 'aes-128-gcm',
  password: 'fixture',
});

test('multiple profiles isolate sources, drafts, filters, links and version rollback', async (t) => {
  const app = createApp({ dataPath: ':memory:', schedule: false });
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
  const api = async (...args) => {
    const response = await send(...args);
    assert.ok(response.ok, `HTTP ${response.status} on ${args[0]}`);
    return response.json();
  };
  async function settled(predicate) {
    for (let i = 0; i < 150; i++) {
      const s = await api('/api/state');
      if (!s.sources.some((x) => x.busy) && !s.profiles.some((x) => x.busy) && predicate(s))
        return s;
      await setTimeout(10);
    }
    assert.fail('Publication did not settle');
  }
  const a = await api('/api/sources', 'POST', {
    name: 'Alpha',
    content: JSON.stringify([node('Alpha', 443)]),
  });
  await settled((s) => s.profiles[0].active?.total === 1);
  const b = await api('/api/sources', 'POST', {
    name: 'Beta',
    content: JSON.stringify([node('Beta', 8443)]),
  });
  const baseline = await settled((s) => s.profiles[0].active?.total === 2);
  const original = baseline.profiles.find((x) => x.id === 'default');
  const baselineText = await (await send(original.path)).text();
  const created = await api('/api/profiles', 'POST', {
    name: 'AI',
    target: 'mihomo',
    preset: 'qx-regions',
    sources: [a.id],
  });
  let s = await settled((s) => s.profiles.find((x) => x.id === created.id)?.active?.total === 1);
  const first = s.profiles.find((x) => x.id === created.id);
  assert.notEqual(first.path, original.path);
  const filter = { match: 'all', conditions: [{ kind: 'source', value: 'Alpha' }] };
  await api('/api/profiles/' + created.id + '/group-filter', 'POST', { name: '手动选择', filter });
  const copied = await api('/api/profiles/' + created.id + '/copy', 'POST', {});
  assert.notEqual(copied.id, created.id);
  const copyConfig = await api('/api/profiles/' + copied.id);
  assert.deepEqual(copyConfig.sources, [a.id]);
  assert.deepEqual(copyConfig.routing.groupFilters['手动选择'], filter);
  assert.notEqual(copyConfig.token, (await api('/api/profiles/' + created.id)).token);
  assert.equal((await api('/api/profiles/' + copied.id + '/preview?draft=true')).total, 1);
  await api('/api/profiles/' + copied.id + '/publish', 'POST', {});
  const share = await api('/api/shares', 'POST', {
    name: 'AI full',
    resource: copied.id,
    platform: 'clash',
    includeConfig: true,
  });
  const nodesShare = await api('/api/shares', 'POST', {
    name: 'AI nodes',
    resource: copied.id,
    platform: 'clash',
    includeConfig: false,
  });
  s = await api('/api/state');
  const fullPath = s.shares.find((x) => x.id === share.id).path;
  const nodesPath = s.shares.find((x) => x.id === nodesShare.id).path;
  const fullBefore = await (await send(fullPath)).text();
  assert.equal(parse(fullBefore).proxies.length, 1);
  assert.ok(parse(fullBefore)['proxy-groups'].length);
  assert.deepEqual(Object.keys(parse(await (await send(nodesPath)).text())), ['proxies']);
  const edited = {
    ...copyConfig,
    name: 'AI revised',
    sources: [b.id],
    routing: { ...copyConfig.routing, groupFilters: {} },
  };
  await api('/api/profiles/' + copied.id, 'PUT', edited);
  assert.equal(await (await send(fullPath)).text(), fullBefore);
  assert.equal(
    (await api('/api/profiles/' + copied.id + '/preview?draft=true')).nodes[0].name.startsWith(
      'Beta-',
    ),
    true,
  );
  await api('/api/profiles/' + copied.id + '/publish', 'POST', {});
  const fullAfter = await (await send(fullPath)).text();
  assert.notEqual(fullAfter, fullBefore);
  assert.ok(parse(fullAfter).proxies[0].name.startsWith('Beta-'));
  assert.equal(await (await send(original.path)).text(), baselineText);
  s = await api('/api/state');
  const copy = s.profiles.find((x) => x.id === copied.id);
  assert.equal(s.shares.find((x) => x.id === share.id).resource, copied.id);
  await api('/api/profiles/' + copied.id + '/rollback', 'POST', { versionId: copy.versions[1].id });
  assert.equal(await (await send(fullPath)).text(), fullBefore);
  assert.equal(await (await send(original.path)).text(), baselineText);
  assert.equal((await send('/api/profiles/' + copied.id, 'DELETE')).status, 400);
  assert.equal((await send('/api/profiles/default', 'DELETE')).status, 400);
  const another = await api('/api/profiles/' + created.id + '/copy', 'POST', {});
  assert.notEqual((await api('/api/profiles/' + another.id)).name, edited.name);
  await api('/api/profiles/' + another.id, 'DELETE');
  await api('/api/archived', 'POST', { kind: 'profile', id: copied.id });
  assert.equal((await send(fullPath)).status, 404);
  s = await api('/api/state');
  const archived = s.archived.find((x) => x.resource === copied.id);
  await api('/api/archived/' + archived.id + '/restore', 'POST', {});
  assert.equal(await (await send(fullPath)).text(), fullBefore);
  assert.equal(await (await send(original.path)).text(), baselineText);
});
