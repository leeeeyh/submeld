import { createHash } from 'node:crypto';
import { yamlText } from '../domain/clash-profile.mjs';
import { AppError } from '../domain/errors.mjs';
import { runPipeline } from '../domain/processors.mjs';
import { exportSourceNodes } from '../domain/source-export.mjs';
import { interval, choice, optionalText, pipelineFields } from '../domain/validation.mjs';
import { subscriptionUrl } from './fetch-upstream.mjs';
import { acquireSubscription, linkIssue } from './acquire-subscription.mjs';

const MAX_NODES = 8000;
const DEFAULT_AGENT = 'Clash.Meta';
const HOME_RETRY_BLOCKED = new Set(['non-public-ip', 'redirect', 'response-size']);

function validateSource(body, store, previous) {
  const hideFailedNodes = body.hideFailedNodes ?? previous?.hideFailedNodes ?? false;
  if (typeof hideFailedNodes !== 'boolean') throw new AppError('请选择是否屏蔽失效节点');
  const rawUrls = optionalText(body.urls ?? body.url, '订阅链接', 32_000);
  const urls = [
    ...new Set(
      rawUrls
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => subscriptionUrl(line).href),
    ),
  ];
  const content = optionalText(body.content, '本地订阅', 2_000_000);
  if (!urls.length && !content) throw new AppError('请至少填写一条订阅链接或粘贴节点内容');
  if (urls.length > 12) throw new AppError('单个订阅最多支持 12 条链接');
  const userAgent = optionalText(body.userAgent, 'User-Agent', 200) || DEFAULT_AGENT;
  if (/[^\x20-\x7E]/.test(userAgent)) throw new AppError('User-Agent 只能使用可打印的 ASCII 字符');
  const moduleIds = body.moduleIds ?? [];
  if (
    !Array.isArray(moduleIds) ||
    moduleIds.length > 20 ||
    moduleIds.some((id) => typeof id !== 'string')
  )
    throw new AppError('最多选择 20 个处理模块');
  for (const id of moduleIds) store.get('module', id);
  return {
    name:
      optionalText(body.name, '订阅名称', 100) ||
      (urls.length ? new URL(urls[0]).hostname : '本地节点'),
    urls,
    content,
    route: choice(body.route || 'cloud', ['cloud', 'home', 'auto'], '拉取方式'),
    probeRoute: choice(
      body.probeRoute ?? previous?.probeRoute ?? 'cloud',
      ['cloud', 'home'],
      '节点检测方式',
    ),
    enabled: body.enabled !== false,
    hideFailedNodes,
    userAgent,
    interval: interval(body.interval, 360),
    tags: optionalText(body.tags, '标签', 240),
    notes: optionalText(body.notes, '备注', 1000),
    moduleIds: [...new Set(moduleIds)],
    ...pipelineFields(body),
  };
}

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('base64url');
}

function configKey({ urls, content, userAgent, pipeline, legacyPipeline, moduleIds = [] }) {
  return digest([urls, content, userAgent, pipeline, legacyPipeline, moduleIds]);
}

function protocolCounts(nodes) {
  const counts = new Map();
  for (const { type } of nodes) counts.set(type, (counts.get(type) ?? 0) + 1);
  return Object.fromEntries(counts);
}

function linkInputs(config) {
  const inputs = config.urls.map((url) => ({
    id: digest(['url', url]),
    host: new URL(url).hostname,
    url,
  }));
  if (config.content) {
    inputs.unshift({
      id: digest(['local', config.content]),
      host: '本地内容',
      content: config.content,
    });
  }
  return inputs;
}

function emptyLink({ id, host }) {
  return { id, host, status: 'pending', attempts: [] };
}

function publicLink(link) {
  return {
    id: link.id,
    host: link.host,
    status: link.status,
    count: link.nodes?.length ?? 0,
    protocols: protocolCounts(link.nodes ?? []),
    format: link.format ?? link.issue?.format,
    skipped: link.skipped ?? link.issue?.skipped ?? 0,
    recovered: link.recovered ?? 0,
    warnings: link.warnings ?? link.issue?.warnings ?? [],
    lastUpdated: link.updatedAt,
    lastAttempt: link.attemptedAt,
    lastRoute: link.route,
    error: link.issue?.message,
    issue: link.issue,
    attempts: link.attempts,
    traffic: link.traffic,
  };
}

function selectedRoute(input, config, mode) {
  if (!input.url) return 'local';
  if (mode === 'resume' || mode === 'home') return 'home';
  return config.route === 'auto' ? 'cloud' : config.route;
}

function aggregateStatus(unavailable, healthy, waitingForHome, previous) {
  if (!unavailable.length) return 'fresh';
  if (healthy) return 'partial';
  if (waitingForHome) return 'waiting-home';
  return previous?.nodes?.length ? 'cached' : 'error';
}

function traceStep(type, before, after) {
  const changes = { type, before: before.length, after: after.length, renamed: [], removed: [] };
  if (['rename', 'flag', 'set'].includes(type) && before.length === after.length) {
    for (let index = 0; index < before.length && changes.renamed.length < 20; index += 1) {
      if (before[index].name !== after[index].name) {
        changes.renamed.push({ from: before[index].name, to: after[index].name });
      }
    }
  } else if (before.length > after.length) {
    const remaining = new Map();
    for (const { name } of after) remaining.set(name, (remaining.get(name) ?? 0) + 1);
    for (const { name } of before) {
      const count = remaining.get(name) ?? 0;
      if (count > 0) remaining.set(name, count - 1);
      else if (changes.removed.length < 20) changes.removed.push(name);
    }
  }
  return changes;
}

export function subscriptionService({
  store,
  upstream,
  compatibility,
  advanced,
  checkNodes,
  onChanged = async () => {},
}) {
  const running = new Map();
  const readLink = acquireSubscription({ upstream, compatibility, maxNodes: MAX_NODES });

  async function refreshLink(input, previous, config, at, options) {
    const attempts = options.mode === 'resume' ? (previous?.attempts ?? []).slice(-7) : [];
    async function attempt(route) {
      const started = performance.now();
      const result =
        route === 'home' && !(await options.online())
          ? { issue: { stage: 'tunnel', code: 'home-offline', message: '家宽通道未连接' } }
          : await readLink(input, config, route);
      attempts.push({
        route,
        ok: Boolean(result.data),
        at: new Date().toISOString(),
        durationMs: Math.max(0, Math.round(performance.now() - started)),
        ...result.issue,
      });
      return result;
    }

    let route = selectedRoute(input, config, options.mode);
    let result = await attempt(route);
    if (
      result.issue &&
      route === 'cloud' &&
      config.route === 'auto' &&
      !HOME_RETRY_BLOCKED.has(result.issue.code)
    ) {
      route = 'home';
      result = await attempt(route);
    }
    if (result.data) {
      return {
        ...emptyLink(input),
        ...result.data,
        status: 'fresh',
        route,
        attemptedAt: at,
        updatedAt: new Date().toISOString(),
        attempts,
      };
    }
    return {
      ...emptyLink(input),
      ...previous,
      status:
        result.issue.code === 'home-offline'
          ? 'waiting-home'
          : previous?.nodes?.length
            ? 'cached'
            : 'error',
      attemptedAt: at,
      issue: result.issue,
      attempts,
    };
  }

  function previousLinks(record) {
    const { config, snapshot } = record;
    if (Array.isArray(snapshot?.links))
      return new Map(snapshot.links.map((link) => [link.id, link]));
    const inputs = linkInputs(config);
    if (
      inputs.length !== 1 ||
      !snapshot?.nodes?.length ||
      snapshot.replacementPending ||
      config.pipeline.length ||
      config.legacyPipeline?.length ||
      config.moduleIds?.length
    )
      return new Map();
    const link = {
      ...emptyLink(inputs[0]),
      nodes: snapshot.nodes,
      skipped: snapshot.skipped,
      traffic: snapshot.traffic,
      route: snapshot.route,
      updatedAt: snapshot.updatedAt,
      attemptedAt: snapshot.attemptedAt,
      status: snapshot.error ? 'cached' : 'fresh',
      ...(snapshot.error && { issue: { code: 'legacy', message: snapshot.error } }),
    };
    return new Map([[link.id, link]]);
  }

  async function readLinks(record, at, { mode = 'normal', homeOnline } = {}) {
    const previous = previousLinks(record);
    const inputs = linkInputs(record.config);
    let connection;
    const online = () => homeOnline ?? (connection ??= upstream.homeOnline());
    const attempted = new Set();
    const results = [];
    for (let offset = 0; offset < inputs.length; offset += 3) {
      const batch = inputs.slice(offset, offset + 3);
      results.push(
        ...(await Promise.all(
          batch.map((input) => {
            const prior = previous.get(input.id);
            if (mode === 'resume' && prior?.status !== 'waiting-home')
              return prior ?? emptyLink(input);
            attempted.add(input.id);
            return refreshLink(input, prior, record.config, at, { mode, online });
          }),
        )),
      );
    }
    return { links: results, attempted, oldLinks: previous };
  }

  async function processNodes(nodes, config, trace) {
    if (trace) {
      for (const operation of config.pipeline) {
        const processed = await runPipeline(nodes, [operation]);
        trace.push(traceStep(operation.type, nodes, processed));
        nodes = processed;
      }
    } else {
      nodes = await runPipeline(nodes, config.pipeline);
    }
    for (const moduleId of config.moduleIds ?? []) {
      if (!advanced) throw new AppError('处理模块服务未启用', 503);
      const processed = await advanced.applyModules([moduleId], nodes);
      if (trace) {
        const { config: module } = store.get('module', moduleId);
        trace.push({ ...traceStep('module', nodes, processed), name: module.name });
      }
      nodes = processed;
    }
    if (config.legacyPipeline?.length) {
      const compatible = await compatibility.process(
        yamlText({ proxies: nodes }),
        config.legacyPipeline,
      );
      const processed = compatible.map(({ _subName, _subDisplayName, id, ...node }) => node);
      trace?.push(traceStep('legacy', nodes, processed));
      nodes = processed;
    }
    return nodes;
  }

  async function prepare(record, at, options) {
    const { config, snapshot: previous } = record;
    const { links, attempted, oldLinks } = await readLinks(record, at, options);
    const healthy = links.some(({ status, id }) => attempted.has(id) && status === 'fresh');
    const unavailable = links.filter(({ status }) =>
      ['waiting-home', 'error', 'cached'].includes(status),
    );
    const waitingForHome = links.some(({ status }) => status === 'waiting-home');
    const error =
      unavailable.length === 1
        ? (unavailable[0].issue?.message ?? '订阅链接未完成刷新')
        : unavailable.length
          ? `${unavailable.length} 条订阅链接未完成刷新`
          : null;
    const usable = links.filter(({ nodes }) => nodes?.length);
    const rawCount = usable.reduce((sum, { nodes }) => sum + nodes.length, 0);
    // Existing installations only stored a combined cache. Keep it until every current input has a snapshot.
    const legacyCache = Boolean(
      previous?.legacyCache ||
      (previous?.nodes?.length &&
        !Array.isArray(previous.links) &&
        oldLinks.size === 0 &&
        !previous.replacementPending),
    );
    const preserveLegacy = legacyCache && usable.length !== links.length;
    const preserveReplacement =
      previous?.replacementPending && previous.nodes?.length && usable.length !== links.length;
    const snapshot = {
      ...previous,
      links,
      attemptedAt: at,
      waitingForHome,
      error,
      status: aggregateStatus(unavailable, healthy, waitingForHome, previous),
      legacyCache: preserveLegacy,
    };

    if (!healthy || preserveLegacy || preserveReplacement) return { snapshot, changed: false };
    try {
      if (rawCount > MAX_NODES) throw new AppError('订阅节点超过 8000 个');
      const nodes = await processNodes(
        usable.flatMap((link) => link.nodes),
        config,
        options?.trace,
      );
      if (!nodes.length) throw new AppError('处理步骤过滤掉了所有节点', 422);
      if (nodes.length > MAX_NODES) throw new AppError('订阅节点超过 8000 个');
      const routes = [...new Set(usable.map((link) => link.route).filter(Boolean))];
      const traffic =
        config.urls.length === 1 ? usable.find((link) => link.route !== 'local')?.traffic : null;
      const exportKey = digest([nodes, traffic]);
      const skipped = usable.reduce((sum, link) => sum + (link.skipped ?? 0), 0);
      return {
        snapshot: {
          ...snapshot,
          nodes,
          skipped,
          traffic,
          route: routes.length > 1 ? 'mixed' : routes[0],
          updatedAt: new Date().toISOString(),
          replacementPending: false,
          exportKey,
        },
        changed: previous?.exportKey !== exportKey || previous?.replacementPending === true,
        refreshed: true,
      };
    } catch (error) {
      return {
        snapshot: {
          ...snapshot,
          status: 'processing',
          error: linkIssue(error, 'processing', '节点处理步骤执行失败').message,
        },
        changed: false,
      };
    }
  }

  async function perform(record, options) {
    let { snapshot, changed, refreshed } = await prepare(record, new Date().toISOString(), options);
    const detect = refreshed && record.config.hideFailedNodes && record.config.enabled;
    if (detect) snapshot = { ...snapshot, connectivityPending: true };
    if (store.saveSnapshot('source', record, snapshot)) {
      if (detect) {
        try {
          const connectivity = await checkNodes(record.id);
          snapshot = { ...snapshot, connectivity, connectivityPending: false };
          changed = true;
        } catch (error) {
          snapshot = {
            ...snapshot,
            error: linkIssue(error, 'connect', '本轮连通检测未完成').message,
            status: 'connectivity-error',
          };
          changed = false;
        }
        if (!store.saveSnapshot('source', record, snapshot)) return { id: record.id, stale: true };
      }
      store.record({
        kind: 'source',
        ref: record.id,
        name: record.config.name,
        ok: !snapshot.error,
        status: snapshot.status,
        message: snapshot.error || `已更新 ${snapshot.nodes?.length ?? 0} 个节点`,
        links: snapshot.links.map((link) => ({
          host: link.host,
          status: link.status,
          attempts: link.attempts,
        })),
      });
      if (!snapshot.connectivityPending && (changed || snapshot.publicationPending)) {
        try {
          await onChanged(record.id);
          if (snapshot.publicationPending)
            store.saveSnapshot('source', record, {
              ...snapshot,
              publicationPending: false,
            });
        } catch {
          store.saveSnapshot('source', record, { ...snapshot, publicationPending: true });
          store.record({
            kind: 'publication',
            ref: record.id,
            name: record.config.name,
            ok: false,
            message: '订阅已刷新，生成发布版本失败',
          });
        }
      }
    }
    return { id: record.id, ok: !snapshot.error, error: snapshot.error, status: snapshot.status };
  }

  function refresh(id, options) {
    const record = store.get('source', id);
    const active = running.get(id);
    if (active?.revision === record.revision) return active.promise;
    const task = { revision: record.revision };
    task.promise = perform(record, options).finally(() => {
      if (running.get(id) === task) running.delete(id);
    });
    running.set(id, task);
    return task.promise;
  }

  function summary({ id, config, snapshot }) {
    const links = previousLinks({ config, snapshot });
    return {
      id,
      name: config.name,
      route: config.urls.length ? config.route : 'local',
      probeRoute: config.probeRoute ?? 'cloud',
      enabled: config.enabled,
      hideFailedNodes: config.hideFailedNodes === true,
      exportCount: exportSourceNodes({ config, snapshot }).length,
      connectivity: snapshot?.connectivity && {
        checkedAt: snapshot.connectivity.checkedAt,
        total: snapshot.connectivity.total,
        failed: snapshot.connectivity.failed,
      },
      connectivityPending: Boolean(snapshot?.connectivityPending),
      tags: config.tags,
      hosts: config.urls.map((url) => new URL(url).hostname),
      interval: config.interval,
      count: snapshot?.nodes?.length ?? 0,
      protocols: protocolCounts(snapshot?.nodes ?? []),
      lastUpdated: snapshot?.updatedAt,
      lastAttempt: snapshot?.attemptedAt,
      lastRoute: snapshot?.route,
      status: !config.enabled
        ? 'disabled'
        : (snapshot?.status ??
          (snapshot?.error
            ? snapshot?.nodes?.length
              ? 'cached'
              : 'error'
            : snapshot?.updatedAt
              ? 'fresh'
              : 'pending')),
      error: snapshot?.error,
      skipped: snapshot?.skipped ?? 0,
      traffic: snapshot?.traffic,
      busy: running.has(id),
      waitingForHome: Boolean(snapshot?.waitingForHome),
      replacementPending: Boolean(snapshot?.replacementPending),
      links: linkInputs(config).map((input) => publicLink(links.get(input.id) ?? emptyLink(input))),
    };
  }

  function list() {
    return store.list('source').map(summary);
  }

  function create(body) {
    const config = validateSource(body, store);
    if (config.hideFailedNodes && !checkNodes)
      throw new AppError('屏蔽失效节点需要配置 Mihomo 连通检测', 503);
    return store.create('source', config);
  }

  function edit(id, body) {
    const previous = store.get('source', id);
    const config = validateSource(body, store, previous.config);
    if (config.hideFailedNodes && !checkNodes)
      throw new AppError('屏蔽失效节点需要配置 Mihomo 连通检测', 503);
    if (
      Boolean(previous.config.hideFailedNodes) !== config.hideFailedNodes ||
      (previous.config.probeRoute ?? 'cloud') !== config.probeRoute
    ) {
      previous.snapshot = {
        ...previous.snapshot,
        connectivityPending: config.hideFailedNodes,
        publicationPending: true,
      };
    }
    if (
      configKey(previous.config) !== configKey(config) ||
      previous.config.route !== config.route
    ) {
      previous.snapshot = {
        ...previous.snapshot,
        links: Array.from(previousLinks(previous).values()),
        replacementPending: true,
        waitingForHome: false,
        status: 'pending',
        error: null,
      };
    }
    return store.edit('source', previous, config);
  }

  async function preview(body) {
    const config = validateSource(body, store);
    const trace = [];
    const { snapshot } = await prepare({ config }, new Date().toISOString(), { trace });
    return { ...summary({ config, snapshot }), trace };
  }

  async function refreshMany(ids, options) {
    const selected = [...new Set(ids)];
    const results = [];
    for (let offset = 0; offset < selected.length; offset += 3) {
      const batch = selected.slice(offset, offset + 3);
      results.push(
        ...(await Promise.all(
          batch.map(async (id) => {
            try {
              return await refresh(id, options);
            } catch (error) {
              if (error instanceof AppError && error.status === 404)
                return { id, ok: false, error: error.message };
              throw error;
            }
          }),
        )),
      );
    }
    return results;
  }

  return {
    create,
    edit,
    list,
    preview,
    refresh,
    refreshMany,
    get: (id) => store.get('source', id),
    running,
  };
}
