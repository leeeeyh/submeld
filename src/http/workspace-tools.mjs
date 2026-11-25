import { AppError } from '../domain/errors.mjs';
import { artifact, json, jsonBody } from './responses.mjs';

const BACKUP_LIMIT = 92_000_000;

export async function workspaceTool(request, response, parts, services) {
  const [, area, id, action] = parts;
  const { method } = request;
  const { archive, archived, advanced, nodeStatus, profiles, subscriptions, jobs } = services;

  if (area === 'refresh' && id === 'home' && method === 'POST') {
    return json(response, { queued: Boolean(jobs.refreshHome()) }, 202);
  }
  if (area === 'sources' && id === 'preview' && method === 'POST') {
    return json(response, await subscriptions.preview(await jsonBody(request)));
  }
  if (area === 'profiles' && id === 'preview' && method === 'POST') {
    const { id: profileId, ...draft } = await jsonBody(request);
    return json(response, await profiles.diagnose(draft, profileId || undefined));
  }
  if (
    area === 'profiles' &&
    id &&
    ['publish', 'rollback', 'match'].includes(action) &&
    method === 'POST'
  ) {
    if (action === 'publish') return json(response, await profiles.publish(id));
    const body = await jsonBody(request);
    return json(
      response,
      action === 'rollback'
        ? profiles.rollback(id, body.versionId)
        : await profiles.match(id, body.domain),
    );
  }

  if (area === 'archive' && id && method === 'POST') {
    const body = await jsonBody(request, id === 'full-restore' ? BACKUP_LIMIT : 12_000_000);
    if (id === 'preview') return json(response, await archive.preview(body));
    if (id === 'import') return json(response, await archive.importConfig(body), 201);
    if (id === 'full') return artifact(response, await archive.fullBackup(body.passphrase), method);
    if (id === 'full-restore') {
      const result = await archive.fullRestore(body.text, body.passphrase, {
        replace: body.replace === true,
        preview: body.preview === true,
      });
      if (!body.preview) void profiles.bootstrap().catch(() => {});
      return json(response, result, body.preview ? 200 : 201);
    }
  }

  if (area === 'archived') {
    if (!id && method === 'POST') {
      const body = await jsonBody(request);
      const archivedId = archived.archive(body.kind, body.id);
      if (body.kind === 'source') void profiles.publishForSource(body.id).catch(() => {});
      return json(response, { id: archivedId }, 201);
    }
    if (id && action === 'restore' && method === 'POST') {
      const result = archived.restore(id);
      if (result.kind === 'source') void profiles.publishForSource(result.id).catch(() => {});
      if (result.kind === 'profile') void profiles.bootstrap().catch(() => {});
      return json(response, result);
    }
    if (id && !action && method === 'DELETE') return json(response, archived.purge(id));
  }

  if (area === 'modules') {
    if (!id && method === 'POST')
      return json(response, { id: advanced.createModule(await jsonBody(request)).id }, 201);
    if (id && action === 'preview' && method === 'POST') {
      return json(response, await advanced.previewModule(id, await jsonBody(request)));
    }
    if (id && !action) {
      if (method === 'GET') return json(response, advanced.getModule(id).config);
      if (method === 'PUT')
        return json(response, { id: advanced.editModule(id, await jsonBody(request)).id });
      if (method === 'DELETE') return json(response, { deleted: advanced.deleteModule(id) });
    }
  }

  if (area === 'advanced' && id === 'ippure-nodes' && action && method === 'GET') {
    return json(response, advanced.listIppureNodes(action));
  }
  if (area === 'advanced' && id === 'node-status' && !action && method === 'GET') {
    const { searchParams } = new URL(request.url, 'http://submeld.local');
    return json(response, nodeStatus.view(searchParams.get('sourceId') || 'all'));
  }
  if (area === 'advanced' && method === 'POST') {
    if (id === 'node-status' && !action)
      return json(response, nodeStatus.start(await jsonBody(request)), 202);
    if (id === 'node-status' && action === 'cancel')
      return json(response, nodeStatus.cancel(await jsonBody(request)));
    if (id === 'node-status' && action === 'update')
      return json(response, nodeStatus.startUpdate(await jsonBody(request)), 202);
    if (id === 'node-status' && action === 'update-cancel')
      return json(response, nodeStatus.cancelUpdate(await jsonBody(request, 4096)));
    if (id === 'node-status' && action === 'ippure')
      return json(response, await nodeStatus.checkIppure(await jsonBody(request, 4096)));
    if (id === 'node-status' && action === 'tags')
      return json(response, nodeStatus.editTags(await jsonBody(request)));
    if (id === 'node-status' && action === 'media')
      return json(response, nodeStatus.startMedia(await jsonBody(request)), 202);
    if (id === 'node-status' && action === 'media-cancel')
      return json(response, nodeStatus.cancelMedia(await jsonBody(request)));
    if (id === 'webhook') return json(response, await advanced.testWebhook());
    if (id === 'node-test')
      return json(response, await advanced.testNodes(await jsonBody(request)));
    if (id === 'lookup') return json(response, await advanced.lookupIp(await jsonBody(request)));
    if (id === 'node-addresses')
      return json(response, await advanced.lookupNodeAddresses(await jsonBody(request)));
    if (id === 'ippure-exit')
      return json(response, await advanced.checkIppureExit(await jsonBody(request)));
    throw new AppError('找不到此工具', 404);
  }

  return false;
}
