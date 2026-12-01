import { createHash, randomUUID } from 'node:crypto';
import { parse as parseYaml } from 'yaml';
import { CITY_SERVICE_GROUPS } from '../domain/city-routing.mjs';
import {
  buildClash,
  explainDomain,
  matchesTagGroup,
  mergeNodes,
  PRESETS,
  validateRouting,
  yamlText,
} from '../domain/clash-profile.mjs';
import { AppError } from '../domain/errors.mjs';
import { encryptArtifact, recipientsFrom } from '../domain/encryption.mjs';
import { nameExitNodes } from '../domain/exit-node-names.mjs';
import {
  filterProxyGroups,
  summarizeGroupMembers,
  validateGroupFilters,
} from '../domain/group-filters.mjs';
import { nodeConnectionKey } from '../domain/node-identity.mjs';
import { regionOf } from '../domain/regions.mjs';
import { parseSubscription } from '../domain/parse-nodes.mjs';
import { runPipeline } from '../domain/processors.mjs';
import { fromClashRules } from '../domain/routing-rules.mjs';
import { exportSourceNodes } from '../domain/source-export.mjs';
import { choice, pipelineFields, requiredText } from '../domain/validation.mjs';
import { newToken } from '../storage/store.mjs';
import { EXTRA_TARGETS } from './compatibility.mjs';
import { createProfileValidator } from './profile-validation.mjs';

const VERSION_LIMIT = 5;
const ORIGIN = Symbol('node origin');

function settings(config) {
  const { token, name, ...options } = config;
  return options;
}

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function activeVersion(snapshot) {
  return snapshot?.versions?.find(({ id }) => id === snapshot.active);
}

function metadata({ id, createdAt, check, preview }) {
  return { id, createdAt, check, total: preview.total };
}

export function profileService({
  store,
  compatibility,
  advanced,
  nodeAttributes,
  nodeQualities,
  validateClash = createProfileValidator(),
}) {
  const queue = new Map();
  const targets = [
    ['mihomo', 'Clash / Mihomo 完整配置'],
    ['yaml', 'Clash 节点 YAML'],
    ['json', '节点 JSON'],
    ...EXTRA_TARGETS.map(([key, label]) => [key, label, true]),
  ];

  function validateSources(value) {
    if (value === null) return null;
    if (!Array.isArray(value) || value.some((id) => typeof id !== 'string'))
      throw new AppError('请选择订阅来源');
    const ids = [...new Set(value)];
    if (ids.some((id) => !store.exists('source', id)))
      throw new AppError('订阅来源已移除，请重新选择', 404);
    return ids;
  }

  function validate(body, previous) {
    const target = choice(
      body.target ?? 'mihomo',
      targets.map(([key]) => key),
      '导出格式',
    );
    if (previous?.id === 'default' && target !== 'mihomo')
      throw new AppError('默认配置使用完整的 Clash 格式');
    const sources = validateSources(body.sources);
    const moduleIds = body.moduleIds ?? [];
    if (!Array.isArray(moduleIds) || moduleIds.length > 20)
      throw new AppError('最多选择 20 个处理模块');
    for (const id of moduleIds) store.get('module', id);
    const preset = choice(
      body.preset ?? 'smart',
      PRESETS.map(({ id }) => id),
      '分流策略',
    );
    const routing = validateRouting(
      {
        groupFilters: previous?.config.routing?.groupFilters,
        ...body.routing,
      },
      preset,
    );
    if (routing.tagGroup && target !== 'mihomo') {
      throw new AppError('标签策略组适用于 Clash / Mihomo 完整配置');
    }
    return {
      name: requiredText(body.name, '配置名称', 100),
      target,
      preset,
      sources,
      regions: preset === 'qx-regions' || body.regions !== false,
      routing,
      ageRecipients: previous?.id === 'default' ? '' : recipientsFrom(body.ageRecipients),
      moduleIds: [...new Set(moduleIds)],
      ...pipelineFields(body),
      token: previous?.config.token ?? newToken(),
    };
  }

  function publication({ config, snapshot, id }) {
    const active = activeVersion(snapshot);
    const publicConfig = active?.config ?? config;
    return {
      active: active ? metadata(active) : null,
      versions: snapshot?.versions?.map(metadata) ?? [],
      draft: Boolean(active && digest(settings(config)) !== digest(settings(publicConfig))),
      paused: Boolean(snapshot?.paused),
      error: snapshot?.error || '',
      busy: queue.has(id),
      path: `/sub/${config.token}/${publicConfig.target === 'mihomo' ? 'clash.yaml' : 'subscription'}${publicConfig.ageRecipients ? '.age' : ''}`,
    };
  }

  function list() {
    return store
      .list('profile')
      .map((profile) => ({ id: profile.id, ...profile.config, ...publication(profile) }));
  }

  function sourceRecords(config) {
    const required = new Set(config.sources);
    return store
      .list('source')
      .filter(
        ({ id, config: source }) => source.enabled && (config.sources === null || required.has(id)),
      );
  }

  async function materialize(config) {
    const selected = sourceRecords(config);
    const usable = selected.filter(({ snapshot }) => snapshot?.nodes?.length);
    const preset = config.target === 'mihomo' ? config.preset : undefined;
    const group = config.target === 'mihomo' ? config.routing?.tagGroup : undefined;
    const rename = preset === 'qx-regions';
    const batches = usable.map((record) => {
      const { id, config: source } = record;
      const exported = exportSourceNodes(record);
      return {
        name: source.name,
        nodes: exported.map((original) => ({
          ...original,
          [ORIGIN]: { id, sourceName: source.name, original, key: nodeConnectionKey(original) },
        })),
      };
    });
    const emptyAfterConnectivity = usable.length > 0 && batches.every(({ nodes }) => !nodes.length);
    const trace = [];
    const merged = mergeNodes(batches, preset);
    let nodes = await runPipeline(merged, config.pipeline ?? [], (step) => trace.push(step));
    if (config.moduleIds?.length && nodes.length) {
      if (!advanced) throw new AppError('处理模块服务不可用', 503);
      nodes = await advanced.applyModules(config.moduleIds, nodes);
    }
    if (config.legacyPipeline?.length && nodes.length) {
      nodes = await compatibility.process(yamlText({ proxies: nodes }), config.legacyPipeline);
      nodes = nodes.map(({ _subName, _subDisplayName, id, ...node }) => node);
    }
    nodes = mergeNodes([{ name: config.name, nodes }], preset);
    const origins = originsByConnection(merged);
    const qualities = nodeQualities?.();
    const entries = origins
      ? nodes.map(({ [ORIGIN]: retained, ...node }) => {
          const key = nodeConnectionKey(node);
          const origin = retained ?? (node['dialer-proxy'] ? undefined : origins.get(key));
          const attributes =
            origin?.key === key ? nodeAttributes?.describe(origin.id, origin.original) : null;
          const sourceName = origin?.sourceName;
          return {
            node,
            nodeName: origin?.original.name ?? node.name,
            sourceName,
            exitLocation: attributes?.exitLocation ?? null,
            detail: {
              ...nodeDetails(node, sourceName, attributes),
              quality: attributes ? qualities?.get(origin.id)?.get(key) : undefined,
            },
          };
        })
      : [];
    if (group && typeof nodeAttributes?.describe !== 'function')
      throw new AppError('节点标签服务未启用', 503);
    const renamed = rename ? nameExitNodes(entries) : null;
    if (origins) nodes = renamed?.nodes ?? entries.map(({ node }) => node);
    const details = new Map();
    for (const [index, { detail }] of entries.entries()) {
      const name = nodes[index].name;
      details.set(name, { ...detail, name });
    }
    const taggedNodes = group
      ? [...details.values()].filter((node) => matchesTagGroup(group, node)).map(({ name }) => name)
      : [];
    const clash =
      (nodes.length || emptyAfterConnectivity) && config.target === 'mihomo'
        ? buildClash(nodes, preset, {
            ...config,
            taggedNodes,
            details,
            locations: renamed?.locations,
          })
        : null;
    const filters = config.routing?.groupFilters;
    const groupSelection = preset === 'qx-regions' ? CITY_SERVICE_GROUPS : undefined;
    if (clash && filters) {
      clash['proxy-groups'] = filterProxyGroups(
        clash['proxy-groups'],
        filters,
        details,
        groupSelection,
      );
    }
    return {
      selected,
      usable,
      nodes,
      emptyAfterConnectivity,
      clash,
      details,
      filters,
      groupSelection,
      trace,
      tagGroup: group ? { name: group.name, matches: taggedNodes.length } : undefined,
      traffic: selected.length === 1 ? usable[0]?.snapshot.traffic : null,
    };
  }

  function originsByConnection(merged) {
    // Native processors retain provenance. For compatibility processors that
    // round-trip via YAML, only restore uniquely identifiable connection data.
    const origins = new Map();
    for (const node of merged) {
      if (node['dialer-proxy']) continue;
      const origin = node[ORIGIN];
      if (!origin) continue;
      origins.set(origin.key, origins.has(origin.key) ? null : origin);
    }
    return origins;
  }

  function nodeDetails(node, source, attributes) {
    const { exitLocation, multiplier, tags, stability, status, media } = attributes ?? {};
    return {
      name: node.name,
      protocol: node.type,
      sourceName: source ?? null,
      country: exitLocation?.country ?? null,
      countryCode: exitLocation?.countryCode ?? attributes?.countryCode ?? null,
      city: exitLocation?.city ?? null,
      tags: tags ?? [],
      multiplier: multiplier ?? null,
      stability: stability ?? null,
      status: status ?? null,
      media: media ?? null,
    };
  }

  function summarizeRouting(clash, details, filters, groupSelection, includeQuality) {
    const groups = clash?.['proxy-groups'] ?? [];
    const members = summarizeGroupMembers(groups, details);
    return {
      rules: fromClashRules(clash?.rules ?? []),
      groups: groups.map(({ name, type, proxies }) => ({
        name,
        type,
        choices: proxies.length,
        default: proxies[0],
        proxies,
        members: members.get(name) ?? [],
        filter: Object.hasOwn(filters ?? {}, name) ? filters[name] : null,
        ...(groupSelection?.has(name) && { groupSelection: true }),
      })),
      nodeDetails: Array.from(details.values(), ({ quality, ...detail }) =>
        includeQuality && quality ? { ...detail, quality } : detail,
      ),
    };
  }

  function summarize(
    { selected, usable, nodes, clash, details, filters, groupSelection, trace, tagGroup },
    { includeQuality = false } = {},
  ) {
    const regions = new Map();
    for (const node of nodes) {
      const region = regionOf(node.name);
      if (region) regions.set(region.name, (regions.get(region.name) ?? 0) + 1);
    }
    return {
      total: nodes.length,
      availableSources: usable.length,
      selectedSources: selected.length,
      staleSources: usable.filter(({ snapshot }) => snapshot.error || snapshot.waitingForHome)
        .length,
      ruleCount: clash?.rules.length ?? 0,
      ...summarizeRouting(clash, details, filters, groupSelection, includeQuality),
      regions: Array.from(regions, ([name, count]) => ({ name, count })),
      nodes: nodes.slice(0, 100).map(({ name, type }) => ({ name, type })),
      trace,
      ...(tagGroup && { tagGroup }),
    };
  }

  async function buildArtifact(result, target) {
    const { nodes, clash, traffic } = result;
    if (!nodes.length && !result.emptyAfterConnectivity)
      throw new AppError('此配置没有可用节点，请先刷新订阅', 409);
    if (target === 'mihomo')
      return { text: yamlText(clash), type: 'text/yaml', filename: 'clash.yaml', traffic };
    if (target === 'yaml')
      return {
        text: yamlText({ proxies: nodes }),
        type: 'text/yaml',
        filename: 'nodes.yaml',
        traffic,
      };
    if (target === 'json')
      return {
        text: JSON.stringify(nodes, null, 2),
        type: 'application/json',
        filename: 'nodes.json',
        traffic,
      };
    if (!nodes.length)
      return { text: '', type: 'text/plain', filename: 'subscription.txt', traffic };
    return {
      text: await compatibility.convert(yamlText({ proxies: nodes }), target),
      type: 'text/plain',
      filename: 'subscription.txt',
      traffic,
    };
  }

  async function publishCandidate(id, auto) {
    const profile = store.get('profile', id);
    const snapshot = profile.snapshot ?? {};
    const active = activeVersion(snapshot);
    if (auto && snapshot.paused) return active && metadata(active);
    const config = auto && active ? active.config : profile.config;
    const selected = sourceRecords(config);
    if (
      selected.some(
        ({ config, snapshot }) => config.hideFailedNodes && snapshot?.connectivityPending,
      )
    ) {
      if (auto && active) return metadata(active);
      throw new AppError('订阅的连通检测尚未完成，请稍后发布', 409);
    }
    if (active && selected.some(({ snapshot: source }) => source?.replacementPending)) {
      const message = '新订阅地址尚未刷新成功，当前链接继续使用上次发布的配置';
      if (!auto) throw new AppError(message, 409);
      return metadata(active);
    }

    try {
      const result = await materialize(config);
      if (auto && !active && !result.nodes.length && !result.emptyAfterConnectivity) return null;
      if (result.tagGroup && !result.tagGroup.matches) {
        throw new AppError(
          `标签策略组「${result.tagGroup.name}」没有匹配节点，请调整筛选条件`,
          422,
        );
      }
      const plaintext = await buildArtifact(result, config.target);
      const fingerprint = digest([settings(config), plaintext]);
      if ((auto || !snapshot.paused) && active?.fingerprint === fingerprint) {
        if (snapshot.error) store.saveSnapshot('profile', profile, { ...snapshot, error: null });
        return metadata(active);
      }
      const check = result.clash ? await validateClash(result.clash, plaintext.text) : 'format';
      const { token, ...versionConfig } = config;
      const artifact = await encryptArtifact(plaintext, config.ageRecipients);
      const version = {
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        config: versionConfig,
        check,
        fingerprint,
        artifact,
        dataset: config.ageRecipients ? plaintext : undefined,
        conversionNodes: ['mihomo', 'yaml', 'json'].includes(config.target)
          ? undefined
          : result.nodes,
        preview: summarize(result),
        rules: result.clash?.rules ?? [],
      };
      const versions = [version, ...(snapshot.versions ?? [])].slice(0, VERSION_LIMIT);
      if (
        !store.saveSnapshot('profile', profile, {
          active: version.id,
          versions,
          paused: false,
          error: null,
        })
      ) {
        throw new AppError('配置刚刚被修改，请重新发布', 409);
      }
      store.record({
        kind: 'profile',
        ref: id,
        name: profile.config.name,
        ok: true,
        message: '配置已发布',
      });
      return metadata(version);
    } catch (error) {
      const message = error instanceof AppError ? error.message : '生成配置时发生错误';
      if (store.saveSnapshot('profile', profile, { ...snapshot, error: message })) {
        store.record({ kind: 'profile', ref: id, name: profile.config.name, ok: false, message });
      }
      if (!auto) throw new AppError(message, error.status || 422);
      return null;
    }
  }

  function publish(id, { auto = false } = {}) {
    const before = queue.get(id) ?? Promise.resolve();
    const job = before
      .catch(() => {})
      .then(() => publishCandidate(id, auto))
      .finally(() => {
        if (queue.get(id) === job) queue.delete(id);
      });
    queue.set(id, job);
    return job;
  }

  async function publishForSource(id) {
    const relevant = store.list('profile').filter((profile) => {
      const config = activeVersion(profile.snapshot)?.config ?? profile.config;
      return config.sources == null || config.sources.includes(id);
    });
    await Promise.allSettled(relevant.map((profile) => publish(profile.id, { auto: true })));
  }

  function rollback(id, versionId) {
    if (queue.has(id)) throw new AppError('配置正在发布，请稍后重试', 409);
    const profile = store.get('profile', id);
    const version = profile.snapshot?.versions?.find(({ id }) => id === versionId);
    if (!version) throw new AppError('找不到这个已发布版本', 404);
    store.saveSnapshot('profile', profile, {
      ...profile.snapshot,
      active: versionId,
      paused: true,
      error: null,
    });
    return metadata(version);
  }

  async function released(profile) {
    const pending = queue.get(profile.id);
    const active = activeVersion(profile.snapshot);
    if (active) return active;
    if (pending) await pending.catch(() => {});
    const version = activeVersion(store.profileForDownload(profile.id).snapshot);
    if (version) return version;
    throw new AppError('此配置暂未发布，请先刷新订阅或在导出页发布', 409);
  }

  async function preview(id, { draft = false } = {}) {
    const profile = store.get('profile', id);
    if (draft) return summarize(await materialize(profile.config), { includeQuality: true });
    const active = activeVersion(profile.snapshot);
    if (!active)
      return {
        total: 0,
        availableSources: 0,
        selectedSources: sourceRecords(profile.config).length,
        staleSources: 0,
        ruleCount: 0,
        rules: [],
        groups: [],
        nodes: [],
        nodeDetails: [],
        trace: [],
      };
    const selected = sourceRecords(active.config);
    const staleSources = selected.filter(
      ({ snapshot }) =>
        snapshot?.nodes?.length &&
        (snapshot.error || snapshot.waitingForHome || snapshot.replacementPending),
    ).length;
    let preview = active.preview;
    if (active.config.target === 'mihomo' && !preview.nodeDetails) {
      const clash = parseYaml((active.dataset ?? active.artifact).text);
      const details = new Map(clash.proxies.map((node) => [node.name, nodeDetails(node)]));
      preview = {
        ...preview,
        ...summarizeRouting(clash, details, active.config.routing?.groupFilters),
      };
    }
    // Keep membership from the published artifact, but show current measurements.
    const publishedNodes = active.conversionNodes ??
      parseSubscription((active.dataset ?? active.artifact).text).nodes;
    const origins = new Map();
    for (const source of selected) {
      for (const node of source.snapshot?.nodes ?? []) {
        const key = nodeConnectionKey(node);
        origins.set(key, origins.has(key) ? null : { source, node });
      }
    }
    const qualities = nodeQualities?.();
    const previousDetails = new Map((preview.nodeDetails ?? []).map((node) => [node.name, node]));
    const details = publishedNodes.map((node) => {
      const key = nodeConnectionKey(node);
      const origin = node['dialer-proxy'] ? null : origins.get(key);
      const attributes = origin ? nodeAttributes?.describe(origin.source.id, origin.node) : null;
      return {
        ...(previousDetails.get(node.name) ?? nodeDetails(node)),
        ...(origin ? nodeDetails(node, origin.source.config.name, attributes) : {}),
        quality: origin ? qualities?.get(origin.source.id)?.get(key) : undefined,
      };
    });
    return { ...preview, nodeDetails: details, staleSources, active: metadata(active) };
  }

  async function editGroupFilter(id, { name, filter } = {}) {
    const previous = store.get('profile', id);
    if (previous.config.target !== 'mihomo') throw new AppError('此配置没有可编辑的策略组');
    if (typeof name !== 'string' || !name.trim() || filter === undefined) {
      throw new AppError('请选择策略组和筛选条件');
    }
    const { routing = {} } = previous.config;
    let filters = { ...routing.groupFilters };
    if (filter === null && Object.hasOwn(filters, name)) {
      delete filters[name];
    } else {
      const { clash } = await materialize(previous.config);
      if (!clash?.['proxy-groups'].some((group) => group.name === name)) {
        throw new AppError('找不到该策略组，请重新预览当前配置', 404);
      }
      if (filter === null) return previous;
      filters = { ...filters, ...validateGroupFilters({ [name]: filter }) };
    }
    const { groupFilters, ...nextRouting } = routing;
    if (Object.keys(filters).length) nextRouting.groupFilters = validateGroupFilters(filters);
    const config = { ...previous.config, routing: nextRouting };
    if (!Object.keys(nextRouting).length) delete config.routing;
    return store.edit('profile', previous, config);
  }

  return {
    targets,
    presets: PRESETS,
    list,
    preview,
    editGroupFilter,
    publish,
    publishForSource,
    rollback,
    bootstrap: () =>
      Promise.allSettled(
        store
          .list('profile')
          .filter(({ snapshot }) => !activeVersion(snapshot))
          .map(({ id }) => publish(id, { auto: true })),
      ),
    async diagnose(body, id) {
      const previous = id ? store.get('profile', id) : undefined;
      const result = await materialize(validate(body, previous));
      return {
        ...summarize(result, { includeQuality: true }),
        ...(body.domain && { match: explainDomain(result.clash?.rules ?? [], body.domain) }),
      };
    },
    async match(id, domain) {
      let version = await released(store.get('profile', id));
      if (!Object.hasOwn(version, 'rules'))
        version = activeVersion(store.get('profile', id).snapshot);
      if (!version?.rules?.length) throw new AppError('此配置没有可检查的 Mihomo 分流规则');
      return explainDomain(version.rules, domain);
    },
    async renderPlaintext(profile) {
      const version = await released(profile);
      return version.dataset ?? version.artifact;
    },
    async render(profile) {
      return (await released(profile)).artifact;
    },
    async renderTarget(profile, target) {
      const version = await released(profile);
      if (target === version.config.target) return version.artifact;
      const dataset = version.dataset ?? version.artifact;
      let nodes = version.conversionNodes ?? parseSubscription(dataset.text).nodes;
      if (target === 'mihomo' && version.config.preset === 'qx') {
        nodes = mergeNodes([{ name: version.config.name, nodes }], 'qx');
      }
      const clash =
        target === 'mihomo' ? buildClash(nodes, version.config.preset, version.config) : null;
      const plaintext = await buildArtifact(
        {
          nodes,
          clash,
          traffic: dataset.traffic,
          emptyAfterConnectivity: version.preview.total === 0,
        },
        target,
      );
      return encryptArtifact(plaintext, version.config.ageRecipients);
    },
    create: (body) => store.create('profile', validate(body)),
    copy(id, { name } = {}) {
      const { config } = store.get('profile', id);
      const names = new Set(store.list('profile').map(({ config }) => config.name));
      const base = `${config.name.slice(0, 88)} 副本`;
      let proposed = base;
      for (let suffix = 2; names.has(proposed); suffix += 1) proposed = `${base} ${suffix}`;
      return store.create('profile', validate({ ...config, name: name ?? proposed }));
    },
    edit(id, body) {
      const previous = store.get('profile', id);
      return store.edit('profile', previous, validate(body, previous));
    },
    editSources(id, value) {
      const previous = store.get('profile', id);
      return store.edit('profile', previous, {
        ...previous.config,
        sources: validateSources(value),
      });
    },
    rotate(id) {
      const profile = store.get('profile', id);
      return store.edit('profile', profile, { ...profile.config, token: newToken() });
    },
    forDownload: (id) => store.profileForDownload(id),
    byToken: (token) => store.profileByToken(token),
    get: (id) => store.get('profile', id),
    validate,
  };
}
