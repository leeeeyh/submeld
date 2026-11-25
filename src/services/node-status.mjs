import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import { AppError } from '../domain/errors.mjs';
import { isProbeSupported } from './exit-probe.mjs';

const CONCURRENCY = 4;
const NODE_TIMEOUT_MS = 30_000;
const RESULT_LIFETIME_MS = 24 * 60 * 60 * 1000;
const LABEL_LIMIT = 300;
const UNKNOWN_SOURCE = '找不到可检测的订阅来源';
const NODE_ID = /^[A-Za-z0-9_-]{43}(?:-[1-9]\d{0,7})?$/;
const EMPTY_RESULT = Object.freeze({
  checkedAt: null,
  exitIp: null,
  latencyMs: null,
  country: null,
  region: null,
  city: null,
  postalCode: null,
  latitude: null,
  longitude: null,
  accuracyRadius: null,
  asn: null,
  organization: null,
  locationProvider: null,
  error: null,
});

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
}

function label(value) {
  if (typeof value !== 'string' || /[a-z][a-z0-9+.-]*:\/\//i.test(value)) return null;
  return (
    value
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .trim()
      .slice(0, LABEL_LIMIT) || null
  );
}

function hostOf(value) {
  if (typeof value !== 'string' || !value || value.length > 253 || /[\s/@?#\\]/.test(value)) {
    return null;
  }

  const host = value.replace(/^\[([0-9a-f:]+)\]$/i, '$1');
  if (isIP(host)) return host;
  const ascii = domainToASCII(host);
  return ascii && ascii.length <= 253 && /^[a-z0-9.-]+$/i.test(ascii) ? ascii : null;
}

function nodeType(value) {
  return typeof value === 'string' && /^[a-z0-9_-]{1,32}$/i.test(value) ? value : null;
}

function numeric(value, min, max = Infinity) {
  return Number.isFinite(value) && value >= min && value <= max ? value : null;
}

function metadata(result) {
  const output = { ...EMPTY_RESULT };
  for (const field of ['country', 'region', 'city', 'postalCode', 'organization']) {
    output[field] = label(result?.[field]);
  }
  output.latitude = numeric(result?.latitude, -90, 90);
  output.longitude = numeric(result?.longitude, -180, 180);
  output.accuracyRadius = numeric(result?.accuracyRadius, 0);
  output.asn = Number.isSafeInteger(result?.asn) ? numeric(result.asn, 1) : null;
  const provider = result?.locationProvider ?? result?.provider;
  output.locationProvider = ['db-ip', 'mmdb'].includes(provider) ? provider : null;
  return output;
}

function validIp(value) {
  return typeof value === 'string' && isIP(value.trim()) ? value.trim() : null;
}

function failure(error, deadline) {
  if (deadline.aborted || error?.name === 'TimeoutError' || error?.status === 504) {
    return '节点检测超时';
  }
  return '节点连接失败或无法查询出口 IP';
}

function waitForLocation(pending, signal) {
  if (signal.aborted) return {};
  return new Promise((resolve) => {
    const cancel = () => resolve({});
    signal.addEventListener('abort', cancel, { once: true });
    pending.then((details) => {
      signal.removeEventListener('abort', cancel);
      resolve(details);
    });
  });
}

export function nodeStatusService({ store, probe, locate, checkQuality, now = Date.now }) {
  const secret = randomBytes(32);
  const results = new Map();
  let active = null;
  let latest = null;
  let stopped = false;

  function index() {
    const sources = [];
    const rows = new Map();
    for (const { id: sourceId, config, snapshot } of store.list('source')) {
      if (config.enabled === false) continue;
      const sourceName = label(config.name) || '订阅来源';
      const duplicates = new Map();
      const entries = (snapshot?.nodes ?? []).filter((node) => node && typeof node === 'object');
      sources.push({ id: sourceId, name: sourceName, count: entries.length });
      for (const node of entries) {
        const identity = createHmac('sha256', secret)
          .update(JSON.stringify([sourceId, canonical(node)]))
          .digest('base64url');
        const count = (duplicates.get(identity) ?? 0) + 1;
        duplicates.set(identity, count);
        const id = count === 1 ? identity : `${identity}-${count}`;
        const host = hostOf(node.server);
        const type = nodeType(node.type);
        const port = Number.isInteger(node.port) ? numeric(node.port, 1, 65_535) : null;
        const supported = Boolean(host && type && port && isProbeSupported(node));
        rows.set(id, {
          info: {
            id,
            sourceId,
            sourceName,
            name: label(node.name) || '未命名节点',
            type,
            host,
            port,
            supported,
          },
          node,
        });
      }
    }
    return { sources, rows };
  }

  function scopedRows(data, sourceId) {
    if (sourceId !== 'all' && !data.sources.some(({ id }) => id === sourceId)) {
      throw new AppError(UNKNOWN_SOURCE, 404);
    }
    return [...data.rows.values()].filter(
      ({ info }) => sourceId === 'all' || info.sourceId === sourceId,
    );
  }

  function prune(rows) {
    const at = now();
    for (const [id, result] of results) {
      const activeResult = active?.ids.has(id) && active.info.status === 'running';
      if (!activeResult && (!rows.has(id) || at - result.at >= RESULT_LIFETIME_MS)) {
        results.delete(id);
      }
    }
  }

  function setResult(id, status, info = EMPTY_RESULT) {
    results.set(id, { at: now(), row: { status, ...info } });
  }

  function view(sourceId = 'all') {
    const data = index();
    prune(data.rows);
    return {
      available: !stopped && typeof probe === 'function',
      ipPureAvailable: !stopped && typeof checkQuality === 'function',
      sources: data.sources,
      job: latest && { ...latest },
      rows: scopedRows(data, sourceId).map(({ info }) => ({
        ...info,
        ...(results.get(info.id)?.row ?? {
          ...EMPTY_RESULT,
          status: info.supported ? 'unchecked' : 'unsupported',
          error: info.supported ? null : '此节点没有可独立测试的代理入口',
        }),
      })),
    };
  }

  async function checkIppure({ nodeId } = {}) {
    if (stopped || typeof checkQuality !== 'function') {
      throw new AppError('请配置 Mihomo 程序以检测 IPPure', 503);
    }
    if (typeof nodeId !== 'string' || !NODE_ID.test(nodeId)) {
      throw new AppError('请选择一个节点');
    }
    const row = index().rows.get(nodeId);
    if (!row) throw new AppError('节点已变化，请刷新节点列表', 409);
    if (!row.info.supported) throw new AppError('此节点没有可独立测试的代理入口', 422);
    const result = await checkQuality(row.node);
    if (!index().rows.has(nodeId)) throw new AppError('节点已变化，请刷新节点列表', 409);
    return { id: nodeId, ...result };
  }

  function finish(job, status) {
    job.info.status = status;
    job.info.finishedAt = new Date(now()).toISOString();
  }

  function location(ip, job, signal) {
    if (!job.locations.has(ip)) {
      const result = Promise.resolve()
        .then(() => locate(ip, { signal }))
        .catch(() => ({}));
      job.locations.set(ip, result);
    }
    return job.locations.get(ip);
  }

  function settled(job, id, result, ok) {
    setResult(id, ok ? 'success' : 'failed', {
      ...result,
      checkedAt: new Date(now()).toISOString(),
    });
    job.info.completed += 1;
    if (ok) job.info.ok += 1;
    else job.info.failed += 1;
  }

  async function runNode(job, { info, node }) {
    const { id } = info;
    const deadline = AbortSignal.timeout(NODE_TIMEOUT_MS);
    const signal = AbortSignal.any([job.controller.signal, deadline]);
    setResult(id, 'running');
    try {
      const result = await probe(node, { signal });
      signal.throwIfAborted();
      const exitIp = validIp(result?.ip);
      if (!exitIp) {
        settled(job, id, { ...EMPTY_RESULT, error: '探测响应没有有效的出口 IP' }, false);
        return;
      }
      const details =
        typeof locate === 'function'
          ? await waitForLocation(location(exitIp, job, signal), signal)
          : {};
      if (job.controller.signal.aborted) return;
      settled(
        job,
        id,
        {
          ...metadata(details),
          exitIp,
          latencyMs: numeric(result.latencyMs, 0),
        },
        true,
      );
    } catch (error) {
      if (!job.controller.signal.aborted) {
        settled(job, id, { ...EMPTY_RESULT, error: failure(error, deadline) }, false);
      }
    }
  }

  async function work(job, rows) {
    const pending = rows.values();
    async function worker() {
      for (const row of pending) {
        if (job.controller.signal.aborted) return;
        await runNode(job, row);
      }
    }

    try {
      await Promise.all(Array.from({ length: Math.min(rows.length, CONCURRENCY) }, worker));
      if (!job.controller.signal.aborted) finish(job, 'completed');
    } finally {
      active = null;
    }
  }

  function start({ sourceId = 'all', nodeIds } = {}) {
    if (stopped || typeof probe !== 'function')
      throw new AppError('节点检测服务未配置或不可用', 503);
    if (active) throw new AppError('上一批节点检测仍在运行或正在清理，请稍后重试', 409);
    const data = index();
    prune(data.rows);
    let rows = scopedRows(data, sourceId);
    if (nodeIds !== undefined) {
      if (
        !Array.isArray(nodeIds) ||
        !nodeIds.length ||
        nodeIds.some((id) => typeof id !== 'string')
      ) {
        throw new AppError('请选择需要检测的节点');
      }
      const available = new Set(rows.map(({ info }) => info.id));
      if (nodeIds.some((id) => !available.has(id))) {
        throw new AppError('选择的节点已变化，请刷新节点列表', 409);
      }
      const selected = new Set(nodeIds);
      rows = rows.filter(({ info }) => selected.has(info.id));
    }

    const supported = rows.filter(({ info }) => info.supported);
    if (!supported.length) throw new AppError('没有可独立检测的节点');
    const info = {
      id: randomUUID(),
      status: 'running',
      total: supported.length,
      completed: 0,
      ok: 0,
      failed: 0,
      sourceId,
      startedAt: new Date(now()).toISOString(),
      finishedAt: null,
    };
    const ids = new Set(supported.map(({ info: row }) => row.id));
    for (const id of ids) setResult(id, 'queued');
    const job = { info, ids, locations: new Map(), controller: new AbortController() };
    active = job;
    latest = info;
    void work(job, supported);
    return { job: { ...info } };
  }

  function cancel({ id } = {}) {
    if (id && id !== latest?.id) throw new AppError('节点检测任务不存在', 404);
    if (active?.info.status === 'running') {
      finish(active, 'cancelled');
      active.controller.abort();
      for (const rowId of active.ids) {
        const state = results.get(rowId)?.row.status;
        if (state === 'queued' || state === 'running') setResult(rowId, 'cancelled');
      }
    }
    return { job: latest && { ...latest } };
  }

  function stop() {
    stopped = true;
    cancel();
    results.clear();
  }

  return { view, start, cancel, checkIppure, stop };
}
