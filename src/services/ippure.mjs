import { once, setMaxListeners } from 'node:events';
import { isIP } from 'node:net';
import timers from 'node:timers/promises';
import { AppError } from '../domain/errors.mjs';
import { requiredText } from '../domain/validation.mjs';
import { createNodeProbe, isProbeSupported, requestProbeJson } from './exit-probe.mjs';

const INFO_URL = 'https://my.ippure.com/v1/info';
const REQUEST_SPACING = 3_000;
const MIN_QUOTA_COOLDOWN = 30_000;

function retryDelay(value) {
  const numeric = Number(value);
  const delay =
    typeof value === 'string' && /^\d+$/.test(value)
      ? numeric * 1000
      : Date.parse(value) - Date.now();
  return Math.max(MIN_QUOTA_COOLDOWN, Number.isFinite(delay) ? delay : 0);
}

function rateLimited(retryMs) {
  const error = new AppError('IPPure 返回请求频率限制，请稍后再试', 429);
  error.code = 'IPPURE_RATE_LIMIT';
  error.retryMs = retryMs;
  return error;
}

function cancelled() {
  const error = new AppError('已取消 IPPure 出口检测', 409);
  error.name = 'AbortError';
  return error;
}

export function createIppureProbe(binary) {
  return createNodeProbe(binary, (proxy, signal) =>
    requestProbeJson(INFO_URL, proxy, {
      label: 'IPPure',
      limit: 64_000,
      signal,
      responseError(response) {
        if (response.statusCode !== 429) return;
        return rateLimited(retryDelay(response.headers['retry-after']));
      },
    }),
  );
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

export function ippureService({ store, probe, now = Date.now, batchAuthorized = false }) {
  const enabled = typeof probe === 'function';
  const completed = new EventTarget();
  setMaxListeners(0, completed);
  let running = false;
  let nextAllowed = 0;
  let blockedUntil = 0;

  function source(sourceId) {
    const { config, snapshot } = store.get('source', requiredText(sourceId, '订阅来源', 100));
    return {
      nodes: snapshot?.nodes ?? [],
      version: snapshot?.exportKey ?? snapshot?.updatedAt ?? null,
      route: config.probeRoute,
    };
  }

  function list(sourceId) {
    const { nodes, version, route } = source(sourceId);
    return {
      version,
      nodes: nodes.map((node, index) => ({
        index,
        name: node.name,
        type: node.type,
        supported: isProbeSupported(node, { route }),
      })),
    };
  }

  async function check({ sourceId, nodeIndex, version } = {}) {
    requireProbe();
    const current = source(sourceId);
    if (version !== current.version) throw new AppError('订阅已刷新，请重新载入节点后再检测', 409);
    if (!Number.isSafeInteger(nodeIndex) || nodeIndex < 0 || nodeIndex >= current.nodes.length) {
      throw new AppError('请选择一个可检测的节点');
    }
    const node = current.nodes[nodeIndex];
    if (current.route === 'home' && !isProbeSupported(node, { route: current.route }))
      throw new AppError('所选通道不支持此节点的传输协议', 422);
    return { name: node.name, type: node.type, ...(await checkNode(node, { sourceId })) };
  }

  function requireProbe() {
    if (!enabled) throw new AppError('请配置 Mihomo 程序以检测节点出口', 503);
  }

  function requireSupported(node) {
    requireProbe();
    if (!isProbeSupported(node)) throw new AppError('此节点需要独立代理入口才能检测出口');
  }

  async function checkNode(node, options = {}) {
    requireSupported(node);
    if (running) throw new AppError('已有出口检测正在运行', 409);
    if (now() < Math.max(nextAllowed, blockedUntil)) {
      throw new AppError('出口检测请求间隔过短，请稍后再试', 429);
    }
    return runProbe(node, options);
  }

  async function checkBatchNode(node, { signal, ...options } = {}) {
    requireSupported(node);
    try {
      while (!signal?.aborted) {
        const time = now();
        if (time < blockedUntil) throw rateLimited(blockedUntil - time);
        if (running) {
          await once(completed, 'idle', { signal });
        } else if (time < nextAllowed) {
          await timers.setTimeout(nextAllowed - time, undefined, { signal });
        } else {
          return await runProbe(node, { ...options, signal });
        }
      }
      throw cancelled();
    } catch (error) {
      if (signal?.aborted) throw cancelled();
      throw error;
    }
  }

  async function runProbe(node, options) {
    const { signal } = options;
    running = true;
    try {
      const raw = await probe(node, options);
      if (signal?.aborted) throw cancelled();
      const info = normalizeInfo(raw);
      return { ...info, checkedAt: new Date(now()).toISOString() };
    } catch (error) {
      if (error?.code === 'PROBE_HOME_OFFLINE') throw error;
      if (error?.status === 429) {
        const retryMs = Math.max(
          MIN_QUOTA_COOLDOWN,
          Number.isFinite(error.retryMs) ? error.retryMs : 0,
        );
        blockedUntil = now() + retryMs;
        throw rateLimited(retryMs);
      }
      if (signal?.aborted) throw cancelled();
      switch (error?.status) {
        case 503:
          throw new AppError('Mihomo 当前不可用，请检查程序配置', 503);
        case 504:
          throw new AppError('通过该节点连接 IPPure 超时', 504);
        default:
          throw new AppError('所选节点无法连接 IPPure 或未返回有效结果', 502);
      }
    } finally {
      nextAllowed = now() + REQUEST_SPACING;
      running = false;
      completed.dispatchEvent(new Event('idle'));
    }
  }

  return {
    enabled,
    list,
    check,
    checkNode,
    checkBatchNode: enabled && batchAuthorized === true ? checkBatchNode : undefined,
  };
}
