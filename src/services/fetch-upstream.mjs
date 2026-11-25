import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { lookup } from 'node:dns';
import { isIP, createConnection } from 'node:net';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import ipaddr from 'ipaddr.js';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { AppError } from '../domain/errors.mjs';

const MAX_BYTES = 8 * 1024 * 1024;
const DECODERS = { br: createBrotliDecompress, gzip: createGunzip, deflate: createInflate };
const MIHOMO_FAKE_IP_RANGE = ipaddr.parseCIDR('198.18.0.0/16');

function upstreamError(code, message, httpStatus) {
  return Object.assign(new AppError(message, 502), { code, httpStatus });
}

export function subscriptionUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new AppError('请输入有效的订阅链接');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new AppError('订阅链接需要使用 HTTP 或 HTTPS');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const invalid = isIP(hostname)
    ? ipaddr.process(hostname).range() !== 'unicast'
    : !hostname.includes('.') || /\.(local|localhost|internal|home\.arpa)$/i.test(hostname);
  if (invalid) throw new AppError('订阅来源需要使用公网地址');
  url.hash = '';
  return url;
}

export function createPublicLookup({ allowFakeIp = false, resolve = lookup } = {}) {
  return (hostname, options, done) => {
    resolve(hostname, { all: true, family: options.family || 0 }, (error, addresses) => {
      if (error) return done(error);
      if (!addresses.length) return done(upstreamError('dns', '订阅域名没有可用的 DNS 记录'));
      for (const { address } of addresses) {
        const ip = ipaddr.process(address);
        if (ip.range() === 'unicast') continue;
        if (ip.kind() === 'ipv4' && ip.match(MIHOMO_FAKE_IP_RANGE)) {
          if (allowFakeIp) continue;
          return done(
            upstreamError('fake-ip', '订阅域名解析为 Clash Fake IP，本机预览可启用 Fake IP 兼容'),
          );
        }
        return done(upstreamError('non-public-ip', '订阅域名解析到了非公网地址'));
      }
      if (options.all) return done(null, addresses);
      const { address, family } = addresses[0];
      done(null, address, family);
    });
  };
}

function get(url, options) {
  return new Promise((resolve, reject) => {
    const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const outgoing = request(url, options, resolve);
    outgoing.on('error', reject);
    outgoing.end();
  });
}

async function readText(response) {
  const decoder = DECODERS[response.headers['content-encoding']]?.();
  if (decoder) response.on('error', (error) => decoder.destroy(error));
  const stream = decoder ? response.pipe(decoder) : response;
  try {
    const chunks = [];
    let length = 0;
    for await (const chunk of stream) {
      length += chunk.length;
      if (length > MAX_BYTES) throw upstreamError('response-size', '上游响应超过 8 MB');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks)
      .toString('utf8')
      .replace(/^\uFEFF/, '');
  } finally {
    response.destroy();
    decoder?.destroy();
  }
}

export function makeUpstream({ homeProxy, allowFakeIp = false, timeoutMs = 20_000 }) {
  const proxy = new SocksProxyAgent(homeProxy, { timeout: timeoutMs });
  const homeEndpoint = new URL(homeProxy);
  const publicLookup = createPublicLookup();
  const httpsLookup = allowFakeIp ? createPublicLookup({ allowFakeIp }) : publicLookup;

  async function homeOnline() {
    return new Promise((resolve) => {
      const socket = createConnection({
        host: homeEndpoint.hostname.replace(/^\[|\]$/g, ''),
        port: Number(homeEndpoint.port) || 1080,
      });
      const finish = (online) => {
        socket.destroy();
        resolve(online);
      };
      socket.once('connect', () => socket.write(Buffer.from([5, 2, 0, 2])));
      let greeting = Buffer.alloc(0);
      socket.on('data', (data) => {
        greeting = Buffer.concat([greeting, data]);
        if (greeting.length >= 2) finish(greeting[0] === 5 && [0, 2].includes(greeting[1]));
      });
      socket.once('end', () => finish(false));
      socket.once('error', () => finish(false));
      socket.setTimeout(1000, () => finish(false));
    });
  }

  async function fetchText(
    input,
    { route = 'cloud', userAgent = 'Clash.Meta', headers = {} } = {},
  ) {
    let target = subscriptionUrl(input);
    const signal = AbortSignal.timeout(timeoutMs);
    const home = route === 'home';
    if (home && !(await homeOnline())) throw upstreamError('home-offline', '家宽通道未连接');

    try {
      for (let redirects = 0; redirects <= 5; redirects += 1) {
        const lookup = target.protocol === 'https:' ? httpsLookup : publicLookup;
        const response = await get(target, {
          agent: home ? proxy : false,
          lookup: home ? undefined : lookup,
          signal,
          headers: { 'user-agent': userAgent, 'accept-encoding': 'gzip, br, deflate', ...headers },
        });
        const status = response.statusCode;
        if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
          response.destroy();
          const next = subscriptionUrl(new URL(response.headers.location, target));
          if (target.protocol === 'https:' && next.protocol !== 'https:') {
            throw upstreamError('redirect', '上游将 HTTPS 订阅重定向到 HTTP');
          }
          target = next;
          continue;
        }
        if (status < 200 || status >= 300) {
          response.destroy();
          const suggestion =
            !home && [401, 403, 451].includes(status) ? '，可检查链接或改用家宽' : '';
          throw upstreamError('http', `上游返回 HTTP ${status}${suggestion}`, status);
        }
        return { text: await readText(response), url: target.href, headers: response.headers };
      }
      throw upstreamError('redirect', '上游重定向次数过多');
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (signal.aborted) throw upstreamError('timeout', '拉取超时');
      if (['ENOTFOUND', 'EAI_AGAIN', 'ENODATA'].includes(error.code))
        throw upstreamError('dns', '无法解析订阅域名');
      if (/CERT|TLS|SSL/.test(error.code ?? ''))
        throw upstreamError('tls', '无法验证上游 TLS 连接');
      throw upstreamError('connection', home ? '家宽通道或上游连接失败' : '云端无法连接上游');
    }
  }

  return { fetchText, homeOnline };
}
