import { readFile, stat } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { Reader } from 'mmdb-lib';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { AppError } from '../domain/errors.mjs';
import { yamlText } from '../domain/clash-profile.mjs';
import { parseSubscription } from '../domain/parse-nodes.mjs';
import { runPipeline, validatePipeline } from '../domain/processors.mjs';
import { exitTimeZone } from '../domain/time-zone.mjs';
import {
  choice,
  optionalText,
  requiredText,
  validateLegacyPipeline,
} from '../domain/validation.mjs';
import { COMPATIBILITY_MATRIX } from './compatibility.mjs';
import { inspectNodeAddresses, nodeAddressResolver } from './node-addresses.mjs';
import { createIppureProbe, ippureService } from './ippure.mjs';

const PROBE_LIMIT = 12;
const PROBE_TIMEOUT = 8_000;
const MMDB_LIMIT = 128 * 1024 * 1024;
const NOTIFIABLE_KINDS = new Set(['source', 'file', 'sync', 'publish', 'profile']);
const regionNames = new Intl.DisplayNames(['zh-CN'], { type: 'region', fallback: 'none' });

function serviceUrl(value, name, { https = false } = {}) {
  if (!value) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new AppError(`${name}地址无效`);
  }
  const protocols = https ? ['https:'] : ['https:', 'http:'];
  if (!protocols.includes(url.protocol) || url.username || url.password || url.hash) {
    throw new AppError(`${name}需要使用有效的 ${https ? 'HTTPS' : 'HTTP(S)'} 地址`);
  }
  return url;
}

function database(file, label, maxSize = MMDB_LIMIT) {
  let cache;
  return async function load() {
    if (!file) return null;
    try {
      const { size, mtimeMs, ino } = await stat(file);
      if (!size || size > maxSize) throw new Error('Unexpected database size');
      const key = `${size}/${mtimeMs}/${ino}`;
      if (cache?.key !== key) {
        const entry = { key, reader: readFile(file).then((data) => new Reader(data)) };
        cache = entry;
        void entry.reader.catch(() => {
          if (cache === entry) cache = undefined;
        });
      }
      return await cache.reader;
    } catch {
      throw new AppError(`无法读取 ${label} MMDB 数据库`, 503);
    }
  };
}

function recordName(record) {
  return record?.names?.['zh-CN'] || record?.names?.en || null;
}

function countryCode(country) {
  const code = country?.iso_code;
  return /^[A-Z]{2}$/.test(code ?? '') ? code : null;
}

function countryName(country) {
  const code = countryCode(country);
  return code ? (country.names?.['zh-CN'] ?? regionNames.of(code) ?? country.names?.en) : null;
}

function addressMetadata(ip, countryDb, asnDb) {
  const country = countryDb?.get(ip)?.country;
  const name = countryName(country);
  const asn = asnDb?.get(ip);
  return {
    ip,
    country: name ? { code: country.iso_code, name } : null,
    asn: asn
      ? { number: asn.autonomous_system_number, organization: asn.autonomous_system_organization }
      : null,
  };
}

function optionalRecord(reader, ip) {
  if (!reader || (reader.metadata.ipVersion === 4 && isIP(ip) === 6)) return null;
  try {
    return reader.get(ip);
  } catch {
    return null;
  }
}

export function describeExitLocation(city, country, asn, locationProvider) {
  const subdivisions = Array.isArray(city?.subdivisions) ? city.subdivisions : [city?.subdivisions];
  const region = [...new Set(subdivisions.map(recordName).filter(Boolean))].join(' / ');
  const finite = (value, min, max) =>
    Number.isFinite(value) && value >= min && value <= max ? value : null;
  const latitude = finite(city?.location?.latitude, -90, 90);
  const longitude = finite(city?.location?.longitude, -180, 180);
  return {
    country: countryName(city?.country) ?? countryName(country),
    countryCode: countryCode(city?.country) ?? countryCode(country),
    region: region || null,
    city: recordName(city?.city),
    postalCode: city?.postal?.code ?? null,
    latitude,
    longitude,
    ...exitTimeZone(city?.location?.time_zone, latitude, longitude),
    accuracyRadius: finite(city?.location?.accuracy_radius, 1, 20_000),
    asn: asn?.autonomous_system_number ?? null,
    organization: asn?.autonomous_system_organization ?? null,
    locationProvider: city
      ? locationProvider === 'db-ip'
        ? 'db-ip'
        : 'mmdb'
      : country
        ? 'mmdb'
        : null,
  };
}

function checkHttps(target, proxy) {
  const start = performance.now();
  return new Promise((resolve, reject) => {
    const agent = new SocksProxyAgent(proxy, { timeout: PROBE_TIMEOUT });
    const outgoing = httpsRequest(
      target,
      { agent, method: 'GET', signal: AbortSignal.timeout(PROBE_TIMEOUT) },
      (response) => {
        response.destroy();
        resolve({ status: response.statusCode, latencyMs: Math.round(performance.now() - start) });
      },
    );
    outgoing.on('error', reject);
    outgoing.end();
  });
}

function validateModule(body) {
  const mode = choice(body.mode || 'native', ['native', 'legacy'], '模块类型');
  let steps = body.steps;
  if (typeof steps === 'string') {
    try {
      steps = JSON.parse(steps);
    } catch {
      throw new AppError('模块步骤需要使用 JSON 数组');
    }
  }
  if (
    !Array.isArray(steps) ||
    !steps.length ||
    steps.some((step) => !step || typeof step !== 'object')
  ) {
    throw new AppError('模块至少需要一个处理步骤');
  }
  return {
    name: requiredText(body.name, '模块名称', 100),
    description: optionalText(body.description, '模块说明', 300),
    mode,
    steps: mode === 'legacy' ? validateLegacyPipeline(steps) : validatePipeline(steps),
  };
}

export function advancedService({
  store,
  compatibility,
  httpMetaUrl,
  httpMetaToken,
  probeUrl = 'https://www.gstatic.com/generate_204',
  countryDbPath,
  cityDbPath,
  asnDbPath,
  webhookUrl,
  webhookToken,
  mihomoBinary,
  ipPureProbe = createIppureProbe(mihomoBinary),
  ipPureBatchAuthorized = false,
  routeProbe = (probe) => probe,
  request = fetch,
  probe = checkHttps,
}) {
  const meta = serviceUrl(httpMetaUrl, 'HTTP-META');
  if (meta) {
    meta.pathname = `${meta.pathname.replace(/\/+$/, '')}/`;
    meta.search = '';
  }
  const target = serviceUrl(probeUrl || 'https://www.gstatic.com/generate_204', '节点测试目标', {
    https: true,
  });
  const webhook = serviceUrl(webhookUrl, 'Webhook', { https: true });
  const countryFor = database(countryDbPath, 'Country');
  const asnFor = database(asnDbPath, 'ASN');
  const cityFor = database(cityDbPath, 'City', 256 * 1024 * 1024);
  const notifications = new Map();
  const ipPure = ippureService({
    store,
    probe: routeProbe(ipPureProbe),
    batchAuthorized: ipPureBatchAuthorized,
  });
  let runningProbe = false;
  let runningAddressQuery = false;

  function status() {
    return {
      scriptModules: true,
      legacyModules: Boolean(compatibility?.enabled),
      httpMeta: Boolean(meta),
      ipPure: ipPure.enabled,
      countryDb: Boolean(countryDbPath),
      cityDb: Boolean(cityDbPath),
      asnDb: Boolean(asnDbPath),
      webhook: Boolean(webhook),
      maxProbeNodes: PROBE_LIMIT,
      compatibility: COMPATIBILITY_MATRIX,
    };
  }

  function getModule(id) {
    return store.get('module', id);
  }

  async function applyModules(ids, input) {
    let nodes = input;
    for (const id of ids ?? []) {
      const { config } = getModule(id);
      if (config.mode === 'native') {
        nodes = await runPipeline(nodes, config.steps);
      } else {
        if (!compatibility?.enabled) throw new AppError('兼容模块需要连接 Sub-Store 兼容服务', 503);
        nodes = await compatibility.process(yamlText({ proxies: nodes }), config.steps);
        nodes = nodes.map(({ _subName, _subDisplayName, id: _id, ...node }) => node);
      }
    }
    return nodes;
  }

  async function previewModule(id, { content } = {}) {
    const source = requiredText(content, '用于预览的节点', 1_000_000);
    const { nodes } = parseSubscription(source);
    if (!nodes.length) throw new AppError('预览内容没有可用节点');
    const processed = await applyModules([id], nodes);
    return {
      before: nodes.length,
      after: processed.length,
      nodes: processed.slice(0, 100).map(({ name, type }) => ({ name, type })),
      output: yamlText({ proxies: processed }),
    };
  }

  async function metaRequest(path, body, timeout = PROBE_TIMEOUT) {
    const response = await request(new URL(path, meta), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(httpMetaToken && { authorization: httpMetaToken }),
      },
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new AppError(`HTTP-META 返回 HTTP ${response.status}`, 502);
    return response.json();
  }

  async function measure(node, port, mode) {
    const { name, type } = node;
    try {
      if (mode === 'udp') {
        const start = performance.now();
        const result = await metaRequest('udp', { port, timeout: PROBE_TIMEOUT - 1000 });
        return {
          name,
          type,
          ok: result.data === 'ok',
          latencyMs: Math.round(performance.now() - start),
          ...(result.data !== 'ok' && { error: 'UDP 探测失败' }),
        };
      }
      const result = await probe(target, `socks5h://${meta.hostname}:${port}`);
      const ok = result.status >= 200 && result.status < 400;
      return { name, type, ...result, ok, ...(!ok && { error: '测试目标未正常响应' }) };
    } catch {
      return { name, type, ok: false, latencyMs: null, error: '连接失败或超时' };
    }
  }

  async function testNodes({ sourceId, names, mode = 'https' } = {}) {
    if (!meta) throw new AppError('请配置 HTTP-META 服务地址', 503);
    if (runningProbe) throw new AppError('已有节点测试正在运行', 409);
    choice(mode, ['https', 'udp'], '测试方式');
    if (
      names != null &&
      (!Array.isArray(names) ||
        names.length > PROBE_LIMIT ||
        names.some((name) => typeof name !== 'string'))
    ) {
      throw new AppError(`一次最多测试 ${PROBE_LIMIT} 个节点`);
    }
    const source = store.get('source', requiredText(sourceId, '订阅来源', 100));
    if (source.config.probeRoute === 'home')
      throw new AppError('家宽来源请在「节点状态」更新；HTTP-META 不支持复用 SSH 家宽通道', 409);
    const all = source.snapshot?.nodes ?? [];
    const selected = new Set(names);
    const nodes = all
      .filter(({ name }) => !selected.size || selected.has(name))
      .slice(0, PROBE_LIMIT);
    if (!nodes.length) throw new AppError('没有可供测试的节点');
    runningProbe = true;
    let pid;
    try {
      const supported = nodes.filter((node) => !node['dialer-proxy'] && node.type !== 'direct');
      const results = nodes
        .filter((node) => !supported.includes(node))
        .map(({ name, type }) => ({
          name,
          type,
          ok: false,
          latencyMs: null,
          error: '独立测试需要用可直接连接的节点',
        }));
      if (supported.length) {
        const reply = await metaRequest(
          'start',
          {
            timeout: 45_000,
            proxies: supported.map((node, index) => ({ ...node, name: `submeld-${index + 1}` })),
          },
          25_000,
        );
        pid = reply?.pid;
        const ports = reply?.ports;
        if (
          !Number.isSafeInteger(pid) ||
          pid <= 0 ||
          !Array.isArray(ports) ||
          ports.length !== supported.length ||
          ports.some((port) => !Number.isSafeInteger(port) || port < 1 || port > 65535)
        ) {
          throw new AppError('HTTP-META 未返回有效的测试端口', 502);
        }
        results.push(
          ...(await Promise.all(supported.map((node, index) => measure(node, ports[index], mode)))),
        );
      }
      return { mode, totalNodes: all.length, tested: nodes.length, results };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('HTTP-META 无法运行测试', 502);
    } finally {
      if (Number.isSafeInteger(pid) && pid > 0)
        await metaRequest('stop', { pid: [pid] }, 2_000).catch(() => undefined);
      runningProbe = false;
    }
  }

  async function lookupIp({ ip } = {}) {
    const address = requiredText(ip, 'IPv4 或 IPv6 地址', 45);
    if (!isIP(address)) throw new AppError('请输入有效的 IPv4 或 IPv6 地址');
    if (!countryDbPath && !asnDbPath) throw new AppError('请配置 MMDB 数据库', 503);
    const [country, asn] = await Promise.all([countryFor(), asnFor()]);
    return addressMetadata(address, country, asn);
  }

  async function lookupExitLocation(ip) {
    const [cityDb, countryDb, asnDb] = await Promise.all(
      [cityFor, countryFor, asnFor].map((load) => load().catch(() => null)),
    );
    const type = cityDb?.metadata?.databaseType ?? '';
    return describeExitLocation(
      optionalRecord(cityDb, ip),
      optionalRecord(countryDb, ip)?.country,
      optionalRecord(asnDb, ip),
      /db.?ip/i.test(type) ? 'db-ip' : 'mmdb',
    );
  }

  async function lookupNodeAddresses({ sourceId, resolver = 'system' } = {}) {
    const mode = choice(resolver, ['system', 'google'], 'DNS 查询方式');
    const source = store.get('source', requiredText(sourceId, '订阅来源', 100));
    const nodes = source.snapshot?.nodes ?? [];
    if (!nodes.length) throw new AppError('这个订阅还没有可查询的节点，请先刷新订阅');
    if (runningAddressQuery) throw new AppError('已有批量 IP 查询正在运行，请稍后重试', 409);
    runningAddressQuery = true;
    try {
      const readerResults = await Promise.allSettled([countryFor(), asnFor()]);
      const [country, asn] = readerResults.map((result) =>
        result.status === 'fulfilled' ? result.value : null,
      );
      const result = await inspectNodeAddresses(nodes, {
        resolver: nodeAddressResolver(mode, { request }),
        databases: { country: Boolean(country), asn: Boolean(asn) },
        metadata: (address) => addressMetadata(address, country, asn),
      });
      return {
        ...result,
        resolver: mode,
        metadataIssues: readerResults
          .filter((item) => item.status === 'rejected')
          .map((item) => item.reason.message),
      };
    } finally {
      runningAddressQuery = false;
    }
  }

  async function sendNotice(payload) {
    if (!webhook) throw new AppError('请配置 Webhook 推送地址', 503);
    try {
      const response = await request(webhook, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(webhookToken && { authorization: `Bearer ${webhookToken}` }),
        },
        redirect: 'error',
        signal: AbortSignal.timeout(6_000),
        body: JSON.stringify(payload),
      });
      await response.body?.cancel();
      if (!response.ok) throw new AppError(`推送返回 HTTP ${response.status}`, 502);
      return { ok: true };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('无法连接 Webhook 推送服务', 502);
    }
  }

  async function notify(event) {
    if (
      !webhook ||
      !NOTIFIABLE_KINDS.has(event.kind) ||
      !event.ref ||
      typeof event.ok !== 'boolean'
    )
      return;
    const key = `${event.kind}:${event.ref}`;
    const failed = notifications.get(key);
    if (!failed && event.ok) return;
    const now = Date.now();
    if (!event.ok && failed && now - failed < 60 * 60_000) return;
    if (event.ok) notifications.delete(key);
    else {
      if (notifications.size >= 500) notifications.delete(notifications.keys().next().value);
      notifications.set(key, now);
    }
    try {
      await sendNotice({
        kind: event.kind,
        resource: event.ref,
        name: String(event.name || '').slice(0, 100),
        status: event.ok ? 'recovered' : 'failed',
        at: new Date(now).toISOString(),
      });
    } catch {
      if (!event.ok && notifications.get(key) === now) notifications.delete(key);
    }
  }

  return {
    status,
    getModule,
    applyModules,
    previewModule,
    testNodes,
    lookupIp,
    lookupExitLocation,
    lookupNodeAddresses,
    listIppureNodes: ipPure.list,
    checkIppureExit: ipPure.check,
    checkIppureNode: ipPure.enabled ? ipPure.checkNode : undefined,
    checkIppureBatchNode: ipPure.checkBatchNode,
    notify,
    testWebhook: () => sendNotice({ kind: 'test', status: 'ok', at: new Date().toISOString() }),
    modules: () =>
      store.list('module').map(({ id, config, changedAt }) => ({
        id,
        name: config.name,
        description: config.description,
        mode: config.mode,
        stepCount: config.steps.length,
        changedAt,
      })),
    createModule: (body) => store.create('module', validateModule(body)),
    editModule: (id, body) => store.edit('module', getModule(id), validateModule(body)),
    deleteModule(id) {
      getModule(id);
      for (const kind of ['source', 'profile']) {
        if (store.list(kind).some(({ config }) => config.moduleIds?.includes(id))) {
          throw new AppError('此模块仍在使用，请先解除引用', 409);
        }
      }
      return store.remove('module', id);
    },
  };
}
