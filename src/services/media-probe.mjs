import { once } from 'node:events';
import { createConnection } from 'node:net';
import { connect as connectTls } from 'node:tls';
import { SocksClient } from 'socks';
import { AppError } from '../domain/errors.mjs';
import { checkAiHttp } from './ai-probe.mjs';
import { MEDIA_CHECK_SERVICES, SERVICE_CHECKS, MEDIA_HOSTS } from '../domain/node-media.mjs';
import { createNodeProbe } from './exit-probe.mjs';

const TIMEOUT_MS = 6500;

export async function checkMediaTls(proxyUrl, host, signal) {
  signal.throwIfAborted();
  const endpoint = new URL(proxyUrl);
  const proxy = {
    type: 5,
    host: endpoint.hostname,
    port: Number(endpoint.port),
    userId: decodeURIComponent(endpoint.username),
    password: decodeURIComponent(endpoint.password),
  };
  const transport = createConnection(proxy.port, proxy.host);
  const abort = () => transport.destroy();
  signal.addEventListener('abort', abort, { once: true });
  try {
    await once(transport, 'connect', { signal });
    const { socket } = await SocksClient.createConnection({
      proxy,
      command: 'connect',
      destination: { host, port: 443 },
      existing_socket: transport,
      timeout: TIMEOUT_MS,
    });
    signal.throwIfAborted();
    const secured = connectTls({ socket, servername: host, rejectUnauthorized: true });
    try {
      await once(secured, 'secureConnect', { signal });
    } finally {
      secured.destroy();
    }
  } finally {
    signal.removeEventListener('abort', abort);
    transport.destroy();
  }
}

export function createMediaProbe(binary, { handshake = checkMediaTls } = {}) {
  if (!binary) return null;
  return async (node, { services = MEDIA_CHECK_SERVICES, signal, upstreamProxy } = {}) => {
    if (services.some((service) => !SERVICE_CHECKS.includes(service))) {
      throw new AppError('所选流媒体服务不支持自动检测');
    }
    return createNodeProbe(binary, async (proxy, parentSignal) => {
      const observations = await Promise.all(
        services.map(async (service) => {
          const timeout = AbortSignal.timeout(TIMEOUT_MS);
          const requestSignal = parentSignal ? AbortSignal.any([parentSignal, timeout]) : timeout;
          try {
            if (!MEDIA_HOSTS[service])
              return [service, await checkAiHttp(proxy, service, requestSignal)];
            await handshake(proxy, MEDIA_HOSTS[service], requestSignal);
            return [service, { status: 'reachable', detail: 'TLS 握手成功' }];
          } catch {
            parentSignal?.throwIfAborted();
            return [
              service,
              { status: 'failed', detail: timeout.aborted ? 'TLS 连接超时' : 'TLS 连接未建立' },
            ];
          }
        }),
      );
      return Object.fromEntries(observations);
    })(node, { signal, upstreamProxy });
  };
}
