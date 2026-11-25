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
import { requiredText } from '../domain/validation.mjs';

const INFO_URL = 'https://my.ippure.com/v1/info';
const RESPONSE_LIMIT = 64_000;
const REQUEST_TIMEOUT = 10_000;

function isSupported(node) {
  return (
    typeof node?.server === 'string' &&
    node.server.length > 0 &&
    node.type !== 'direct' &&
    !node['dialer-proxy']
  );
}

async function loopbackPort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function waitForSocks(child, port) {
  const marker = `SOCKS proxy listening at: 127.0.0.1:${port}`;
  return new Promise((resolve, reject) => {
    let recent = '';
    const ready = (chunk) => {
      recent = (recent + chunk.toString('utf8')).slice(-4000);
      if (recent.includes(marker)) finish();
    };
    const stopped = () => finish(new AppError('Mihomo 无法启动此节点的出口检测', 502));
    const timer = setTimeout(() => finish(new AppError('启动出口检测超时', 504)), 5000);
    function finish(error) {
      clearTimeout(timer);
      child.stdout.off('data', ready);
      child.stderr.off('data', ready);
      child.off('close', stopped);
      child.stdout.resume();
      child.stderr.resume();
      if (error) reject(error);
      else resolve();
    }
    child.on('error', stopped);
    child.once('close', stopped);
    child.stdout.on('data', ready);
    child.stderr.on('data', ready);
  });
}

async function stop(child) {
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

function retryDelay(value) {
  const numeric = Number(value);
  const delay =
    typeof value === 'string' && /^\d+$/.test(value)
      ? numeric * 1000
      : Date.parse(value) - Date.now();
  return Math.max(30_000, Number.isFinite(delay) ? delay : 30_000);
}

function requestInfo(proxy) {
  return new Promise((resolve, reject) => {
    const agent = new SocksProxyAgent(proxy, { timeout: REQUEST_TIMEOUT });
    const outgoing = httpsRequest(
      INFO_URL,
      {
        agent,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT),
        headers: { Accept: 'application/json', 'User-Agent': 'SubMeld' },
      },
      async (response) => {
        try {
          if (response.statusCode === 429) {
            const error = new AppError('IPPure 返回请求频率限制，请稍后再试', 429);
            error.retryMs = retryDelay(response.headers['retry-after']);
            throw error;
          }
          if (response.statusCode !== 200)
            throw new AppError(`IPPure 返回 HTTP ${response.statusCode}`, 502);
          let length = 0;
          const buffers = [];
          for await (const chunk of response) {
            length += chunk.length;
            if (length > RESPONSE_LIMIT) throw new AppError('IPPure 返回的内容过大', 502);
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
}

export function createIppureProbe(binary) {
  if (!binary) return null;
  return async function probe(node) {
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
          proxies: [{ ...node, name: 'exit-probe' }],
          rules: ['MATCH,exit-probe'],
        }),
        { mode: 0o600, flag: 'wx' },
      );
      child = spawn(binary, ['-d', directory, '-f', file], { stdio: ['ignore', 'pipe', 'pipe'] });
      await waitForSocks(child, port);
      // The listener can announce itself before Mihomo finishes applying the outbound rules.
      await delay(100);
      return await requestInfo(`socks5h://submeld:${secret}@127.0.0.1:${port}`);
    } finally {
      await stop(child);
      await rm(directory, { recursive: true, force: true });
    }
  };
}

function textField(value) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : null;
}

function booleanField(value) {
  return typeof value === 'boolean' ? value : null;
}

function normalizeInfo(data) {
  const version = isIP(data?.ip);
  if (!version) throw new AppError('IPPure 未返回可识别的出口 IP', 502);
  const {
    ip,
    asn,
    country,
    countryCode,
    region,
    city,
    asOrganization,
    fraudScore,
    isResidential,
    isBroadcast,
  } = data;
  return {
    ip,
    country: textField(country),
    countryCode: textField(countryCode),
    region: textField(region),
    city: textField(city),
    asOrganization: textField(asOrganization),
    asn: Number.isSafeInteger(asn) && asn > 0 ? asn : null,
    fraudScore:
      version === 4 && Number.isFinite(fraudScore) && fraudScore >= 0 && fraudScore <= 100
        ? fraudScore
        : null,
    isResidential: booleanField(isResidential),
    isBroadcast: booleanField(isBroadcast),
  };
}

export function ippureService({ store, probe, now = Date.now }) {
  let running = false;
  let nextAllowed = 0;

  function source(sourceId) {
    const { snapshot } = store.get('source', requiredText(sourceId, '订阅来源', 100));
    return {
      nodes: snapshot?.nodes ?? [],
      version: snapshot?.exportKey ?? snapshot?.updatedAt ?? null,
    };
  }

  function list(sourceId) {
    const { nodes, version } = source(sourceId);
    return {
      version,
      nodes: nodes.map((node, index) => ({
        index,
        name: node.name,
        type: node.type,
        supported: isSupported(node),
      })),
    };
  }

  async function check({ sourceId, nodeIndex, version } = {}) {
    if (!probe) throw new AppError('请配置 Mihomo 程序以检测节点出口', 503);
    const current = source(sourceId);
    if (version !== current.version) throw new AppError('订阅已刷新，请重新载入节点后再检测', 409);
    if (!Number.isSafeInteger(nodeIndex) || nodeIndex < 0 || nodeIndex >= current.nodes.length) {
      throw new AppError('请选择一个可检测的节点');
    }
    const node = current.nodes[nodeIndex];
    if (!isSupported(node)) throw new AppError('此节点需要独立代理入口才能检测出口');
    if (running) throw new AppError('已有出口检测正在运行', 409);
    if (now() < nextAllowed) throw new AppError('出口检测请求间隔过短，请稍后再试', 429);
    running = true;
    try {
      return { name: node.name, type: node.type, ...normalizeInfo(await probe(node)) };
    } catch (error) {
      if (error instanceof AppError) {
        if (error.retryMs) nextAllowed = now() + error.retryMs;
        throw error;
      }
      throw new AppError('所选节点无法连接 IPPure 或未返回有效结果', 502);
    } finally {
      nextAllowed = Math.max(nextAllowed, now() + 3000);
      running = false;
    }
  }

  return { enabled: Boolean(probe), list, check };
}
