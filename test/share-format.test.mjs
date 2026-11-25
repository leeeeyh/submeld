import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { armor, Decrypter, generateIdentity, identityToRecipient } from 'age-encryption';
import { parse } from 'yaml';
import { createApp } from '../src/app.mjs';
import { sharingService } from '../src/services/sharing.mjs';
import { newToken, openStore } from '../src/storage/store.mjs';

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test('Clash and QX device links use only the default profile’s last published snapshot', async (t) => {
  const requests = [];
  const adapter = createServer(async (request, response) => {
    const body = [];
    for await (const chunk of request) body.push(chunk);
    const input = JSON.parse(Buffer.concat(body));
    const nodes = parse(input.data).proxies;
    requests.push({
      path: request.url,
      client: input.client,
      types: nodes.map(({ type }) => type),
    });
    const par_res = nodes
      .filter(({ type }) => type === 'ss')
      .map(({ name, server, port }) => `shadowsocks=${server}:${port}, tag=${name}`)
      .join('\n');
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ status: 'success', data: { par_res } }));
  });
  const base = await listen(
    t,
    createApp({
      dataPath: ':memory:',
      password: 'a-test-administrator',
      schedule: false,
      compatibilityUrl: await listen(t, adapter),
    }),
  );
  const send = (path, method, data, cookie) =>
    fetch(base + path, {
      method,
      headers: {
        ...((data && { 'content-type': 'application/json' }) || {}),
        ...(cookie && { cookie }),
      },
      body: data && JSON.stringify(data),
    });
  const login = await send('/api/session', 'POST', { password: 'a-test-administrator' });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const admin = (path, method = 'GET', body) => send(path, method, body, cookie);
  const publicationPath = '/api/profiles/default/publish';
  const created = await admin('/api/sources', 'POST', {
    name: 'Fixture',
    content: JSON.stringify([
      {
        type: 'ss',
        name: 'SS fixture',
        server: 'relay.example',
        port: 443,
        cipher: 'aes-128-gcm',
        password: 'fixture',
      },
      {
        type: 'tuic',
        name: 'TUIC fixture',
        server: 'relay.example',
        port: 444,
        uuid: '01234567-89ab-4cde-8faa-fedcba987654',
        password: 'fixture',
      },
    ]),
  });
  assert.equal(created.status, 201);
  for (let i = 0; i < 50; i += 1) {
    const preview = await admin('/api/profiles/default/preview').then((res) => res.json());
    if (preview.total === 2) break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal((await admin(publicationPath, 'POST', {})).status, 200);

  const identity = await generateIdentity();
  const recipients = await identityToRecipient(identity);
  const options = [
    { name: 'Clash standalone' },
    { name: 'Clash nodes', platform: 'clash', includeConfig: false },
    { name: 'Quantumult X', platform: 'qx' },
    { name: 'Encrypted', platform: 'clash', ageRecipients: recipients },
  ];
  assert.equal((await send('/api/shares', 'POST', options[0])).status, 401);
  for (const body of options) {
    const response = await admin('/api/shares', 'POST', body);
    assert.equal(response.status, 201);
  }
  assert.equal(
    (
      await admin('/api/shares', 'POST', {
        name: 'Wrong type',
        platform: 'qx',
        includeConfig: true,
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await admin('/api/shares', 'POST', {
        name: 'Wrong profile',
        resource: 'other-profile',
        platform: 'clash',
      })
    ).status,
    400,
  );

  const state = await admin('/api/state').then((res) => res.json());
  const shares = state.shares;
  assert.ok(shares.every(({ kind, resource }) => kind === 'profile' && resource === 'default'));
  const byName = (name) => shares.find((share) => share.name === name);
  assert.equal(byName('Clash standalone').includeConfig, true);
  assert.equal(byName('Quantumult X').includeConfig, false);
  const download = async (name) => {
    const response = await send(byName(name).path);
    assert.equal(response.status, 200);
    return response.text();
  };
  const downloadFull = async () => parse(await download('Clash standalone'));
  const downloadNodes = async () => parse(await download('Clash nodes'));
  const full = await downloadFull();
  assert.equal(full.proxies.length, 2);
  assert.ok(full['proxy-groups'].length && full.rules.length);
  assert.deepEqual(await downloadNodes(), { proxies: full.proxies });
  assert.equal(await download('Quantumult X'), 'shadowsocks=relay.example:443, tag=SS fixture');
  assert.deepEqual(requests, [{ path: '/api/proxy/parse', client: 'QX', types: ['ss', 'tuic'] }]);

  const decrypter = new Decrypter();
  decrypter.addIdentity(identity);
  assert.deepEqual(
    parse(await decrypter.decrypt(armor.decode(await download('Encrypted')), 'text')),
    full,
  );

  const saved = await admin('/api/profiles/default').then((res) => res.json());
  const updated = await admin('/api/profiles/default', 'PUT', {
    ...saved,
    pipeline: [{ type: 'rename', value: 'fixture', replacement: 'new release' }],
  });
  assert.equal(updated.status, 200);
  assert.deepEqual(await downloadFull(), full);
  assert.deepEqual(await downloadNodes(), { proxies: full.proxies });
  assert.match(await download('Quantumult X'), /SS fixture/);

  assert.equal((await admin(publicationPath, 'POST', {})).status, 200);
  assert.equal((await downloadFull()).proxies[0].name, 'SS new release');
  assert.equal((await downloadNodes()).proxies[0].name, 'SS new release');
  assert.match(await download('Quantumult X'), /SS new release/);
});

test('older profile shares, file shares, and legacy imports retain their existing renderers', async (t) => {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const older = store.create('profile', { target: 'QX' });
  const file = store.create('file', {});
  const artifact = (text) => ({ filename: 'fixture.txt', type: 'text/plain', text });
  const sharing = sharingService({
    store,
    profiles: {
      get: (id) => store.get('profile', id),
      render: async ({ id }) => artifact(id),
      renderTarget: async (_profile, target) => artifact(target),
      targets: [['yaml'], ['QX']],
    },
    files: { get: (id) => store.get('file', id), render: async () => artifact('file') },
  });
  const prior = store.create('share', {
    kind: 'profile',
    resource: older.id,
    name: 'Previously shared',
    enabled: true,
    token: newToken(),
  });
  sharing.edit(prior.id, { notes: 'Keep serving the same resource' });
  assert.ok(!Object.hasOwn(sharing.get(prior.id).config, 'platform'));
  assert.equal((await sharing.render(prior.config.token)).text, older.id);
  const plainFile = sharing.create({ kind: 'file', resource: file.id, name: 'Shared file' });
  assert.equal((await sharing.render(plainFile.config.token)).text, 'file');

  const legacy = { type: 'col', name: 'Collection', token: 'old-token', target: 'yaml' };
  sharing.importLegacy({ kind: 'profile', resource: older.id, name: legacy.name }, legacy);
  assert.equal((await sharing.renderLegacy(legacy)).text, 'yaml');
});
