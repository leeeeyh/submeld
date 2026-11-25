import { isIP } from 'node:net';
import { AppError } from '../domain/errors.mjs';
import { requiredText } from '../domain/validation.mjs';
import { createNodeProbe, isProbeSupported, requestProbeJson } from './exit-probe.mjs';

const INFO_URL = 'https://my.ippure.com/v1/info';

function retryDelay(value) {
  const numeric = Number(value);
  const delay =
    typeof value === 'string' && /^\d+$/.test(value)
      ? numeric * 1000
      : Date.parse(value) - Date.now();
  return Math.max(30_000, Number.isFinite(delay) ? delay : 30_000);
}

export function createIppureProbe(binary) {
  return createNodeProbe(binary, (proxy, signal) =>
    requestProbeJson(INFO_URL, proxy, {
      label: 'IPPure',
      limit: 64_000,
      signal,
      responseError(response) {
        if (response.statusCode !== 429) return;
        const error = new AppError('IPPure 返回请求频率限制，请稍后再试', 429);
        error.retryMs = retryDelay(response.headers['retry-after']);
        return error;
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
        supported: isProbeSupported(node),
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
    return { name: node.name, type: node.type, ...(await checkNode(node)) };
  }

  function requireProbe() {
    if (typeof probe !== 'function') throw new AppError('请配置 Mihomo 程序以检测节点出口', 503);
  }

  async function checkNode(node) {
    requireProbe();
    if (!isProbeSupported(node)) throw new AppError('此节点需要独立代理入口才能检测出口');
    if (running) throw new AppError('已有出口检测正在运行', 409);
    if (now() < nextAllowed) throw new AppError('出口检测请求间隔过短，请稍后再试', 429);
    running = true;
    try {
      const info = normalizeInfo(await probe(node));
      return { ...info, checkedAt: new Date(now()).toISOString() };
    } catch (error) {
      switch (error?.status) {
        case 429: {
          const retryMs = Number.isFinite(error.retryMs) ? error.retryMs : 30_000;
          nextAllowed = now() + Math.max(30_000, retryMs);
          throw new AppError('IPPure 返回请求频率限制，请稍后再试', 429);
        }
        case 503:
          throw new AppError('Mihomo 当前不可用，请检查程序配置', 503);
        case 504:
          throw new AppError('通过该节点连接 IPPure 超时', 504);
        default:
          throw new AppError('所选节点无法连接 IPPure 或未返回有效结果', 502);
      }
    } finally {
      nextAllowed = Math.max(nextAllowed, now() + 3000);
      running = false;
    }
  }

  return { enabled: typeof probe === 'function', list, check, checkNode };
}
