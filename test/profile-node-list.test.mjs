import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout } from 'node:timers/promises';
import test from 'node:test';
import { createApp } from '../src/app.mjs';
import { profileGroupDetails } from '../public/js/views.js';

test('node-only profiles expose every published node and preserve membership after draft edits', async (t) => {
  const app = createApp({ dataPath: ':memory:', schedule: false });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => new Promise((resolve) => app.close(resolve)));
  const base = 'http://127.0.0.1:' + app.address().port;
  async function api(path, body, method = 'POST') {
    const response = await fetch(base + '/api/' + path, {
      method: body ? method : 'GET',
      headers: { 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    assert.equal(response.ok, true);
    return response.json();
  }
  const source = await api('sources', {
    name: 'Fixture source',
    content: JSON.stringify(Array.from({ length: 125 }, (_, index) => ({
      name: 'Fixture ' + index, type: 'ss', server: 'example.com',
      port: 10000 + index, cipher: 'aes-128-gcm', password: 'fictional',
    }))),
  });
  for (let i = 0; i < 100; i++) {
    if ((await api('state')).sources.every((s) => !s.busy)) break;
    await setTimeout(10);
  }
  const config = { name: 'Nodes only', target: 'yaml', sources: [source.id] };
  const profile = await api('profiles', config);
  for (let i = 0; i < 100; i++) {
    if ((await api('state')).profiles.find((p) => p.id === profile.id)?.active) break;
    await setTimeout(10);
  }
  await api('profiles/' + profile.id, { ...config, sources: [] }, 'PUT');
  const preview = await api('profiles/' + profile.id + '/preview');
  assert.equal(preview.nodeDetails.length, 125);
  assert.equal(preview.groups.length, 0);
  assert.ok(preview.nodeDetails.every((n) => n.sourceName === 'Fixture source' && n.protocol === 'ss'));
  assert.ok(preview.nodeDetails.every((n) => !('password' in n) && !('server' in n)));
  const nodes = new Map(preview.nodeDetails.map((n) => [n.name, n]));
  const detail = profileGroupDetails({ name: '', members: [...nodes.keys()] }, nodes, 2);
  assert.equal((detail.markup.match(/<th scope="row">/g) ?? []).length, 25);
  assert.match(detail.markup, /第 3 \/ 3 页/);
  assert.match(detail.markup, /未检测/);
});
