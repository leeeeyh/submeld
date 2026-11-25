import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import { createServer, isIP } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { yamlText } from '../domain/clash-profile.mjs';
import { AppError } from '../domain/errors.mjs';

const IPIFY = 'https://api64.ipify.org?format=json';
const REQUEST_TIMEOUT = 10_000;
const STARTUP_TIMEOUT = 5_000;

const UDP_TRANSPORTS = new Set(['hysteria', 'hysteria2', 'tuic', 'wireguard']);

export function isProbeSupported(node, { route = 'cloud' } = {}) {
  return (
    typeof node?.server === 'string' &&
    node.server.trim().length > 0 &&
    node.type !== 'direct' &&
    !node['dialer-proxy'] &&
    (route !== 'home' || (!UDP_TRANSPORTS.has(node.type) && node.network !== 'quic'))
  );
}

function probeNodes(node, upstreamProxy) {
  const target = { ...node, name: 'exit-probe' };
  if (!upstreamProxy) return [target];
  if (!isProbeSupported(node, { route: 'home' }))
    throw new AppError('SSH 家宽通道仅支持 TCP，无法检测此节点的 UDP 传输', 422);
  const endpoint = new URL(upstreamProxy);
  if (!['socks5:', 'socks5h:'].includes(endpoint.protocol))
    throw new AppError('家宽检测需要 SOCKS5 通道', 503);
  return [
    {
      name: 'home-egress',
      type: 'socks5',
      server: endpoint.hostname.replace(/^\[|\]$/g, ''),
      port: Number(endpoint.port) || 1080,
      udp: false,
      ...(endpoint.username && { username: decodeURIComponent(endpoint.username) }),
      ...(endpoint.password && { password: decodeURIComponent(endpoint.password) }),
    },
    { ...target, 'dialer-proxy': 'home-egress' },
  ];
}

async function loopbackPort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function abortError() {
  return new AppError('已取消出口检测', 409);
}

function waitForSocks(child, port, signal) {
  const marker = `SOCKS proxy listening at: 127.0.0.1:${port}`;
  return new Promise((resolve, reject) => {
    let recent = '';
    const ready = (chunk) => {
      recent = (recent + chunk.toString('utf8')).slice(-4000);
      if (recent.includes(marker)) finish();
    };
    const stopped = (error) =>
      finish(
        error?.code === 'ENOENT'
          ? new AppError('找不到 Mihomo 程序，请检查服务端配置', 503)
          : new AppError('Mihomo 无法启动此节点的出口检测，请检查节点参数', 502),
      );
    const cancelled = () => finish(abortError());
    const timer = setTimeout(() => finish(new AppError('启动出口检测超时', 504)), STARTUP_TIMEOUT);

    function finish(error) {
      clearTimeout(timer);
      child.stdout.off('data', ready);
      child.stderr.off('data', ready);
      child.off('error', stopped);
      child.off('close', stopped);
      signal?.removeEventListener('abort', cancelled);
      child.stdout.resume();
      child.stderr.resume();
      if (error) reject(error);
      else resolve();
    }

    child.once('error', stopped);
    child.once('close', stopped);
    child.stdout.on('data', ready);
    child.stderr.on('data', ready);
    signal?.addEventListener('abort', cancelled, { once: true });
    if (signal?.aborted) cancelled();
  });
}

async function stopChild(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child, 'close').catch(() => undefined);
  child.kill('SIGTERM');
  const timeout = setTimeout(() => child.kill('SIGKILL'), 1000);
  try {
    await closed;
  } finally {
    clearTimeout(timeout);
  }
}

export function createNodeProbe(binary, query) {
  if (!binary) return null;
  return async function probe(node, { signal, upstreamProxy } = {}) {
    if (signal?.aborted) throw abortError();
    if (!isProbeSupported(node)) throw new AppError('此节点需要独立代理入口才能检测出口', 422);

    const directory = await mkdtemp(join(tmpdir(), 'submeld-exit-'));
    let child;
    try {
      const port = await loopbackPort();
      const secret = randomBytes(24).toString('hex');
      const file = join(directory, 'probe.yaml');
      await writeFile(
        file,
        yamlText({
          'socks-port': port,
          'allow-lan': false,
          'bind-address': '127.0.0.1',
          authentication: [`submeld:${secret}`],
          'log-level': 'info',
          mode: 'rule',
          proxies: probeNodes(node, upstreamProxy),
          rules: ['MATCH,exit-probe'],
        }),
        { mode: 0o600, flag: 'wx', signal },
      );
      if (signal?.aborted) throw abortError();
      child = spawn(binary, ['-d', directory, '-f', file], { stdio: ['ignore', 'pipe', 'pipe'] });
      await waitForSocks(child, port, signal);
      // The listener can announce itself before Mihomo finishes applying the outbound rules.
      await delay(100, undefined, { signal });
      return await query(`socks5h://submeld:${secret}@127.0.0.1:${port}`, signal);
    } catch (error) {
      if (signal?.aborted) throw abortError();
      throw error;
    } finally {
      try {
        await stopChild(child);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  };
}

export async function requestProbeJson(
  url,
  proxy,
  { label, limit, signal, responseError, request = httpsRequest },
) {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const agent = new SocksProxyAgent(proxy, { timeout: REQUEST_TIMEOUT });
  try {
    return await new Promise((resolve, reject) => {
      const outgoing = request(
        url,
        {
          agent,
          signal: requestSignal,
          headers: { Accept: 'application/json', 'User-Agent': 'SubMeld' },
        },
        async (response) => {
          try {
            if (response.statusCode !== 200) {
              throw (
                responseError?.(response) ??
                new AppError(`${label} 返回 HTTP ${response.statusCode}`, 502)
              );
            }
            let size = 0;
            const buffers = [];
            for await (const chunk of response) {
              size += chunk.length;
              if (size > limit) throw new AppError(`${label} 返回的内容过大`, 502);
              buffers.push(chunk);
            }
            resolve(JSON.parse(Buffer.concat(buffers).toString('utf8')));
          } catch (error) {
            reject(error);
          } finally {
            response.destroy();
          }
        },
      );
      outgoing.on('error', reject);
      outgoing.end();
    });
  } catch (error) {
    if (signal?.aborted) throw abortError();
    if (timeout.aborted) throw new AppError(`通过该节点连接 ${label} 超时`, 504);
    if (error instanceof AppError) throw error;
    throw new AppError(`该节点无法连接 ${label} 或服务未返回有效 JSON`, 502);
  } finally {
    agent.destroy();
  }
}

export function createExitProbe(binary, { request } = {}) {
  return createNodeProbe(binary, async (proxy, signal) => {
    const started = performance.now();
    const answer = await requestProbeJson(IPIFY, proxy, {
      label: 'ipify',
      limit: 4_096,
      signal,
      request,
    });
    if (!isIP(answer?.ip)) throw new AppError('ipify 未返回有效的出口 IP', 502);
    return { ip: answer.ip, latencyMs: Math.round(performance.now() - started) };
  });
}
