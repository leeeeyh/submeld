import { createServer } from 'node:http';
import { AppError } from './domain/errors.mjs';
import { openStore } from './storage/store.mjs';
import { sessions } from './http/session.mjs';
import { artifact, json } from './http/responses.mjs';
import { createRoutes } from './http/routes.mjs';
import { serveStatic } from './http/static.mjs';
import { makeUpstream } from './services/fetch-upstream.mjs';
import { subscriptionService } from './services/subscriptions.mjs';
import { profileService } from './services/profiles.mjs';
import { fileService } from './services/files.mjs';
import { compatibilityService } from './services/compatibility.mjs';
import { syncService } from './services/sync.mjs';
import { archiveService } from './services/archive.mjs';
import { refreshScheduler } from './services/scheduler.mjs';
import { advancedService } from './services/advanced.mjs';
import { archivedItemsService } from './services/archived-items.mjs';
import { sharingService } from './services/sharing.mjs';
import { createProfileValidator } from './services/profile-validation.mjs';
import { createExitProbe } from './services/exit-probe.mjs';
import { createMediaProbe } from './services/media-probe.mjs';
import { nodeAttributesService } from './services/node-attributes.mjs';
import { nodeStatusService } from './services/node-status.mjs';
import { probeRouting } from './services/probe-routing.mjs';

const LOCAL_HOSTS = new Set(['127.0.0.1', '::1', 'localhost', '[::1]']);
const TOKEN = /^[a-zA-Z0-9_-]{43}$/;

export function createApp(options = {}) {
  const {
    dataPath = 'data/submeld.sqlite',
    password = '',
    publicBase = '',
    adminBase = '',
    homeProxy = 'socks5h://127.0.0.1:1080',
    allowFakeIp = false,
    sshTarget = '',
    compatibilityUrl = '',
    compatibilityToken = '',
    advancedOptions = {},
    mihomoBinary = '',
    exitProbe = createExitProbe(mihomoBinary),
    mediaProbe = createMediaProbe(mihomoBinary),
    mihomoDataDirectory,
    probeConcurrency = 2,
    validateClash = createProfileValidator({
      binary: mihomoBinary,
      dataDirectory: mihomoDataDirectory,
    }),
    credentials = {},
    schedule = true,
    upstream = makeUpstream({ homeProxy, allowFakeIp }),
  } = options;
  const publicUrl = publicBase && new URL(publicBase);
  const publicOrigin = publicUrl?.origin ?? '';
  const adminUrl = adminBase ? new URL(adminBase) : publicUrl;
  const adminOrigin = adminUrl?.origin ?? '';
  const store = openStore(dataPath);
  const probes = probeRouting({
    store,
    homeProxy,
    homeOnline: upstream.homeOnline,
    concurrency: probeConcurrency,
  });
  const auth = sessions(password, adminUrl?.protocol === 'https:');
  const compatibility = compatibilityService(compatibilityUrl, { token: compatibilityToken });
  const advanced = advancedService({
    store,
    compatibility,
    mihomoBinary,
    ...advancedOptions,
    routeProbe: probes.wrap,
  });
  const nodeAttributes = nodeAttributesService({ store });
  const nodeStatus = nodeStatusService({
    store,
    attributes: nodeAttributes,
    concurrency: probeConcurrency,
    probe: probes.wrap(exitProbe),
    mediaProbe: probes.wrap(mediaProbe),
    locate: advanced.lookupExitLocation,
    checkQuality: advanced.checkIppureNode,
    checkQualityBatch: advanced.checkIppureBatchNode,
  });
  store.observe(advanced.notify);
  const profiles = profileService({
    store,
    compatibility,
    advanced,
    validateClash,
    nodeAttributes,
    nodeQualities: nodeStatus.activeQualities,
  });
  const subscriptions = subscriptionService({
    store,
    upstream,
    compatibility,
    advanced,
    onChanged: profiles.publishForSource,
    checkNodes: typeof exitProbe === 'function' ? nodeStatus.checkSource : null,
  });
  const files = fileService({ store, profiles, upstream, compatibility });
  const sync = syncService({ store, profiles, files, credentials });
  const sharing = sharingService({ store, profiles, files });
  const archived = archivedItemsService({ store });
  const archive = archiveService({
    store,
    subscriptions,
    profiles,
    files,
    sync,
    sharing,
    archived,
    advanced,
  });
  const jobs = refreshScheduler({ store, subscriptions, upstream, sync, enabled: schedule });
  const api = createRoutes({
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
  });

  const server = createServer(async (request, response) => {
    response.setHeader('cache-control', 'no-store');
    response.setHeader('referrer-policy', 'no-referrer');
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader(
      'content-security-policy',
      "default-src 'self'; font-src 'self'; img-src 'self' data:; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    try {
      const url = new URL(request.url, 'http://submeld.local');
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts[0] === 'share' && ['GET', 'HEAD'].includes(request.method)) {
        const opts = { method: request.method, userAgent: request.headers['user-agent'] };
        const output = TOKEN.test(parts[1] ?? '')
          ? await sharing.render(parts[1], opts)
          : await sharing.renderLegacy(
              {
                type: parts[1],
                name: decodeURIComponent(parts[2] ?? ''),
                token: url.searchParams.get('token'),
                target: decodeURIComponent(parts[3] ?? '') || url.searchParams.get('target'),
              },
              opts,
            );
        return artifact(response, output, request.method);
      }
      const service = { sub: profiles, files }[parts[0]];
      if (
        ['sub', 'files'].includes(parts[0]) &&
        ['GET', 'HEAD'].includes(request.method) &&
        TOKEN.test(parts[1] ?? '')
      ) {
        const record = service.byToken(parts[1]);
        if (!record) throw new AppError('此分享链接已失效', 404);
        return artifact(response, await service.render(record), request.method);
      }
      if (!password && !LOCAL_HOSTS.has(new URL(`http://${request.headers.host}`).hostname)) {
        throw new AppError('请为公开访问设置 SUBMELD_PASSWORD', 403);
      }
      if (url.pathname === '/healthz' && request.method === 'GET')
        return json(response, { ok: true });
      if (parts[0] === 'api') return await api(request, response, parts);
      if (await serveStatic(url.pathname, request, response)) return;
      throw new AppError('页面不存在', 404);
    } catch (error) {
      if (response.headersSent || response.destroyed) return;
      if (!(error instanceof AppError)) console.error('请求处理失败', error.name);
      json(
        response,
        { error: error instanceof AppError ? error.message : '服务暂时无法完成请求' },
        error.status || 500,
      );
    }
  });

  server.once('listening', () => {
    void profiles.bootstrap().catch(() => {});
  });
  server.on('close', () => {
    jobs.stop();
    nodeStatus.stop();
    void advanced.close();
    store.close();
  });
  return server;
}
