import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { domainToASCII } from 'node:url';
import { AppError } from '../domain/errors.mjs';
import { canonicalValue, nodeConnectionKey } from '../domain/node-identity.mjs';
import { AI_SERVICES, aiCandidates } from '../domain/node-ai.mjs';
import { MEDIA_CHECK_SERVICES, SERVICE_CHECKS } from '../domain/node-media.mjs';
import { timeZoneName } from '../domain/time-zone.mjs';
import { connectivityKey } from '../domain/source-export.mjs';
import { isProbeSupported } from './exit-probe.mjs';
import { MEDIA_PROBE_STATUSES } from './node-attributes.mjs';

const NODE_TIMEOUT_MS = 30_000;
const RESULT_LIFETIME_MS = 24 * 60 * 60 * 1000;
const QUALITY_LIFETIME_MS = 15 * 60 * 1000;
const MAX_QUALITY_RESULTS = 10_000;
const LABEL_LIMIT = 300;
const UNKNOWN_SOURCE = '找不到可检测的订阅来源';
const NODE_ID = /^[A-Za-z0-9_-]{43}(?:-[1-9]\d{0,7})?$/;
const EMPTY_RESULT = Object.freeze({
  checkedAt: null,
  exitIp: null,
  latencyMs: null,
  country: null,
  countryCode: null,
  region: null,
  city: null,
  postalCode: null,
  timezone: null,
  timezoneSource: null,
  latitude: null,
  longitude: null,
  accuracyRadius: null,
  asn: null,
  organization: null,
  locationProvider: null,
  error: null,
});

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
  const code = result?.countryCode;
  output.countryCode =
    typeof code === 'string' && /^[a-z]{2}$/i.test(code) ? code.toUpperCase() : null;
  const provider = result?.locationProvider ?? result?.provider;
  output.locationProvider = ['db-ip', 'mmdb'].includes(provider) ? provider : null;
  output.timezone = timeZoneName(result?.timezone);
  const timezoneSource = result?.timezoneSource;
  if (output.timezone && ['mmdb', 'coordinates'].includes(timezoneSource)) {
    output.timezoneSource = timezoneSource;
  }
  return output;
}

function validIp(value) {
  return typeof value === 'string' && isIP(value.trim()) ? value.trim() : null;
}

function qualityResult(result, at) {
  const ip = validIp(result?.ip);
  if (!ip) return null;
  return {
    ip,
    fraudScore: isIP(ip) === 4 ? numeric(result.fraudScore, 0, 100) : null,
    isResidential: typeof result.isResidential === 'boolean' ? result.isResidential : null,
    isBroadcast: typeof result.isBroadcast === 'boolean' ? result.isBroadcast : null,
    checkedAt: new Date(at).toISOString(),
  };
}

function currentQuality(record, at) {
  return record && (record.expiresAt === null || at < record.expiresAt);
}

function timedOut(error, deadline) {
  return deadline.aborted || error?.name === 'TimeoutError' || error?.status === 504;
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

export function nodeStatusService({
  store,
  probe,
  locate,
  checkQuality,
  checkQualityBatch,
  attributes,
  mediaProbe,
  concurrency = 2,
  now = Date.now,
}) {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 8)
    throw new AppError('节点检测并发必须是 1 到 8 的整数');
  const mediaConcurrency = Math.min(2, concurrency);
  const secret = randomBytes(32);
  const results = new Map();
  const mediaStates = new Map();
  const qualities = new Map();
  const downstreamSkipped = new Set();
  let active = null;
  let latest = null;
  let mediaActive = null;
  let mediaLatest = null;
  let updateActive = null;
  let updateLatest = null;
  let manualQuality = false;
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
          .update(JSON.stringify([sourceId, config.probeRoute ?? 'cloud', canonicalValue(node)]))
          .digest('base64url');
        const count = (duplicates.get(identity) ?? 0) + 1;
        duplicates.set(identity, count);
        const id = count === 1 ? identity : `${identity}-${count}`;
        const host = hostOf(node.server);
        const type = nodeType(node.type);
        const port = Number.isInteger(node.port) ? numeric(node.port, 1, 65_535) : null;
        const probeRoute = config.probeRoute ?? 'cloud';
        const supported = Boolean(
          host && type && port && isProbeSupported(node, { route: probeRoute }),
        );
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
            probeRoute,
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

  function activeQualities() {
    const byNode = new Map();
    if (!qualities.size) return byNode;
    const at = now();
    for (const { info, node } of index().rows.values()) {
      const record = qualities.get(info.id);
      if (!currentQuality(record, at)) continue;
      const { fraudScore, isResidential } = record.value;
      if (!byNode.has(info.sourceId)) byNode.set(info.sourceId, new Map());
      byNode.get(info.sourceId).set(nodeConnectionKey(node), { fraudScore, isResidential });
    }
    return byNode;
  }

  function prune(rows) {
    const at = now();
    for (const [id, result] of results) {
      const activeResult = [active, updateActive].some(
        (job) => job?.ids.has(id) && job.info.status === 'running',
      );
      if (!activeResult && (!rows.has(id) || at - result.at >= RESULT_LIFETIME_MS)) {
        results.delete(id);
      }
    }
    for (const [id, record] of qualities) {
      if (!rows.has(id) || !currentQuality(record, at)) qualities.delete(id);
    }
    for (const id of downstreamSkipped) {
      if (!results.has(id)) downstreamSkipped.delete(id);
    }
    for (const id of mediaStates.keys()) {
      if (!rows.has(id)) mediaStates.delete(id);
    }
  }

  function setResult(id, status, info = EMPTY_RESULT) {
    results.set(id, { at: now(), row: { status, ...info } });
  }

  function saveQuality(id, value, batchId) {
    qualities.delete(id);
    qualities.set(id, {
      expiresAt: null,
      batchId,
      value,
      exitBasis: results.get(id)?.row.exitIp ?? value.ip,
    });
    if (qualities.size > MAX_QUALITY_RESULTS) qualities.delete(qualities.keys().next().value);
  }

  function publicRow({ info, node }) {
    const quality = qualities.get(info.id);
    return {
      ...info,
      ...(results.get(info.id)?.row ?? {
        ...EMPTY_RESULT,
        status: info.supported ? 'unchecked' : 'unsupported',
        error: info.supported
          ? null
          : info.probeRoute === 'home'
            ? 'SSH 家宽检测需要独立 TCP 代理入口'
            : '此节点没有可独立测试的代理入口',
      }),
      ...(attributes && {
        attributes: attributes.describe(info.sourceId, node),
        mediaState: mediaStates.get(info.id) ?? 'unchecked',
      }),
      ...(currentQuality(quality, now()) && { quality: { ...quality.value } }),
      ...(downstreamSkipped.has(info.id) && { downstreamSkipped: true }),
    };
  }

  function select(rows, nodeIds) {
    if (!Array.isArray(nodeIds) || !nodeIds.length || nodeIds.some((id) => typeof id !== 'string'))
      throw new AppError('请选择需要操作的节点');
    const available = new Set(rows.map(({ info }) => info.id));
    if (nodeIds.some((id) => !available.has(id))) {
      throw new AppError('选择的节点已变化，请刷新节点列表', 409);
    }
    const selected = new Set(nodeIds);
    return rows.filter(({ info }) => selected.has(info.id));
  }

  function view(sourceId = 'all') {
    const data = index();
    prune(data.rows);
    const rows = scopedRows(data, sourceId).map(publicRow);
    const ai = AI_SERVICES.map(({ id, name }) => ({
      id,
      name,
      candidates: aiCandidates(
        rows.map((row) => ({ ...row.attributes, name: row.name, id: row.id })),
        id,
      ).map((node) => ({
        id: node.id,
        name: node.name,
        backupOnly: node.tags?.includes(`${id}-backup`) === true,
        samples: node.media[id].probe.samples,
        successRate: node.media[id].probe.successRate,
      })),
    }));
    return {
      ai,
      available: !stopped && typeof probe === 'function',
      ipPureAvailable: !stopped && typeof checkQuality === 'function',
      ipPureBatchAvailable: !stopped && typeof checkQualityBatch === 'function',
      mediaAvailable: !stopped && Boolean(attributes) && typeof mediaProbe === 'function',
      sources: data.sources,
      job: latest && { ...latest },
      mediaJob: mediaLatest && { ...mediaLatest },
      updateJob: updateState(),
      rows,
    };
  }

  function editTags({ nodeIds, tags, operation, playback, aiPreference } = {}) {
    if (stopped || !attributes) throw new AppError('节点标签服务不可用', 503);
    const allRows = [...index().rows.values()];
    const rows = select(allRows, nodeIds);
    if (aiPreference) {
      if (rows.length !== 1) throw new AppError('请选择一个 AI 主备节点');
      const entry = ({ info, node }) => ({ sourceId: info.sourceId, node });
      attributes.preferAi(
        allRows.map(entry),
        entry(rows[0]),
        aiPreference.service,
        aiPreference.role,
      );
      return { rows: rows.map(publicRow) };
    }
    attributes.edit(
      rows.map(({ info, node }) => ({ sourceId: info.sourceId, node })),
      {
        tags,
        operation,
        playback,
      },
    );
    return { rows: rows.map(publicRow) };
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
    if (updateActive || manualQuality)
      throw new AppError('节点更新或质量检测正在运行，请稍后重试', 409);
    manualQuality = true;
    try {
      const result = await checkQuality(row.node, { sourceId: row.info.sourceId });
      if (!index().rows.has(nodeId)) throw new AppError('节点已变化，请刷新节点列表', 409);
      return { id: nodeId, ...result };
    } finally {
      manualQuality = false;
    }
  }

  function finish(job, status) {
    const time = now();
    job.info.status = status;
    job.info.finishedAt = new Date(time).toISOString();
    if (job.info.stages?.quality) {
      for (const id of job.ids) {
        const quality = qualities.get(id);
        if (quality?.batchId === job.info.id) quality.expiresAt = time + QUALITY_LIFETIME_MS;
      }
    }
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

  function progress(job, ok) {
    job.info.completed += 1;
    if (ok) job.info.ok += 1;
    else job.info.failed += 1;
    if (job.parent) {
      job.parent.completed += 1;
      if (ok) job.parent.ok += 1;
      else job.parent.failed += 1;
    }
  }

  function recordExitOutcome(job, id, ok) {
    if (!job.successful) return;
    if (ok) {
      job.successful.add(id);
      return;
    }
    const downstream = Object.values(job.parent.stages).filter((stage) => stage !== job.info);
    if (downstream.length) downstreamSkipped.add(id);
    for (const stage of downstream) {
      stage.skipped += 1;
      stage.completed += 1;
      job.parent.skipped += 1;
      job.parent.completed += 1;
    }
  }

  function settled(job, row, result, ok) {
    const { info, node } = row;
    const output = {
      ...result,
      checkedAt: new Date(now()).toISOString(),
    };
    try {
      attributes?.recordSample(info.sourceId, node, { ...output, ok });
    } catch {
      output.error ??= '未能保存本次稳定性记录';
    }
    if (ok && output.exitIp) {
      const quality = qualities.get(info.id);
      if (quality && quality.exitBasis !== output.exitIp) qualities.delete(info.id);
    }
    setResult(info.id, ok ? 'success' : 'failed', output);
    progress(job, ok);
    recordExitOutcome(job, info.id, ok);
  }

  async function runNode(job, row) {
    const { info, node } = row;
    const { id } = info;
    const deadline = AbortSignal.timeout(NODE_TIMEOUT_MS);
    const signal = AbortSignal.any([job.controller.signal, deadline]);
    setResult(id, 'running');
    try {
      const result = await probe(node, { signal, sourceId: info.sourceId });
      signal.throwIfAborted();
      const exitIp = validIp(result?.ip);
      if (!exitIp) {
        settled(job, row, { ...EMPTY_RESULT, error: '探测响应没有有效的出口 IP' }, false);
        return;
      }
      const details =
        typeof locate === 'function'
          ? await waitForLocation(location(exitIp, job, signal), signal)
          : {};
      if (job.controller.signal.aborted) return;
      settled(
        job,
        row,
        {
          ...metadata(details),
          exitIp,
          latencyMs: numeric(result.latencyMs, 0),
        },
        true,
      );
    } catch (error) {
      if (!job.controller.signal.aborted) {
        if (error?.code === 'PROBE_HOME_OFFLINE') {
          setResult(id, 'unavailable', { ...EMPTY_RESULT, error: error.message });
          job.info.unavailable = (job.info.unavailable ?? 0) + 1;
          if (job.parent) job.parent.unavailable = (job.parent.unavailable ?? 0) + 1;
          progress(job, false);
          recordExitOutcome(job, id, false);
          return;
        }
        settled(
          job,
          row,
          {
            ...EMPTY_RESULT,
            error: timedOut(error, deadline) ? '节点检测超时' : '节点连接失败或无法查询出口 IP',
          },
          false,
        );
      }
    }
  }

  async function work(job, rows, runner, concurrency) {
    const pending = rows.values();
    async function worker() {
      for (const row of pending) {
        if (job.controller.signal.aborted) return;
        await runner(job, row);
      }
    }

    await Promise.all(Array.from({ length: Math.min(rows.length, concurrency) }, worker));
  }

  function assertAvailable() {
    if (active || mediaActive || updateActive || manualQuality)
      throw new AppError('上一批节点检测仍在运行或正在清理，请稍后重试', 409);
  }

  function jobFor(rows, extra) {
    return {
      info: {
        id: randomUUID(),
        status: 'running',
        total: rows.length,
        completed: 0,
        ok: 0,
        failed: 0,
        startedAt: new Date(now()).toISOString(),
        finishedAt: null,
        ...extra,
      },
      ids: new Set(rows.map(({ info }) => info.id)),
      controller: new AbortController(),
    };
  }

  function start({ sourceId = 'all', nodeIds } = {}) {
    if (stopped || typeof probe !== 'function')
      throw new AppError('节点检测服务未配置或不可用', 503);
    assertAvailable();
    const data = index();
    prune(data.rows);
    let rows = scopedRows(data, sourceId);
    if (nodeIds !== undefined) rows = select(rows, nodeIds);

    const supported = rows.filter(({ info }) => info.supported);
    if (!supported.length) throw new AppError('没有可独立检测的节点');
    const job = { ...jobFor(supported, { sourceId }), locations: new Map() };
    for (const id of job.ids) setResult(id, 'queued');
    active = job;
    latest = job.info;
    job.done = work(job, supported, runNode, concurrency)
      .then(() => {
        if (!job.controller.signal.aborted) finish(job, 'completed');
      })
      .finally(() => {
        active = null;
      });
    return { job: { ...job.info } };
  }

  async function checkSource(sourceId) {
    while (!stopped && (active || mediaActive || updateActive || manualQuality)) await delay(100);
    if (stopped || typeof probe !== 'function')
      throw new AppError('节点检测服务未配置或不可用', 503);
    const rows = scopedRows(index(), sourceId);
    const supported = rows.some(({ info }) => info.supported);
    if (supported) {
      start({ sourceId });
      const task = active;
      await task.done;
      if (task.info.status !== 'completed') throw new AppError('本轮连通检测未完成', 409);
    }
    const statuses = Object.fromEntries(
      rows.map(({ info, node }) => [
        connectivityKey(node),
        info.supported ? (results.get(info.id)?.row.status ?? 'unchecked') : 'unsupported',
      ]),
    );
    if (Object.values(statuses).includes('unavailable'))
      throw new AppError('家宽通道未连接，本轮连通检测未完成', 503);
    return {
      checkedAt: new Date(now()).toISOString(),
      total: rows.length,
      failed: rows.filter(({ node }) => statuses[connectivityKey(node)] === 'failed').length,
      results: statuses,
    };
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

  async function runMedia(job, { info, node }) {
    const { services } = job.info;
    const deadline = AbortSignal.timeout(NODE_TIMEOUT_MS);
    const signal = AbortSignal.any([job.controller.signal, deadline]);
    mediaStates.set(info.id, 'running');
    let report;
    let message = '探测未返回有效结果';
    try {
      report = await mediaProbe(node, { services, signal, sourceId: info.sourceId });
      signal.throwIfAborted();
    } catch (error) {
      if (error?.code === 'PROBE_HOME_OFFLINE') {
        mediaStates.set(info.id, 'unavailable');
        progress(job, false);
        return;
      }
      message = timedOut(error, deadline) ? '流媒体检测超时' : '流媒体连接失败';
      report = null;
    }
    if (job.controller.signal.aborted) return;
    const observations = Object.fromEntries(
      services.map((service) => [
        service,
        MEDIA_PROBE_STATUSES.includes(report?.[service]?.status)
          ? report[service]
          : { status: 'failed', detail: message },
      ]),
    );
    let ok = false;
    try {
      attributes.recordMedia(info.sourceId, node, observations);
      ok = Object.values(observations).some(({ status }) => status !== 'failed');
    } catch {
      // A storage failure marks this row failed and leaves its previous observations intact.
    }
    mediaStates.set(info.id, ok ? 'success' : 'failed');
    progress(job, ok);
  }

  function startMedia({ nodeIds, services = MEDIA_CHECK_SERVICES } = {}) {
    if (stopped || !attributes || typeof mediaProbe !== 'function') {
      throw new AppError('未配置流媒体检测', 503);
    }
    assertAvailable();
    if (
      !Array.isArray(services) ||
      !services.length ||
      services.some((service) => !SERVICE_CHECKS.includes(service))
    ) {
      throw new AppError('请选择要检测的流媒体服务');
    }
    const rows = select([...index().rows.values()], nodeIds).filter(({ info }) => info.supported);
    if (!rows.length) throw new AppError('选中的节点均不支持独立检测');
    const job = jobFor(rows, { sourceId: 'all', services: [...new Set(services)] });
    mediaStates.clear();
    for (const id of job.ids) mediaStates.set(id, 'queued');
    mediaActive = job;
    mediaLatest = job.info;
    void work(job, rows, runMedia, mediaConcurrency)
      .then(() => {
        if (!job.controller.signal.aborted) finish(job, 'completed');
      })
      .finally(() => {
        mediaActive = null;
      });
    return { job: { ...job.info } };
  }

  function cancelMedia({ id } = {}) {
    if (id && id !== mediaLatest?.id) throw new AppError('流媒体检测任务不存在', 404);
    if (mediaActive?.info.status === 'running') {
      finish(mediaActive, 'cancelled');
      mediaActive.controller.abort();
      for (const rowId of mediaActive.ids) {
        if (['queued', 'running'].includes(mediaStates.get(rowId)))
          mediaStates.set(rowId, 'cancelled');
      }
    }
    return { job: mediaLatest && { ...mediaLatest } };
  }

  function updateState() {
    return (
      updateLatest && {
        ...updateLatest,
        stages: Object.fromEntries(
          Object.entries(updateLatest.stages).map(([name, stage]) => [name, { ...stage }]),
        ),
      }
    );
  }

  async function updateQuality(job, rows) {
    const { signal } = job.controller;
    for (const { info, node } of rows) {
      if (signal.aborted) return;
      try {
        const record = await checkQualityBatch(node, { signal, sourceId: info.sourceId });
        if (signal.aborted) return;
        const at = now();
        const value = qualityResult(record, at);
        if (value) saveQuality(info.id, value, job.parent.id);
        progress(job, Boolean(value));
      } catch (error) {
        if (signal.aborted) return;
        progress(job, false);
        if (error?.status === 429 || error?.code === 'IPPURE_RATE_LIMIT') {
          job.info.status = 'limited';
          return;
        }
      }
    }
  }

  async function runUpdate(job, rows) {
    const { info, controller } = job;
    let eligible = rows;
    for (const [name, stage] of Object.entries(info.stages)) {
      if (controller.signal.aborted) return;
      stage.status = 'running';
      const phase = { info: stage, parent: info, controller };
      if (name === 'exit') {
        phase.locations = new Map();
        phase.successful = new Set();
        for (const id of job.ids) {
          downstreamSkipped.delete(id);
          setResult(id, 'queued');
        }
        await work(phase, rows, runNode, concurrency);
        eligible = rows.filter(({ info: row }) => phase.successful.has(row.id));
      } else if (name === 'media') {
        phase.info.services = SERVICE_CHECKS;
        for (const { info: row } of eligible) mediaStates.set(row.id, 'queued');
        await work(phase, eligible, runMedia, mediaConcurrency);
      } else {
        await updateQuality(phase, eligible);
      }
      if (stage.status === 'running') stage.status = 'completed';
    }
    if (!controller.signal.aborted) finish(job, 'completed');
  }

  function startUpdate({ sourceId = 'all', nodeIds } = {}) {
    if (stopped || typeof probe !== 'function')
      throw new AppError('节点更新需要可用的出口探测服务', 503);
    const enabled = [
      'exit',
      ...(attributes && typeof mediaProbe === 'function' ? ['media'] : []),
      ...(typeof checkQualityBatch === 'function' ? ['quality'] : []),
    ];
    assertAvailable();
    const data = index();
    prune(data.rows);
    const scoped = scopedRows(data, sourceId);
    const candidates = nodeIds === undefined ? scoped : select(scoped, nodeIds);
    const rows = candidates.filter(({ info }) => info.supported);
    if (!rows.length) throw new AppError('没有可独立检测的节点');
    const stages = Object.fromEntries(
      enabled.map((name) => [
        name,
        { total: rows.length, completed: 0, ok: 0, failed: 0, skipped: 0, status: 'queued' },
      ]),
    );
    const job = jobFor(rows, {
      sourceId,
      nodeCount: rows.length,
      total: rows.length * enabled.length,
      skipped: 0,
      stages,
    });
    updateActive = job;
    updateLatest = job.info;
    void runUpdate(job, rows)
      .catch(() => cancelUpdate({ id: job.info.id }))
      .finally(() => {
        updateActive = null;
      });
    return { job: updateState() };
  }

  function cancelUpdate({ id } = {}) {
    if (id && id !== updateLatest?.id) throw new AppError('节点更新任务不存在', 404);
    if (updateActive?.info.status === 'running') {
      const { controller, info, ids } = updateActive;
      finish(updateActive, 'cancelled');
      controller.abort();
      if (info.stages.exit?.status === 'running') {
        for (const rowId of ids) {
          if (['queued', 'running'].includes(results.get(rowId)?.row.status))
            setResult(rowId, 'cancelled');
        }
      }
      if (info.stages.media?.status === 'running') {
        for (const rowId of ids) {
          if (['queued', 'running'].includes(mediaStates.get(rowId)))
            mediaStates.set(rowId, 'cancelled');
        }
      }
      for (const stage of Object.values(info.stages)) {
        if (['queued', 'running'].includes(stage.status)) stage.status = 'cancelled';
      }
    }
    return { job: updateState() };
  }

  function stop() {
    stopped = true;
    cancel();
    cancelMedia();
    cancelUpdate();
    results.clear();
    mediaStates.clear();
    qualities.clear();
    downstreamSkipped.clear();
  }

  return {
    view,
    activeQualities,
    start,
    checkSource,
    cancel,
    checkIppure,
    editTags,
    startMedia,
    cancelMedia,
    startUpdate,
    cancelUpdate,
    stop,
  };
}
