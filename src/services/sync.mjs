import { AppError } from '../domain/errors.mjs';
import { choice, interval, optionalText, requiredText } from '../domain/validation.mjs';

export function syncService({ store, profiles, files, credentials = {}, request = fetch }) {
  const running = new Map();

  function validate(body) {
    const kind = choice(body.kind, ['profile', 'file'], '同步产物');
    const resource = store.get(kind, body.resource);
    const remoteId = optionalText(body.remoteId, '远端 ID', 64);
    const filename = optionalText(body.filename, '远端文件名', 200);
    const provider = choice(body.provider, ['gist', 'gitlab'], '同步平台');
    const pattern = provider === 'gist' ? /^[0-9a-f]+$/i : /^\d+$/;
    if (remoteId && !pattern.test(remoteId)) throw new AppError('远端 ID 格式无效');
    if (filename === '.' || filename === '..' || /[/\\\u0000-\u001f\u007f]/.test(filename)) {
      throw new AppError('远端文件名必须为单一文件名');
    }
    return {
      name: requiredText(body.name, '任务名称', 100),
      kind,
      resource: resource.id,
      provider,
      remoteId,
      filename,
      interval: interval(body.interval, 0),
    };
  }

  async function publishGitHub(token, remoteId, name, artifact) {
    const base = 'https://api.github.com/gists';
    const headers = {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
      'user-agent': 'SubMeld',
    };
    const url = remoteId ? `${base}/${encodeURIComponent(remoteId)}` : base;
    if (remoteId) {
      const current = await requestJson(url, { headers });
      if (current.public !== false) throw new AppError('目标 Gist 公开可检索，请改用 Secret Gist');
    }
    const result = await requestJson(url, {
      method: remoteId ? 'PATCH' : 'POST',
      headers,
      body: JSON.stringify({
        description: name,
        ...(!remoteId && { public: false }),
        files: { [artifact.filename]: { content: artifact.text } },
      }),
    });
    const versionedUrl = result.files?.[artifact.filename]?.raw_url;
    if (!versionedUrl || result.public !== false || !/^[0-9a-f]+$/i.test(result.id)) {
      throw new AppError('GitHub 未返回可用的 Secret Gist 链接', 502);
    }
    const raw = new URL(versionedUrl);
    const [owner, gistId, rawSegment] = raw.pathname.split('/').filter(Boolean);
    if (
      raw.origin !== 'https://gist.githubusercontent.com' ||
      gistId !== result.id ||
      rawSegment !== 'raw'
    ) {
      throw new AppError('GitHub 返回了无法识别的 Gist 下载地址', 502);
    }
    const urlPath = `/${owner}/${gistId}/raw/${encodeURIComponent(artifact.filename)}`;
    return {
      remoteId: result.id,
      linkAccess: 'link',
      url: new URL(urlPath, raw.origin).href,
      webUrl: `https://gist.github.com/${owner}/${gistId}`,
    };
  }

  async function publishGitLab(token, remoteId, name, artifact) {
    const base = 'https://gitlab.com/api/v4/snippets';
    const headers = { 'private-token': token, 'content-type': 'application/json' };
    const url = remoteId ? `${base}/${encodeURIComponent(remoteId)}` : base;
    let previous;
    if (remoteId) {
      previous = await requestJson(url, { headers });
      if (previous.visibility !== 'private')
        throw new AppError('目标 Snippet 是公开的，请改用私密 Snippet');
    }
    const file = { file_path: artifact.filename, content: artifact.text };
    const exists = previous?.files?.some(({ path }) => path === artifact.filename);
    const result = await requestJson(url, {
      method: remoteId ? 'PUT' : 'POST',
      headers,
      body: JSON.stringify({
        title: name,
        visibility: 'private',
        files: [{ ...file, ...(remoteId && { action: exists ? 'update' : 'create' }) }],
      }),
    });
    if (result.visibility !== 'private' || !/^\d+$/.test(String(result.id))) {
      throw new AppError('GitLab 未确认私有 Snippet', 502);
    }
    return {
      remoteId: String(result.id),
      linkAccess: 'account',
      webUrl: `https://gitlab.com/-/snippets/${result.id}`,
    };
  }

  async function requestJson(url, options) {
    const response = await request(url, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new AppError(`同步平台返回 HTTP ${response.status}`, 502);
    return response.json();
  }

  async function perform(job) {
    const { config, snapshot } = job;
    const attemptedAt = new Date().toISOString();
    let result;
    try {
      const token = credentials[config.provider];
      if (!token) throw new AppError('请先为同步平台配置 Token');
      const service = config.kind === 'profile' ? profiles : files;
      const artifact = await service.render(service.get(config.resource));
      const publish = config.provider === 'gist' ? publishGitHub : publishGitLab;
      const published = await publish(token, config.remoteId || snapshot?.remoteId, config.name, {
        ...artifact,
        filename: config.filename || artifact.filename,
      });
      result = { ...published, attemptedAt, updatedAt: new Date().toISOString() };
    } catch (error) {
      result = {
        ...snapshot,
        attemptedAt,
        error: error instanceof AppError ? error.message : '无法连接同步平台',
      };
    }
    if (store.saveSnapshot('sync', job, result)) {
      store.record({
        kind: 'sync',
        ref: job.id,
        name: config.name,
        ok: !result.error,
        message: result.error || '同步成功',
      });
    }
    return { ok: !result.error, error: result.error };
  }

  function run(id) {
    if (running.has(id)) return running.get(id);
    const task = perform(store.get('sync', id)).finally(() => running.delete(id));
    running.set(id, task);
    return task;
  }

  function jobStatus(provider, snapshot) {
    if (!snapshot) return snapshot;
    if (provider === 'gist') return { ...snapshot, linkAccess: 'link' };
    const { url: _url, ...details } = snapshot;
    const webUrl = /^\d+$/.test(snapshot.remoteId)
      ? `https://gitlab.com/-/snippets/${snapshot.remoteId}`
      : undefined;
    return { ...details, linkAccess: 'account', webUrl };
  }

  return {
    run,
    validate,
    providers: { gist: Boolean(credentials.gist), gitlab: Boolean(credentials.gitlab) },
    list: () =>
      store.list('sync').map(({ id, config, snapshot }) => ({
        id,
        ...config,
        status: jobStatus(config.provider, snapshot),
        busy: running.has(id),
      })),
    create: (body) => store.create('sync', validate(body)),
    edit(id, body) {
      if (running.has(id)) throw new AppError('请在本次同步完成后编辑任务', 409);
      const previous = store.get('sync', id);
      const config = validate(body);
      const reset =
        config.provider !== previous.config.provider ||
        config.remoteId !== previous.config.remoteId;
      return store.edit('sync', previous, config, { reset });
    },
  };
}
