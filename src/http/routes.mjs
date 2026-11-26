import { AppError } from '../domain/errors.mjs';
import { OPERATIONS } from '../domain/processors.mjs';
import {
  PRESETS,
  ROUTING_SERVICES,
  ROUTING_SERVICES_BY_PRESET,
  ROUTING_TARGETS,
  ROUTING_TARGETS_BY_PRESET,
  yamlText,
} from '../domain/clash-profile.mjs';
import { REGIONS } from '../domain/regions.mjs';
import { GROUP_FILTER_FIELDS } from '../domain/group-filters.mjs';
import { parseSubscription } from '../domain/parse-nodes.mjs';
import { artifact, json, jsonBody } from './responses.mjs';
import { workspaceTool } from './workspace-tools.mjs';

const ID = /^[a-zA-Z0-9-]{1,64}$/;

export function createRoutes({
  store,
  auth,
  subscriptions,
  profiles,
  files,
  sync,
  archive,
  sharing,
  archived,
  advanced,
  nodeStatus,
  compatibility,
  upstream,
  jobs,
  publicOrigin,
  adminOrigin,
  homeProxy,
  sshTarget,
}) {
  const routes = {
    sources: { kind: 'source', service: subscriptions },
    profiles: { kind: 'profile', service: profiles },
    files: { kind: 'file', service: files },
    sync: { kind: 'sync', service: sync },
    shares: { kind: 'share', service: sharing },
  };
  function crossOrigin(request) {
    const origin = request.headers.origin;
    if (request.headers['sec-fetch-site'] === 'cross-site') return true;
    if (!origin) return false;
    try {
      const expected = adminOrigin || `http://${request.headers.host}`;
      return new URL(origin).origin !== expected;
    } catch {
      return true;
    }
  }

  function sshCommand() {
    const port = new URL(homeProxy).port || '1080';
    const target = /^[a-zA-Z0-9_][a-zA-Z0-9_.@:-]*$/.test(sshTarget) ? sshTarget : 'user@your-vps';
    return `ssh -NT -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -R 127.0.0.1:${port} ${target}`;
  }

  async function workspace() {
    return {
      sources: subscriptions.list(),
      profiles: profiles.list(),
      files: files.list(),
      jobs: sync.list(),
      shares: sharing.list(),
      archived: archived.list(),
      modules: advanced.modules(),
      advanced: advanced.status(),
      events: store.recent(),
      batch: jobs.batchRunning,
      publicBase: publicOrigin,
      home: {
        online: await upstream.homeOnline(),
        command: sshCommand(),
        configured: Boolean(sshTarget),
      },
      presets: PRESETS,
      targets: profiles.targets,
      operations: OPERATIONS,
      routing: {
        services: ROUTING_SERVICES,
        servicesByPreset: ROUTING_SERVICES_BY_PRESET,
        targets: ROUTING_TARGETS,
        targetsByPreset: ROUTING_TARGETS_BY_PRESET,
        groupFilterFields: GROUP_FILTER_FIELDS,
        regions: REGIONS.map(({ code, name }) => [code, name]),
      },
      compatibility: compatibility.enabled,
      syncProviders: sync.providers,
    };
  }

  async function api(request, response, parts) {
    const { method } = request;
    const [, area, id, action] = parts;
    if (method === 'GET' && area === 'session' && !id) {
      return json(response, {
        authenticated: auth.authenticated(request),
        passwordRequired: auth.required,
      });
    }
    if (!['GET', 'HEAD'].includes(method) && crossOrigin(request))
      throw new AppError('请求来源不匹配', 403);
    if (method === 'POST' && area === 'session' && !id) {
      const body = await jsonBody(request);
      response.setHeader('set-cookie', auth.login(request, body.password));
      return json(response, { authenticated: true, passwordRequired: auth.required });
    }
    if (!auth.authenticated(request)) throw new AppError('请先登录', 401);
    if (method === 'DELETE' && area === 'session' && !id) {
      response.setHeader('set-cookie', auth.logout());
      return json(response, { authenticated: false });
    }
    if (method === 'GET' && area === 'state' && !id) return json(response, await workspace());
    if (
      (await workspaceTool(request, response, parts, {
        archive,
        archived,
        advanced,
        nodeStatus,
        profiles,
        subscriptions,
        jobs,
      })) !== false
    )
      return;
    if (method === 'POST' && area === 'refresh' && !id) {
      jobs.refreshBatch(
        subscriptions
          .list()
          .filter(({ enabled }) => enabled)
          .map((item) => item.id),
      );
      return json(response, { queued: true }, 202);
    }
    if (area === 'archive' && !id) {
      if (method === 'GET')
        return artifact(
          response,
          {
            text: JSON.stringify(archive.backup(), null, 2),
            type: 'application/json',
            filename: 'submeld-backup.json',
          },
          method,
        );
      if (method === 'POST')
        return json(response, archive.restore(await jsonBody(request, 12_000_000)), 201);
    }
    if (method === 'POST' && area === 'convert' && !id) {
      const body = await jsonBody(request);
      const { content, target, type } = body;
      if (typeof content !== 'string' || !content.trim())
        throw new AppError('请粘贴需要转换的内容');
      if (!['proxy', 'rule'].includes(type)) throw new AppError('转换类型无效');
      const allowed =
        type === 'proxy'
          ? profiles.targets.filter(([key]) => key !== 'mihomo').map(([key]) => key)
          : ['Clash', 'Surge', 'QX', 'Loon'];
      if (!allowed.includes(target)) throw new AppError('请选择有效的转换格式');
      if (type === 'proxy' && ['yaml', 'json'].includes(target)) {
        const { nodes } = parseSubscription(content);
        if (!nodes.length) throw new AppError('内容中没有可用节点');
        return json(response, {
          output: target === 'json' ? JSON.stringify(nodes, null, 2) : yamlText({ proxies: nodes }),
        });
      }
      return json(response, { output: await compatibility.convert(content, target, type) });
    }
    if (!Object.hasOwn(routes, area)) throw new AppError('找不到此操作', 404);
    const { kind, service } = routes[area];
    if (!id && method === 'POST') {
      const created = service.create(await jsonBody(request));
      if (kind === 'source' && created.config.enabled)
        void subscriptions.refresh(created.id).catch(() => {});
      if (kind === 'profile') void profiles.publish(created.id, { auto: true }).catch(() => {});
      return json(response, { id: created.id }, 201);
    }
    if (!id || !ID.test(id)) throw new AppError('找不到此操作', 404);
    if (kind === 'profile' && action === 'copy' && method === 'POST') {
      const copied = profiles.copy(id, await jsonBody(request, 4096));
      return json(response, { id: copied.id }, 201);
    }
    if (!action) {
      if (method === 'GET') return json(response, store.get(kind, id).config);
      if (method === 'PUT') {
        const original = kind === 'source' ? store.get('source', id).config : null;
        const updated = service.edit(id, await jsonBody(request));
        if (
          original &&
          (original.enabled !== updated.config.enabled ||
            original.name !== updated.config.name ||
            Boolean(original.hideFailedNodes) !== updated.config.hideFailedNodes ||
            (original.probeRoute ?? 'cloud') !== updated.config.probeRoute)
        ) {
          if (
            updated.config.hideFailedNodes &&
            (!original.hideFailedNodes ||
              (original.probeRoute ?? 'cloud') !== updated.config.probeRoute)
          )
            void subscriptions.refresh(id).catch(() => {});
          else void profiles.publishForSource(id).catch(() => {});
        }
        return json(response, { id });
      }
      if (method === 'DELETE') {
        if (id === 'default') throw new AppError('默认配置可以编辑，需要保留在工作区');
        if (
          kind === 'profile' &&
          store.list('file').some(({ config }) => config.profileId === id)
        ) {
          throw new AppError('仍有文件使用此配置，请先更换文件来源');
        }
        if (
          ['profile', 'file'].includes(kind) &&
          store.list('sync').some(({ config }) => config.resource === id)
        ) {
          throw new AppError('仍有同步任务使用此产物，请先调整任务');
        }
        if (
          ['profile', 'file'].includes(kind) &&
          store.list('share').some(({ config }) => config.kind === kind && config.resource === id)
        ) {
          throw new AppError('仍有分享链接使用此产物，请先调整或删除分享');
        }
        if (!store.remove(kind, id)) throw new AppError('找不到此记录', 404);
        if (kind === 'source') void profiles.publishForSource(id).catch(() => {});
        return json(response, { deleted: true });
      }
    }
    if (method === 'GET' && action === 'preview' && kind === 'profile') {
      const draft =
        new URL(request.url, 'http://submeld.local').searchParams.get('draft') === 'true';
      return json(response, await profiles.preview(id, { draft }));
    }
    if (method === 'PUT' && action === 'sources' && kind === 'profile') {
      const { sources } = await jsonBody(request);
      const { id: profileId } = profiles.editSources(id, sources);
      return json(response, { id: profileId });
    }
    if (method === 'POST' && action === 'group-filter' && kind === 'profile') {
      const { id: profileId } = await profiles.editGroupFilter(id, await jsonBody(request, 16_384));
      return json(response, { id: profileId });
    }
    if (method === 'GET' && action === 'preview' && kind === 'file')
      return json(response, { output: (await files.render(files.get(id))).text });
    if (method === 'POST' && action === 'refresh') {
      if (kind === 'source') {
        subscriptions.get(id);
        void subscriptions.refresh(id).catch(() => {});
        return json(response, { queued: true }, 202);
      }
      if (kind === 'file') return json(response, await files.refresh(id));
    }
    if (method === 'POST' && action === 'rotate' && ['profile', 'file', 'share'].includes(kind)) {
      service.rotate(id);
      return json(response, { rotated: true });
    }
    if (method === 'POST' && action === 'run' && kind === 'sync')
      return json(response, await sync.run(id));
    throw new AppError('找不到此操作', 404);
  }

  return api;
}
