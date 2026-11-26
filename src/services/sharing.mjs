import { AppError } from '../domain/errors.mjs';
import { encryptArtifact, recipientsFrom } from '../domain/encryption.mjs';
import { choice, optionalText, requiredText } from '../domain/validation.mjs';
import { newToken } from '../storage/store.mjs';

const SHARE_KINDS = ['profile', 'file'];
const SHARE_PLATFORMS = ['clash', 'qx'];
const LEGACY_TYPES = new Set(['sub', 'col', 'file']);
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function readLimit(value) {
  if (value == null || value === '') return 0;
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > 1_000_000) {
    throw new AppError('使用次数填写 0（不限）或不超过 100 万的正整数');
  }
  return limit;
}

function readExpiration(value) {
  if (value == null || value === '') return '';
  const time = typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(time)) throw new AppError('到期时间无效');
  const date = new Date(time);
  if (!Number.isFinite(date.valueOf())) throw new AppError('到期时间无效');
  return date.toISOString();
}

function isAvailable(share, now) {
  const { config, snapshot } = share;
  return (
    config.enabled &&
    (!config.expiresAt || Date.parse(config.expiresAt) > now) &&
    (!config.maxUses || (snapshot?.usedCount ?? 0) < config.maxUses)
  );
}

function legacyPath(legacy) {
  const target = legacy.target ? `/${encodeURIComponent(legacy.target)}` : '';
  return `/share/${legacy.type}/${encodeURIComponent(legacy.name)}${target}?token=${encodeURIComponent(legacy.token)}`;
}

function defaultTarget(userAgent = '') {
  const ua = userAgent.toLowerCase();
  if (ua.includes('surge')) return 'Surge';
  if (ua.includes('shadowrocket')) return 'Shadowrocket';
  if (ua.includes('quantumult')) return 'QX';
  if (ua.includes('loon')) return 'Loon';
  if (ua.includes('stash')) return 'Stash';
  if (ua.includes('egern')) return 'Egern';
  if (ua.includes('sing-box')) return 'sing-box';
  if (ua.includes('v2ray')) return 'V2Ray';
  return 'ClashMeta';
}

export function legacyProfileTarget(input, targets = []) {
  const value = typeof input === 'string' ? input.toLowerCase() : '';
  const aliases = { meta: 'yaml', mihomo: 'yaml', 'clash.meta': 'yaml', clashmeta: 'yaml' };
  const wanted = Object.hasOwn(aliases, value) ? aliases[value] : value;
  return targets.find(([id]) => id.toLowerCase() === wanted)?.[0];
}

export function sharingService({ store, profiles, files, now = Date.now }) {
  const services = { profile: profiles, file: files };

  function get(id) {
    return store.get('share', id);
  }

  function describe(share) {
    const { id, config, snapshot } = share;
    const { token, legacy, ...summary } = config;
    const usedCount = snapshot?.usedCount ?? 0;
    return {
      id,
      ...summary,
      path: `/share/${token}/config`,
      ...(legacy && { legacyPath: legacyPath(legacy) }),
      usedCount,
      remaining: config.maxUses ? Math.max(0, config.maxUses - usedCount) : null,
      lastUsedAt: snapshot?.lastUsedAt ?? null,
      available: isAvailable(share, now()) && hasResource(config),
    };
  }

  function hasResource({ kind, resource }) {
    try {
      return store.exists(kind, resource);
    } catch (error) {
      if (error instanceof AppError && error.status === 404) return false;
      throw error;
    }
  }

  function validate(body, current, { legacy = false } = {}) {
    const fields = { ...current?.config, ...body };
    const kind = choice(fields.kind ?? (legacy ? null : 'profile'), SHARE_KINDS, '分享对象');
    const subscription =
      kind === 'profile' &&
      !legacy &&
      (!current || current.config.platform || Object.hasOwn(body, 'platform'));
    const resource = requiredText(
      fields.resource ?? (subscription ? 'default' : undefined),
      '分享对象',
      64,
    );
    let format;
    if (subscription) {
      const platform = choice(fields.platform ?? 'clash', SHARE_PLATFORMS, '订阅平台');
      const previous = current?.config.platform === platform ? current.config.includeConfig : null;
      const includeConfig = body.includeConfig ?? previous ?? platform === 'clash';
      if (typeof includeConfig !== 'boolean') throw new AppError('请选择是否包含完整配置');
      if (platform === 'qx' && includeConfig) throw new AppError('Quantumult X 分享仅支持节点订阅');
      format = { platform, includeConfig };
    }
    if (!current || kind !== current.config.kind || resource !== current.config.resource) {
      store.get(kind, resource);
    }
    return {
      kind,
      resource,
      ...format,
      name: requiredText(fields.name, '分享名称', 100),
      notes: optionalText(fields.notes, '备注', 1000),
      enabled: fields.enabled !== false,
      maxUses: readLimit(fields.maxUses),
      expiresAt: readExpiration(fields.expiresAt),
      ageRecipients: recipientsFrom(fields.ageRecipients),
      token: current?.config.token ?? newToken(),
      ...(current?.config.legacy && { legacy: current.config.legacy }),
    };
  }

  function create(body) {
    return store.create('share', validate(body));
  }

  function edit(id, body) {
    const current = get(id);
    return store.edit('share', current, validate(body, current));
  }

  function rotate(id) {
    const current = get(id);
    const { legacy, ...config } = current.config;
    return store.edit('share', current, { ...config, token: newToken() }, { reset: true });
  }

  function importLegacy(body, legacy, usedCount = 0) {
    if (
      !LEGACY_TYPES.has(legacy.type) ||
      typeof legacy.name !== 'string' ||
      !legacy.name.length ||
      typeof legacy.token !== 'string' ||
      legacy.token.length < 1 ||
      legacy.token.length > 512 ||
      /[\u0000-\u0020]/u.test(legacy.token)
    ) {
      throw new AppError('旧分享令牌格式无效');
    }
    const alreadyImported = store.list('share').find(({ config }) => {
      const previous = config.legacy;
      return (
        previous?.type === legacy.type &&
        previous.name === legacy.name &&
        previous.token === legacy.token
      );
    });
    if (alreadyImported) throw new AppError('已存在相同的旧分享链接');
    const priorDownloads = readLimit(usedCount);
    const row = store.create('share', { ...validate(body, undefined, { legacy: true }), legacy });
    if (priorDownloads) store.saveSnapshot('share', row, { usedCount: priorDownloads });
    return get(row.id);
  }

  function usable(share) {
    if (!share || !isAvailable(share, now()) || !hasResource(share.config)) {
      throw new AppError('分享链接已停用、过期或不可用', 404);
    }
    return share;
  }

  async function deliver(share, { method = 'GET', legacyTarget } = {}) {
    usable(share);
    const { config } = share;
    const service = services[config.kind];
    const row = service.forDownload
      ? service.forDownload(config.resource)
      : service.get(config.resource);
    let output;
    const shareTarget =
      config.platform === 'qx'
        ? 'QX'
        : config.platform === 'clash'
          ? config.includeConfig === false
            ? 'yaml'
            : 'mihomo'
          : null;
    const target = legacyTarget || shareTarget;
    const published = row.snapshot?.versions?.find(({ id }) => id === row.snapshot.active);
    const publishedTarget = published?.config?.target ?? row.config.target;
    if (target && config.kind === 'profile' && target !== publishedTarget) {
      if (!service.renderTarget) throw new AppError('此分享的客户端格式暂未启用', 422);
      output = await service.renderTarget(row, target);
    } else if (config.ageRecipients && service.renderPlaintext) {
      output = await service.renderPlaintext(row);
    } else {
      output = await service.render(row);
    }
    if (config.ageRecipients) output = await encryptArtifact(output, config.ageRecipients);

    store.transaction(() => {
      const latest = usable(get(share.id));
      if (latest.revision !== share.revision) throw new AppError('分享设置已变更，请重试', 409);
      if (method === 'GET') {
        store.saveSnapshot('share', latest, {
          usedCount: (latest.snapshot?.usedCount ?? 0) + 1,
          lastUsedAt: new Date(now()).toISOString(),
        });
      }
    });
    return output;
  }

  function render(token, options) {
    const share =
      TOKEN_PATTERN.test(token) && store.list('share').find(({ config }) => config.token === token);
    return deliver(usable(share), options);
  }

  function renderLegacy({ type, name, token, target }, options = {}) {
    if (!LEGACY_TYPES.has(type) || !token || typeof token !== 'string' || token.length > 512) {
      throw new AppError('分享链接已停用、过期或不可用', 404);
    }
    const share = usable(
      store.list('share').find(({ config }) => {
        const legacy = config.legacy;
        return legacy?.type === type && legacy.name === name && legacy.token === token;
      }),
    );
    const requestedTarget =
      target || share.config.legacy.target || defaultTarget(options.userAgent);
    const legacyTarget = type !== 'file' && legacyProfileTarget(requestedTarget, profiles.targets);
    if (type !== 'file' && !legacyTarget) throw new AppError('此分享的客户端格式暂未启用', 422);
    return deliver(share, { ...options, legacyTarget });
  }

  return {
    get,
    list: () => store.list('share').map(describe),
    create,
    edit,
    rotate,
    importLegacy,
    render,
    renderLegacy,
  };
}
