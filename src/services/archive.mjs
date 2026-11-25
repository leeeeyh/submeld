import { AppError } from '../domain/errors.mjs';
import { decryptBackup, encryptBackup } from './backup-crypto.mjs';
import { importLegacy } from './legacy-import.mjs';
import { ARCHIVABLE_KINDS } from './archived-items.mjs';

const CONFIG_KINDS = ['source', 'profile', 'file', 'sync'];
const SETTINGS_KINDS = [...CONFIG_KINDS, 'module'];
const FULL_KINDS = [...SETTINGS_KINDS, 'share', 'archived', 'node-attributes'];
const RECORD_ID = /^[a-zA-Z0-9-]{1,64}$/;
const TOKEN = /^[a-zA-Z0-9_-]{43}$/;

function checkedList(input) {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 1000) throw new AppError('备份记录无效或超过上限');
  return input;
}

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function checkRecord(kind, row) {
  if (
    !object(row) ||
    typeof row.id !== 'string' ||
    !RECORD_ID.test(row.id) ||
    !Number.isSafeInteger(row.revision) ||
    row.revision < 1 ||
    !Number.isFinite(Date.parse(row.createdAt)) ||
    !Number.isFinite(Date.parse(row.changedAt)) ||
    !object(row.config) ||
    (row.snapshot !== null && !object(row.snapshot))
  )
    throw new AppError('完整备份的记录结构无效');
  if (
    ['profile', 'file', 'share'].includes(kind) &&
    (typeof row.config.token !== 'string' || !TOKEN.test(row.config.token))
  ) {
    throw new AppError('完整备份的分享标识无效');
  }
  if (kind === 'archived') {
    if (!ARCHIVABLE_KINDS.includes(row.config.kind) || row.snapshot?.id !== row.config.resource) {
      throw new AppError('完整备份的归档记录无效');
    }
    checkRecord(row.config.kind, row.snapshot);
  }
}

function readFullBackup(input) {
  if (
    !object(input) ||
    input.format !== 'submeld-full' ||
    input.version !== 1 ||
    !object(input.items)
  ) {
    throw new AppError('文件不是受支持的 SubMeld 完整备份');
  }
  if (Object.keys(input.items).some((kind) => !FULL_KINDS.includes(kind))) {
    throw new AppError('完整备份含不支持的记录类型');
  }

  const ids = new Set();
  const tokens = new Map();
  for (const kind of FULL_KINDS) {
    const rows = input.items[kind] ?? [];
    if (!Array.isArray(rows)) throw new AppError('完整备份的记录结构无效');
    for (const row of rows) {
      checkRecord(kind, row);
      if (ids.has(row.id)) throw new AppError('完整备份包含重复的记录标识');
      ids.add(row.id);
      const token = row.config.token;
      if (typeof token === 'string' && ['profile', 'file', 'share'].includes(kind)) {
        if (!tokens.has(kind)) tokens.set(kind, new Set());
        if (tokens.get(kind).has(token)) throw new AppError('完整备份包含重复的分享标识');
        tokens.get(kind).add(token);
      }
    }
  }

  const defaultProfile = input.items.profile?.find((row) => row.id === 'default');
  if (defaultProfile?.config.target !== 'mihomo') {
    throw new AppError('完整备份缺少默认 Mihomo 配置');
  }
  return input.items;
}

export function archiveService(services) {
  const { store, subscriptions, profiles, files, sync, advanced } = services;

  function backup() {
    return {
      format: 'submeld',
      version: 1,
      createdAt: new Date().toISOString(),
      ...Object.fromEntries(
        SETTINGS_KINDS.map((kind) => [
          kind,
          store.list(kind).map(({ id, config }) => {
            const { token, ...fields } = config;
            return { id, config: fields };
          }),
        ]),
      ),
    };
  }

  function restoreNative(input, counts, warnings) {
    const ids = new Map();
    for (const { id, config } of checkedList(input.module)) {
      if (!advanced) {
        warnings.push('当前实例未装配模块迁移');
        continue;
      }
      ids.set(id, advanced.createModule(config).id);
      counts.module = (counts.module ?? 0) + 1;
    }
    function moduleIds(config) {
      const requested = config.moduleIds ?? [];
      const selected = requested.map((id) => ids.get(id)).filter(Boolean);
      if (selected.length !== requested.length) warnings.push(`${config.name}：部分处理模块缺失`);
      return selected;
    }
    for (const { id, config } of checkedList(input.source)) {
      if (!Array.isArray(config?.urls)) throw new AppError('备份的订阅地址字段无效');
      const row = subscriptions.create({
        ...config,
        urls: config.urls.join('\n'),
        moduleIds: moduleIds(config),
      });
      ids.set(id, row.id);
      counts.source += 1;
    }
    for (const { id, config } of checkedList(input.profile)) {
      const sourceIds =
        config.sources === null ? null : config.sources.map((key) => ids.get(key)).filter(Boolean);
      const row = profiles.create({ ...config, sources: sourceIds, moduleIds: moduleIds(config) });
      ids.set(id, row.id);
      counts.profile += 1;
    }
    for (const { id, config } of checkedList(input.file)) {
      const row = files.create({ ...config, profileId: ids.get(config.profileId) || 'default' });
      ids.set(id, row.id);
      counts.file += 1;
    }
    for (const { config } of checkedList(input.sync)) {
      if (ids.has(config.resource)) {
        sync.create({ ...config, resource: ids.get(config.resource), interval: 0 });
        counts.sync += 1;
      } else {
        warnings.push(`${config.name || '同步任务'}：找不到同步对象`);
      }
    }
    return counts;
  }

  function importConfig(input, previewOnly) {
    if (!object(input)) throw new AppError('请选择有效的 JSON 备份');
    const format =
      input.format === 'submeld' && input.version === 1
        ? 'submeld'
        : Array.isArray(input.subs)
          ? 'sub-store'
          : null;
    if (!format) throw new AppError('无法识别备份格式');

    const counts = Object.fromEntries(CONFIG_KINDS.map((kind) => [kind, 0]));
    const warnings = [];
    const result = { format, counts, warnings };
    const rollback = Symbol('preview');
    try {
      return store.transaction(() => {
        if (format === 'submeld') {
          restoreNative(input, counts, warnings);
        } else {
          importLegacy(input, services, { counts, warnings, checkedList });
        }
        if (previewOnly) throw rollback;
        return result;
      });
    } catch (error) {
      if (error === rollback) return result;
      if (error instanceof AppError) throw error;
      throw new AppError('备份数据不完整，导入已撤回');
    }
  }

  async function fullBackup(passphrase) {
    const value = store.transaction(() => ({
      format: 'submeld-full',
      version: 1,
      createdAt: new Date().toISOString(),
      items: Object.fromEntries(FULL_KINDS.map((kind) => [kind, store.list(kind)])),
    }));
    return {
      text: await encryptBackup(value, passphrase),
      type: 'application/json',
      filename: 'submeld-backup.encrypted.json',
    };
  }

  async function fullRestore(text, passphrase, { replace = false, preview = false } = {}) {
    const items = readFullBackup(await decryptBackup(text, passphrase));
    const counts = Object.fromEntries(FULL_KINDS.map((kind) => [kind, items[kind]?.length ?? 0]));
    return store.transaction(() => {
      const occupied = FULL_KINDS.some((kind) =>
        store
          .list(kind)
          .some((row) => kind !== 'profile' || row.id !== 'default' || row.revision !== 1),
      );
      if (preview) return { counts, requiresReplace: occupied };
      if (occupied && replace !== true) {
        throw new AppError('当前工作区已有设置，确认替换后才能恢复完整备份', 409);
      }
      store.clearKinds(FULL_KINDS);
      for (const kind of FULL_KINDS) {
        for (const row of items[kind] ?? []) store.restoreRecord(kind, row);
      }
      return counts;
    });
  }

  return {
    backup,
    preview: (input) => importConfig(input, true),
    restore: (input) => importConfig(input, false).counts,
    importConfig: (input) => importConfig(input, false),
    fullBackup,
    fullRestore,
  };
}
