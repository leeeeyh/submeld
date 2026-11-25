import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { parse } from 'yaml';
import { createExitProbe } from '../src/services/exit-probe.mjs';
import { createMediaProbe } from '../src/services/media-probe.mjs';

const NODE = {
  name: 'Fixture',
  type: 'ss',
  server: 'proxy.example',
  port: 443,
  cipher: 'aes-128-gcm',
  password: 'fixture-password',
};

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'submeld-probe-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const binary = join(directory, 'fixture');
  await writeFile(
    binary,
    `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require('node:fs');
const [, , , directory, , config] = process.argv;
const text = readFileSync(config, 'utf8');
const port = text.match(/socks-port: (\\d+)/)[1];
writeFileSync(${JSON.stringify(join(directory, 'last-run.json'))}, JSON.stringify({ directory, config, pid: process.pid }));
process.stdout.write('SOCKS proxy listening at: 127.0.0.1:' + port + '\\n');
setInterval(() => {}, 60_000);
`,
    { mode: 0o700 },
  );
  const runDetails = async () =>
    JSON.parse(await readFile(join(directory, 'last-run.json'), 'utf8'));
  return { binary, runDetails };
}

function fakeRequest(reply) {
  return (url, options, callback) => {
    const request = new EventEmitter();
    request.end = () => {
      queueMicrotask(() => reply({ url, options, request, callback }));
    };
    return request;
  };
}

function respond(callback, ...chunks) {
  const response = Readable.from(chunks.map((chunk) => Buffer.from(chunk)));
  response.statusCode = 200;
  callback(response);
}

test('the exit probe routes a dual-stack query via the isolated SOCKS instance and cleans up', async (t) => {
  const { binary, runDetails } = await fixture(t);
  let run;
  const probe = createExitProbe(binary, {
    request: fakeRequest(async ({ url, options, request, callback }) => {
      try {
        assert.equal(url, 'https://api64.ipify.org?format=json');
        assert.match(options.agent.proxyUrl, /^socks5h:\/\/submeld:[a-f0-9]{48}@127\.0\.0\.1:\d+$/);
        run = await runDetails();
        assert.equal((await stat(run.config)).mode & 0o777, 0o600);
        assert.match(await readFile(run.config, 'utf8'), /MATCH,exit-probe/);
        respond(callback, '{"ip":"2001:db8::42"}');
      } catch (error) {
        request.emit('error', error);
      }
    }),
  });
  const result = await probe(NODE);
  assert.deepEqual(Object.keys(result), ['ip', 'latencyMs']);
  assert.equal(result.ip, '2001:db8::42');
  assert.ok(Number.isSafeInteger(result.latencyMs) && result.latencyMs >= 0);
  await assert.rejects(stat(run.directory), { code: 'ENOENT' });
  assert.throws(() => process.kill(run.pid, 0), { code: 'ESRCH' });
});

test('home probing chains the node through SOCKS without changing its credentials or query route', async (t) => {
  const { binary, runDetails } = await fixture(t);
  const probe = createExitProbe(binary, {
    request: fakeRequest(async ({ options, request, callback }) => {
      try {
        const run = await runDetails();
        const config = parse(await readFile(run.config, 'utf8'));
        assert.deepEqual(config.proxies, [
          {
            name: 'home-egress',
            type: 'socks5',
            server: '127.0.0.1',
            port: 1080,
            udp: false,
            username: 'home-user',
            password: 'fixture-secret',
          },
          { ...NODE, name: 'exit-probe', 'dialer-proxy': 'home-egress' },
        ]);
        assert.deepEqual(config.rules, ['MATCH,exit-probe']);
        assert.match(options.agent.proxyUrl, /^socks5h:\/\/submeld:/);
        respond(callback, '{"ip":"203.0.113.9"}');
      } catch (error) {
        request.emit('error', error);
      }
    }),
  });
  assert.equal(
    (await probe(NODE, { upstreamProxy: 'socks5h://home-user:fixture-secret@127.0.0.1:1080' })).ip,
    '203.0.113.9',
  );
  assert.equal(NODE['dialer-proxy'], undefined);
  await assert.rejects(
    probe({ ...NODE, type: 'hysteria2' }, { upstreamProxy: 'socks5h://127.0.0.1:1080' }),
    { status: 422 },
  );
});

test('canceling a running exit query stops the child and removes its private configuration', async (t) => {
  const { binary, runDetails } = await fixture(t);
  const controller = new AbortController();
  const probe = createExitProbe(binary, {
    request: fakeRequest(({ options, request }) => {
      options.signal.addEventListener('abort', () => request.emit('error', options.signal.reason), {
        once: true,
      });
      controller.abort();
    }),
  });
  await assert.rejects(probe(NODE, { signal: controller.signal }), { status: 409 });
  const run = await runDetails();
  await assert.rejects(stat(run.directory), { code: 'ENOENT' });
  assert.throws(() => process.kill(run.pid, 0), { code: 'ESRCH' });
});

test('exit probing reports a missing binary, malformed IP, and an oversized body', async (t) => {
  assert.equal(createExitProbe(), null);
  const { binary } = await fixture(t);
  await assert.rejects(createExitProbe(binary + '-missing')(NODE), { status: 503 });
  const malformed = createExitProbe(binary, {
    request: fakeRequest(({ callback }) => respond(callback, '{"ip":"not-an-ip"}')),
  });
  await assert.rejects(malformed(NODE), /未返回有效的出口 IP/);
  const oversized = createExitProbe(binary, {
    request: fakeRequest(({ callback }) => respond(callback, 'a'.repeat(2048), 'a'.repeat(2049))),
  });
  await assert.rejects(oversized(NODE), /内容过大/);
});

test('media detection checks only the chosen TLS destinations via the node proxy', async (t) => {
  const { binary, runDetails } = await fixture(t);
  const calls = [];
  const probe = createMediaProbe(binary, {
    async handshake(proxy, host, signal) {
      assert.match(proxy, /^socks5h:\/\/submeld:[a-f0-9]{48}@127\.0\.0\.1:\d+$/);
      assert.equal(signal.aborted, false);
      calls.push(host);
      if (host === 'www.disneyplus.com') throw new Error('internal network diagnostic');
    },
  });
  assert.deepEqual(await probe(NODE), {
    netflix: { status: 'reachable', detail: 'TLS 握手成功' },
    disney: { status: 'failed', detail: 'TLS 连接未建立' },
  });
  await assert.rejects(probe(NODE, { services: ['youtube'] }), /不支持自动检测/);
  assert.deepEqual(calls, ['www.netflix.com', 'www.disneyplus.com']);
  const run = await runDetails();
  await assert.rejects(stat(run.directory), { code: 'ENOENT' });
});

test('canceling a media check stops its isolated process', async (t) => {
  const { binary, runDetails } = await fixture(t);
  const controller = new AbortController();
  const probe = createMediaProbe(binary, {
    async handshake(_proxy, _host, signal) {
      controller.abort();
      signal.throwIfAborted();
    },
  });
  await assert.rejects(probe(NODE, { services: ['disney'], signal: controller.signal }), {
    status: 409,
  });
  const { pid } = await runDetails();
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});
