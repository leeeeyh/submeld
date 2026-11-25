import { createHash, randomUUID } from 'node:crypto';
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
import { nodeConnectionKey } from '../domain/node-identity.mjs';
import { regionOf } from '../domain/regions.mjs';
import { parseSubscription } from '../domain/parse-nodes.mjs';
import { runPipeline } from '../domain/processors.mjs';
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
  validateClash = createProfileValidator(),
}) {
  const queue = new Map();
  const targets = [
    ['mihomo', 'Clash / Mihomo 完整配置'],
    ['yaml', 'Clash 节点 YAML'],
    ['json', '节点 JSON'],
    ...EXTRA_TARGETS.map(([key, label]) => [key, label, true]),
  ];

  function validate(body, previous) {
    const target = choice(
      body.target ?? 'mihomo',
      targets.map(([key]) => key),
      '导出格式',
    );
    if (previous?.id === 'default' && target !== 'mihomo')
      throw new AppError('默认配置使用完整的 Clash 格式');
    if (body.sources !== null && !Array.isArray(body.sources)) throw new AppError('请选择订阅来源');
    const selected = body.sources?.map((id) => store.get('source', id).id) ?? null;
    const moduleIds = body.moduleIds ?? [];
    if (!Array.isArray(moduleIds) || moduleIds.length > 20)
      throw new AppError('最多选择 20 个处理模块');
    for (const id of moduleIds) store.get('module', id);
    const preset = choice(
      body.preset ?? 'smart',
      PRESETS.map(({ id }) => id),
      '分流策略',
    );
    const routing = validateRouting(body.routing, preset);
    if (routing.tagGroup && target !== 'mihomo') {
      throw new AppError('标签策略组适用于 Clash / Mihomo 完整配置');
    }
    return {
      name: requiredText(body.name, '配置名称', 100),
      target,
      preset,
      sources: selected && [...new Set(selected)],
      regions: body.regions !== false,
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
    const batches = usable.map(({ id, config: source, snapshot }) => ({
      name: source.name,
      nodes: group
        ? snapshot.nodes.map((original) => ({
            ...original,
            [ORIGIN]: { id, original, key: nodeConnectionKey(original) },
          }))
        : snapshot.nodes,
    }));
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
    const taggedNodes = group ? matchTaggedNodes(group, merged, nodes) : [];
    if (group) nodes = nodes.map(({ [ORIGIN]: origin, ...node }) => node);
    const clash =
      nodes.length && config.target === 'mihomo'
        ? buildClash(nodes, config.preset, { ...config, taggedNodes })
        : null;
    return {
      selected,
      usable,
      nodes,
      clash,
      trace,
      tagGroup: group ? { name: group.name, matches: taggedNodes.length } : undefined,
      traffic: selected.length === 1 ? usable[0]?.snapshot.traffic : null,
    };
  }

  function matchTaggedNodes(group, merged, nodes) {
    if (typeof nodeAttributes?.describe !== 'function')
      throw new AppError('节点标签服务未启用', 503);

    // Native processors retain provenance. For compatibility processors that
    // round-trip via YAML, only restore uniquely identifiable connection data.
    const origins = new Map();
    for (const node of merged) {
      if (node['dialer-proxy']) continue;
      const origin = node[ORIGIN];
      if (!origin) continue;
      origins.set(origin.key, origins.has(origin.key) ? null : origin);
    }
    return nodes.flatMap((node) => {
      const key = nodeConnectionKey(node);
      const origin = node[ORIGIN] ?? (node['dialer-proxy'] ? undefined : origins.get(key));
      if (
        origin &&
        origin.key === key &&
        matchesTagGroup(group, nodeAttributes.describe(origin.id, origin.original))
      )
        return [node.name];
      return [];
    });
  }

  function summarize({ selected, usable, nodes, clash, trace, tagGroup }) {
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
      groups:
        clash?.['proxy-groups'].map(({ name, type, proxies }) => ({
          name,
          type,
          choices: proxies.length,
          default: proxies[0],
        })) ?? [],
      regions: Array.from(regions, ([name, count]) => ({ name, count })),
      nodes: nodes.slice(0, 100).map(({ name, type }) => ({ name, type })),
      trace,
      ...(tagGroup && { tagGroup }),
    };
  }

  async function buildArtifact(result, target) {
    const { nodes, clash, traffic } = result;
    if (!nodes.length) throw new AppError('此配置没有可用节点，请先刷新订阅', 409);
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
    if (active && selected.some(({ snapshot: source }) => source?.replacementPending)) {
      const message = '新订阅地址尚未刷新成功，当前链接继续使用上次发布的配置';
      if (!auto) throw new AppError(message, 409);
      return metadata(active);
    }

    try {
      const result = await materialize(config);
      if (auto && !active && !result.nodes.length) return null;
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
    const version = activeVersion(store.get('profile', profile.id).snapshot);
    if (version) return version;
    throw new AppError('此配置暂未发布，请先刷新订阅或在导出页发布', 409);
  }

  async function preview(id) {
    const profile = store.get('profile', id);
    const active = activeVersion(profile.snapshot);
    if (!active)
      return {
        total: 0,
        availableSources: 0,
        selectedSources: sourceRecords(profile.config).length,
        staleSources: 0,
        ruleCount: 0,
        groups: [],
        nodes: [],
        trace: [],
      };
    const selected = sourceRecords(active.config);
    const staleSources = selected.filter(
      ({ snapshot }) =>
        snapshot?.nodes?.length &&
        (snapshot.error || snapshot.waitingForHome || snapshot.replacementPending),
    ).length;
    return { ...active.preview, staleSources, active: metadata(active) };
  }

  return {
    targets,
    presets: PRESETS,
    list,
    preview,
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
        ...summarize(result),
        ...(body.domain && { match: explainDomain(result.clash?.rules ?? [], body.domain) }),
      };
    },
    async match(id, domain) {
      const version = await released(store.get('profile', id));
      if (!version.rules?.length) throw new AppError('此配置没有可检查的 Mihomo 分流规则');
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
      const plaintext = await buildArtifact({ nodes, clash, traffic: dataset.traffic }, target);
      return encryptArtifact(plaintext, version.config.ageRecipients);
    },
    create: (body) => store.create('profile', validate(body)),
    edit(id, body) {
      const previous = store.get('profile', id);
      return store.edit('profile', previous, validate(body, previous));
    },
    rotate(id) {
      const profile = store.get('profile', id);
      return store.edit('profile', profile, { ...profile.config, token: newToken() });
    },
    byToken: (token) => store.list('profile').find(({ config }) => config.token === token),
    get: (id) => store.get('profile', id),
    validate,
  };
}
