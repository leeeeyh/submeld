import { AppError } from '../domain/errors.mjs';
import { optionalText } from '../domain/validation.mjs';
import { legacyProfileTarget } from './sharing.mjs';

const TYPE_NAMES = new Map([
  ['sub', 'sub'],
  ['subscription', 'sub'],
  ['col', 'col'],
  ['collection', 'col'],
  ['file', 'file'],
]);

function nameOf(row) {
  return row.displayName || row['display-name'] || row.name;
}

function named(row) {
  if (!row || typeof row.name !== 'string' || !row.name.trim()) {
    throw new AppError('旧备份的条目缺少名称');
  }
  return row.name;
}

function ageRecipients(row) {
  return row['age-public-key'] ?? row.agePublicKey;
}

function remoteLocation(value) {
  try {
    const url = new URL(value);
    const parts = url.pathname.split('/').filter(Boolean);
    if (url.protocol !== 'https:') return null;
    if (['gist.github.com', 'gist.githubusercontent.com'].includes(url.hostname)) {
      const remoteId = parts[1];
      if (/^[0-9a-f]+$/i.test(remoteId)) return { provider: 'gist', remoteId };
    }
    if (url.hostname === 'gitlab.com') {
      const rawId = parts[parts.indexOf('snippets') + 1];
      if (parts.includes('snippets') && /^\d+$/.test(rawId))
        return { provider: 'gitlab', remoteId: rawId };
    }
  } catch {
    // Some legacy tasks have never run and have no remote URL.
  }
  return null;
}

export function importLegacy(input, services, { counts, warnings, checkedList }) {
  const { store, subscriptions, profiles, files, sync, sharing, archived, advanced } = services;
  const sources = new Map();
  const collections = new Map();
  const fileIds = new Map();
  const variants = new Map();

  function count(kind) {
    counts[kind] = (counts[kind] ?? 0) + 1;
  }

  function warn(item, message) {
    warnings.push(`${nameOf(item) || '未命名条目'}：${message}`);
  }

  function remember(map, oldName, kind, create) {
    if (map.has(oldName)) throw new AppError(`旧备份包含重复名称「${oldName}」`);
    const record = create();
    map.set(oldName, record.id);
    count(kind);
    return record;
  }

  function importSource(sub) {
    const name = named(sub);
    const localOnly =
      sub.source === 'local' && !['localFirst', 'remoteFirst'].includes(sub.mergeSources);
    if (sub.passThroughUA || sub.proxy || sub.timeout || sub.mergeSources === 'remoteFirst') {
      warn(sub, '旧的自定义拉取选项需要在 SubMeld 中复核');
    }
    return remember(sources, name, 'source', () =>
      subscriptions.create({
        name: nameOf(sub),
        urls: localOnly ? '' : sub.url || '',
        content: localOnly || sub.mergeSources ? sub.content || '' : '',
        userAgent: sub.ua,
        notes: sub.remark,
        tags: Array.isArray(sub.tag) ? sub.tag.join(', ') : sub.tag,
        legacyPipeline: sub.process ?? [],
        interval: 0,
      }),
    );
  }

  function importCollection(col) {
    const name = named(col);
    const sourceIds = checkedList(col.subscriptions)
      .map((sub) => sources.get(typeof sub === 'string' ? sub : sub?.name))
      .filter(Boolean);
    if (sourceIds.length !== (col.subscriptions?.length ?? 0)) {
      warn(col, '若干来源不存在，保留能识别的来源');
    }
    return remember(collections, name, 'profile', () =>
      profiles.create({
        name: nameOf(col),
        sources: sourceIds,
        legacyPipeline: col.process ?? [],
      }),
    );
  }

  function variant(type, name, target, label, recipient) {
    const hash = JSON.stringify([type, name, target, recipient]);
    if (variants.has(hash)) return variants.get(hash);
    let fields;
    if (type === 'sub') {
      const id = sources.get(name);
      if (!id) return null;
      fields = { sources: [id] };
    } else if (type === 'col') {
      const id = collections.get(name);
      if (!id) return null;
      const { sources, pipeline, legacyPipeline } = profiles.get(id).config;
      fields = { sources, pipeline, legacyPipeline };
    } else {
      return null;
    }
    const row = profiles.create({ ...fields, name: label, target, ageRecipients: recipient });
    variants.set(hash, row.id);
    count('profile');
    return row.id;
  }

  function importFile(file) {
    const name = named(file);
    const mihomo = file.type === 'mihomoConfig';
    const sourceType = TYPE_NAMES.get(file.sourceType);
    const profileId =
      sourceType === 'col'
        ? collections.get(file.sourceName)
        : sourceType === 'sub'
          ? variant('sub', file.sourceName, 'mihomo', nameOf(file))
          : undefined;
    if (mihomo && sourceType && !profileId) {
      warn(file, '旧模板的来源不存在，恢复后需重新选择');
    }
    return remember(fileIds, name, 'file', () =>
      files.create({
        name: nameOf(file),
        kind: mihomo ? 'mihomo' : 'text',
        profileId,
        url: file.url,
        content: file.content,
        legacyPipeline: file.process ?? [],
        ageRecipients: ageRecipients(file),
      }),
    );
  }

  function importTask(task) {
    named(task);
    const type = TYPE_NAMES.get(task.type);
    const target = legacyProfileTarget(task.platform || 'ClashMeta', profiles.targets);
    const kind = type === 'file' ? 'file' : 'profile';
    const resource =
      kind === 'file'
        ? fileIds.get(task.source)
        : target && variant(type, task.source, target, nameOf(task), ageRecipients(task));
    if (!resource) return warn(task, '同步任务的来源或输出格式未能识别');
    const remote = remoteLocation(task.url || input.settings?.artifactStore);
    const provider =
      remote?.provider ?? (input.settings?.syncPlatform === 'gitlab' ? 'gitlab' : 'gist');
    const row = sync.create({
      kind,
      resource,
      provider,
      remoteId: remote?.remoteId,
      name: nameOf(task),
      interval: 0,
      filename: task.name,
    });
    const updated = new Date(Number(task.updated));
    if (
      typeof task.url === 'string' &&
      remoteLocation(task.url) &&
      Number.isFinite(updated.valueOf())
    ) {
      store.saveSnapshot('sync', row, {
        remoteId: remote.remoteId,
        url: task.url,
        updatedAt: updated.toISOString(),
      });
    }
    if (task.cron || task.sync) warn(task, '已暂停旧定时任务，复核凭据及周期后可重新开启');
    count('sync');
    return row;
  }

  function importShare(predecessor) {
    if (!sharing) return warn(predecessor, '当前实例未装配分享迁移');
    const legacy = {
      type: TYPE_NAMES.get(predecessor.type),
      name: predecessor.name,
      token: predecessor.token,
      target: optionalText(predecessor.target ?? predecessor.platform, '旧分享格式', 80),
    };
    const kind = legacy.type === 'file' ? 'file' : 'profile';
    const resource =
      kind === 'file'
        ? fileIds.get(legacy.name)
        : variant(legacy.type, legacy.name, 'yaml', nameOf(predecessor));
    if (!resource) return warn(predecessor, '旧分享的来源不存在');
    const row = sharing.importLegacy(
      {
        kind,
        resource,
        name: nameOf(predecessor),
        notes: predecessor.remark,
        enabled:
          predecessor.enabled !== false &&
          predecessor.enable !== false &&
          predecessor.disabled !== true,
        expiresAt: predecessor.exp,
        maxUses: predecessor.mode === 'count' ? predecessor.count : 0,
        ageRecipients: ageRecipients(predecessor),
      },
      legacy,
      predecessor.mode === 'count' ? Number(predecessor.usedCount) || 0 : 0,
    );
    count('share');
    return row;
  }

  function importOne(build, row) {
    try {
      return build(row);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      warn(row ?? {}, error.message);
    }
  }

  const importers = {
    sub: ['source', importSource],
    col: ['profile', importCollection],
    file: ['file', importFile],
    artifact: ['sync', importTask],
    share: ['share', importShare],
  };
  for (const sub of checkedList(input.subs)) importOne(importSource, sub);
  for (const collection of checkedList(input.collections)) importOne(importCollection, collection);
  for (const file of checkedList(input.files)) importOne(importFile, file);
  for (const task of checkedList(input.artifacts)) importOne(importTask, task);
  for (const legacy of checkedList(input.tokens)) importOne(importShare, legacy);

  const order = Object.keys(importers);
  const archiveEntries = [...checkedList(input.archives)].sort(
    (left, right) => order.indexOf(left?.itemType) - order.indexOf(right?.itemType),
  );
  const stagedArchives = [];
  for (const entry of archiveEntries) {
    const config = Object.hasOwn(importers, entry?.itemType) && importers[entry.itemType];
    if (!archived || !config || !entry.snapshot) {
      warn(entry ?? {}, '旧归档条目无法识别');
      continue;
    }
    const [kind, build] = config;
    const row = importOne(build, entry.snapshot);
    if (!row) continue;
    stagedArchives.push([kind, row.id]);
  }
  for (const [kind, id] of stagedArchives) {
    archived.moveToArchive(kind, id);
    counts[kind] -= 1;
    count('archived');
  }
  for (const module of checkedList(input.modules)) {
    importOne((entry) => {
      named(entry);
      const content = entry.process ?? entry.steps;
      if (advanced && Array.isArray(content) && content.length) {
        advanced.createModule({
          name: nameOf(entry),
          description: entry.remark,
          mode: 'legacy',
          steps: content,
        });
        count('module');
      } else if (typeof entry.content === 'string' && entry.content.trim()) {
        files.create({ name: `${nameOf(entry)}.js`, kind: 'text', content: entry.content });
        count('file');
        warn(entry, '已作为脚本文件保留，请检查原运行环境后配置执行步骤');
      } else {
        warn(entry, '旧脚本模块需要按当前运行环境单独迁移');
      }
    }, module);
  }
  if (input.settings?.gistToken) warnings.push('请在服务器配置 Gist / GitLab 凭据');
  return counts;
}
