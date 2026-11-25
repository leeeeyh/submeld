import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout } from 'node:timers/promises';
import { parse } from 'yaml';
import { createApp } from '../src/app.mjs';
import { AppError } from '../src/domain/errors.mjs';

const node = {
  name: '香港 Demo',
  type: 'ss',
  server: 'hk.example.com',
  port: 443,
  cipher: 'aes-128-gcm',
  password: 'fake-password',
};

async function workspace(t, options = {}) {
  const server = createApp({ dataPath: ':memory:', schedule: false, ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(
    () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  async function call(path, options = {}) {
    const response = await fetch(new URL(path, base), {
      method: options.method,
      headers: {
        ...(cookie && { cookie }),
        ...(options.data && { 'content-type': 'application/json' }),
        ...options.headers,
      },
      body: options.data ? JSON.stringify(options.data) : undefined,
    });
    const raw = await response.text();
    const body = response.headers.get('content-type')?.includes('application/json')
      ? JSON.parse(raw)
      : raw;
    return { body, status: response.status, headers: response.headers };
  }
  async function inspect(predicate) {
    for (let tries = 0; tries < 75; tries += 1) {
      const { body } = await call('/api/state');
      if (predicate(body)) return body;
      await setTimeout(15);
    }
    assert.fail('Workspace state did not settle');
  }
  return {
    call,
    inspect,
    setCookie: (value) => {
      cookie = value;
    },
  };
}

test('cloud denial falls back to home, refresh failure retains last good full export', async (t) => {
  let available = true;
  const attempts = [];
  const { call, inspect } = await workspace(t, {
    upstream: {
      homeOnline: async () => available,
      async fetchText(url, { route }) {
        attempts.push(route);
        if (route === 'cloud') throw new AppError('上游返回 HTTP 403', 502);
        if (!available) throw new AppError('家宽通道未连接', 502);
        return {
          text: JSON.stringify({ proxies: [node] }),
          url,
          headers: { 'subscription-userinfo': 'total=107374182400; download=123' },
        };
      },
    },
  });
  const created = await call('/api/sources', {
    method: 'POST',
    data: { url: 'https://example.com/sub?token=secret', route: 'auto' },
  });
  assert.equal(created.status, 201);
  const id = created.body.id;
  const state = await inspect((value) => value.sources?.[0]?.lastUpdated);
  assert.deepEqual(attempts, ['cloud', 'home']);
  assert.equal(state.sources[0].lastRoute, 'home');
  assert.ok(!JSON.stringify(state).includes('token=secret'));
  assert.ok(!JSON.stringify(state).includes(node.password));
  const link = state.profiles[0].path;
  const output = await call(link);
  assert.equal(output.status, 200);
  assert.match(output.headers.get('subscription-userinfo'), /total=/);
  const contents = parse(output.body);
  assert.deepEqual(contents.proxies, [node]);
  assert.ok(contents['proxy-groups'].length >= 6);
  assert.equal(contents.rules.at(-1), 'MATCH,海外代理');

  available = false;
  await call(`/api/sources/${id}/refresh`, { method: 'POST' });
  const failed = await inspect((value) => value.sources?.[0]?.error);
  assert.equal(failed.sources[0].count, 1);
  assert.equal((await call(link)).body, output.body);
  await call('/api/profiles/default/rotate', { method: 'POST' });
  assert.equal((await call(link)).status, 404);
});

test('an in-flight refresh cannot replace data after editing the source', async (t) => {
  let finishOld;
  const old = new Promise((resolve) => {
    finishOld = resolve;
  });
  const { call, inspect } = await workspace(t, {
    upstream: {
      homeOnline: async () => false,
      async fetchText(url) {
        if (url.endsWith('/old')) await old;
        const name = url.endsWith('/old') ? 'Old' : 'New';
        return { text: JSON.stringify({ proxies: [{ ...node, name }] }), url, headers: {} };
      },
    },
  });
  const {
    body: { id },
  } = await call('/api/sources', { method: 'POST', data: { url: 'https://example.com/old' } });
  await call(`/api/sources/${id}`, { method: 'PUT', data: { url: 'https://example.com/new' } });
  await call(`/api/sources/${id}/refresh`, { method: 'POST' });
  const state = await inspect((value) => value.sources?.[0]?.lastUpdated);
  finishOld();
  await setTimeout(20);
  assert.equal(parse((await call(state.profiles[0].path)).body).proxies[0].name, 'New');
});

test('file templates, login protection and workspace import use their normal API routes', async (t) => {
  const { call, inspect, setCookie } = await workspace(t, { password: 'test-password' });
  assert.equal((await call('/api/state')).status, 401);
  const login = await call('/api/session', { method: 'POST', data: { password: 'test-password' } });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  setCookie(cookie);
  assert.equal(
    (
      await call('/api/sources', {
        method: 'POST',
        headers: { origin: 'https://other.example' },
        data: {},
      })
    ).status,
    403,
  );
  const sample = await call('/api/sources', {
    method: 'POST',
    data: { content: JSON.stringify({ proxies: [node] }) },
  });
  assert.equal(sample.status, 201);
  await inspect((state) => state.sources?.[0]?.lastUpdated);
  assert.equal(
    (
      await call('/api/files', {
        method: 'POST',
        data: { kind: 'mihomo', name: 'preset.yaml', content: 'mixed-port: 7891' },
      })
    ).status,
    201,
  );
  const { body: state } = await call('/api/state');
  setCookie('');
  const profile = await call(state.profiles[0].path);
  const file = await call(state.files[0].path);
  assert.equal(profile.status, 200);
  assert.equal(file.status, 200);
  assert.equal(parse(file.body)['mixed-port'], 7891);
  setCookie(cookie);
  const { body: backup } = await call('/api/archive');
  assert.equal(backup.source.length, 1);
  assert.equal(backup.file.length, 1);
  assert.equal(
    (
      await call('/api/archive', {
        method: 'POST',
        data: { ...backup, file: [{ config: { name: '' } }] },
      })
    ).status,
    400,
  );
  assert.equal((await call('/api/state')).body.sources.length, 1);
  const restore = await call('/api/archive', { method: 'POST', data: backup });
  assert.equal(restore.status, 201);
  assert.deepEqual(restore.body, { source: 1, profile: 1, file: 1, sync: 0 });
});

test('protects file links with age without changing the default subscription', async (t) => {
  const age = await import('age-encryption');
  const identity = await age.generateIdentity();
  const ageRecipients = await age.identityToRecipient(identity);
  const { call } = await workspace(t);
  const created = await call('/api/files', {
    method: 'POST',
    data: { name: 'private.yaml', content: 'private-content', ageRecipients },
  });
  assert.equal(created.status, 201);
  const state = (await call('/api/state')).body;
  const output = await call(state.files[0].path);
  assert.equal(output.status, 200);
  assert.ok(!output.body.includes('private-content'));
  assert.match(output.headers.get('content-disposition'), /private\.yaml\.age/);
  const decrypt = new age.Decrypter();
  decrypt.addIdentity(identity);
  assert.equal(await decrypt.decrypt(age.armor.decode(output.body), 'text'), 'private-content');
  assert.match(state.profiles[0].path, /clash\.yaml$/);
});
