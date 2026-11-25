import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { createApp } from '../src/app.mjs';
import { createDownloadServer } from '../src/http/download-server.mjs';

test('passwordless SSH management still permits token downloads and rejects public management', async (t) => {
  const app = createApp({
    dataPath: ':memory:',
    schedule: false,
    publicBase: 'https://subscriptions.example.com',
    adminBase: 'http://127.0.0.1:18787',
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
  const session = await (await fetch(admin + '/api/session')).json();
  assert.deepEqual(session, { authenticated: true, passwordRequired: false });
  const post = (path, body) =>
    fetch(admin + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:18787' },
      body: JSON.stringify(body),
    });
  await post('/api/sources', {
    name: 'Fixture',
    content: 'ss://YWVzLTEyOC1nY206Zml4dHVyZQ@relay.example.com:443#Fixture',
  });
  assert.equal((await post('/api/profiles/default/publish', {})).status, 200);
  assert.equal((await post('/api/shares', { name: 'Fixture', platform: 'clash' })).status, 201);
  const workspace = await (await fetch(admin + '/api/state')).json();
  const path = workspace.shares[0].path;
  const status = (url, method = 'GET', host = 'subscriptions.example.com') =>
    new Promise((resolve, reject) => {
      const request = httpRequest(url, { method, headers: { host } }, (response) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode));
      });
      request.on('error', reject);
      request.end();
    });
  assert.equal(await status(publicBase + path), 200);
  assert.equal(await status(publicBase + path, 'HEAD'), 200);
  assert.equal(await status(publicBase + path, 'POST'), 404);
  assert.equal(await status(publicBase + '/share/' + 'x'.repeat(43) + '/config'), 404);
  for (const path of ['/', '/api/state', '/api/session', '/js/app.js', '/share/../api/state']) {
    assert.equal(await status(publicBase + path), 404);
    assert.equal(await status(publicBase + path, 'GET', '127.0.0.1'), 404);
  }
  assert.equal(await status(admin + '/api/state'), 403);
  assert.equal(await status(admin + '/'), 403);
});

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
