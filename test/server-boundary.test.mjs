import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { createApp } from '../src/app.mjs';
import { createDownloadServer } from '../src/http/download-server.mjs';

test('SSH management has its own origin and cookie while the public listener serves downloads only', async (t) => {
  const origin = 'http://127.0.0.1:18787';
  const app = createApp({
    dataPath: ':memory:',
    schedule: false,
    password: 'fixture-password',
    publicBase: 'https://subscriptions.example.com',
    adminBase: origin,
    upstream: { homeOnline: async () => false },
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const downloads = createDownloadServer(app);
  downloads.listen(0, '127.0.0.1');
  await once(downloads, 'listening');
  t.after(async () => {
    await new Promise((resolve) => downloads.close(resolve));
    await new Promise((resolve) => app.close(resolve));
  });
  const admin = 'http://127.0.0.1:' + app.address().port;
  const publicBase = 'http://127.0.0.1:' + downloads.address().port;
  const login = await fetch(admin + '/api/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ password: 'fixture-password' }),
  });
  assert.equal(login.status, 200);
  const setCookie = login.headers.get('set-cookie');
  assert.doesNotMatch(setCookie, /; Secure/);
  const cookie = setCookie.split(';')[0];
  const state = await (await fetch(admin + '/api/state', { headers: { cookie } })).json();
  assert.equal(state.publicBase, 'https://subscriptions.example.com');
  assert.equal((await fetch(admin + '/api/state')).status, 401);
  const foreign = await fetch(admin + '/api/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://subscriptions.example.com' },
    body: JSON.stringify({ password: 'fixture-password' }),
  });
  assert.equal(foreign.status, 403);

  const send = (path, body) =>
    fetch(admin + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, origin },
      body: JSON.stringify(body),
    });
  await send('/api/sources', {
    name: 'Fixture',
    content: JSON.stringify([
      {
        name: 'Test',
        type: 'ss',
        server: 'relay.example.com',
        port: 443,
        cipher: 'aes-128-gcm',
        password: 'fixture',
      },
    ]),
  });
  assert.equal((await send('/api/profiles/default/publish', {})).status, 200);
  assert.equal((await send('/api/shares', { name: 'Fixture', platform: 'clash' })).status, 201);
  const updated = await (await fetch(admin + '/api/state', { headers: { cookie } })).json();
  const share = updated.shares[0].path;
  for (const path of [
    '/',
    '/api/state',
    '/api/session',
    '/js/app.js',
    '/healthz',
    '/share/../api/state',
  ]) {
    assert.equal((await fetch(publicBase + path, { headers: { cookie } })).status, 404, path);
  }
  assert.equal((await fetch(publicBase + share, { method: 'POST' })).status, 404);
  assert.equal((await fetch(publicBase + share, { method: 'HEAD' })).status, 200);
  assert.equal((await fetch(publicBase + share)).status, 200);
});
