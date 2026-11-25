import { AppError } from '../domain/errors.mjs';
import { choice } from '../domain/validation.mjs';

export const ARCHIVABLE_KINDS = ['source', 'profile', 'file', 'sync', 'share'];

export function archivedItemsService({ store }) {
  function archive(kind, id) {
    choice(kind, ARCHIVABLE_KINDS, '归档类型');
    if (id === 'default') throw new AppError('默认配置需要保留');
    return store.transaction(() => moveToArchive(kind, id));
  }

  function moveToArchive(kind, id) {
    const record = store.get(kind, id);
    const row = store.create('archived', {
      kind,
      resource: record.id,
      name: record.config.name,
      archivedAt: new Date().toISOString(),
    });
    store.saveSnapshot('archived', row, record);
    store.remove(kind, id);
    return row.id;
  }

  function restore(id) {
    return store.transaction(() => {
      const row = store.get('archived', id);
      const kind = choice(row.config.kind, ARCHIVABLE_KINDS, '归档类型');
      const record = store.restoreRecord(kind, row.snapshot);
      store.remove('archived', id);
      return { id: record.id, kind };
    });
  }

  function purge(id) {
    if (!store.remove('archived', id)) throw new AppError('归档记录不存在', 404);
    return { removed: true };
  }

  const list = () => store.list('archived').map(({ id, config }) => ({ id, ...config }));
  return { archive, moveToArchive, restore, purge, list };
}
