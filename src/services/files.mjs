import { parse } from 'yaml';
import { AppError } from '../domain/errors.mjs';
import { encryptArtifact, recipientsFrom } from '../domain/encryption.mjs';
import { yamlText } from '../domain/clash-profile.mjs';
import {
  choice,
  optionalText,
  requiredText,
  validateLegacyPipeline,
} from '../domain/validation.mjs';
import { newToken } from '../storage/store.mjs';
import { subscriptionUrl } from './fetch-upstream.mjs';

function parseTemplate(text) {
  try {
    const value = text ? parse(text, { maxAliasCount: 40 }) : {};
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // Invalid and non-object templates share an actionable error.
  }
  throw new AppError('Mihomo 模板需要使用 YAML 配置对象');
}

export function fileService({ store, upstream, profiles, compatibility }) {
  function validate(body, old) {
    const name = requiredText(body.name, '文件名', 120);
    if (/[\/\\\u0000-\u001f]/u.test(name)) throw new AppError('文件名不能包含斜杠或控制字符');
    const kind = choice(body.kind || 'text', ['text', 'mihomo'], '文件类型');
    const url = optionalText(body.url, '文件链接', 12_000);
    const content = optionalText(body.content, '文件内容', 2_000_000);
    const profileId = kind === 'mihomo' ? profiles.get(body.profileId || 'default').id : null;
    if (!content && !url && kind === 'text') throw new AppError('请填写文件内容或远程链接');
    if (kind === 'mihomo' && content) parseTemplate(content);
    return {
      name,
      kind,
      url: url && subscriptionUrl(url).href,
      content,
      profileId,
      route: choice(body.route || 'cloud', ['cloud', 'home'], '拉取方式'),
      legacyPipeline: validateLegacyPipeline(body.legacyPipeline),
      ageRecipients: recipientsFrom(body.ageRecipients),
      token: old?.config.token ?? newToken(),
    };
  }

  async function refresh(id) {
    const file = store.get('file', id);
    try {
      const { url, route } = file.config;
      const raw = url ? (await upstream.fetchText(url, { route })).text : '';
      if (url && !raw) throw new AppError('远程文件为空', 502);
      if (file.config.kind === 'mihomo') parseTemplate(raw);
      store.saveSnapshot('file', file, { raw, updatedAt: new Date().toISOString() });
      store.record({
        kind: 'file',
        ref: id,
        name: file.config.name,
        ok: true,
        message: '文件已刷新',
      });
      return { ok: true };
    } catch (error) {
      const message = error instanceof AppError ? error.message : '刷新文件失败';
      store.saveSnapshot('file', file, { ...file.snapshot, error: message });
      store.record({ kind: 'file', ref: id, name: file.config.name, ok: false, message });
      return { ok: false, error: message };
    }
  }

  async function renderPlaintext(file) {
    const { config, snapshot } = file;
    if (config.url && snapshot?.raw === undefined)
      throw new AppError('此文件需要先刷新远程来源', 409);
    let text;
    if (config.kind === 'mihomo') {
      const base = await profiles.renderPlaintext(
        profiles.forDownload?.(config.profileId) ?? profiles.get(config.profileId),
      );
      if (base.type !== 'text/yaml' || base.filename !== 'clash.yaml')
        throw new AppError('文件需要关联完整的 Clash 配置');
      const inherited = parseTemplate(base.text);
      const template = { ...parseTemplate(snapshot?.raw), ...parseTemplate(config.content) };
      const localNodes = Array.isArray(template.proxies) ? template.proxies : [];
      const importedNames = new Set(inherited.proxies.map(({ name }) => name));
      text = yamlText({
        ...inherited,
        ...template,
        proxies: [
          ...inherited.proxies,
          ...localNodes.filter(({ name }) => !importedNames.has(name)),
        ],
      });
    } else {
      text = [snapshot?.raw, config.content].filter(Boolean).join('\n');
    }
    if (config.legacyPipeline?.length) {
      const output = await compatibility.previewFile({
        type: config.kind === 'mihomo' ? 'mihomoConfig' : 'file',
        source: 'local',
        sourceType: 'local',
        content: text,
        name: config.name,
        process: config.legacyPipeline,
      });
      if (typeof output?.processed !== 'string')
        throw new AppError('兼容服务没有返回文件内容', 502);
      text = output.processed;
    }
    return {
      text,
      filename: config.name,
      type: config.kind === 'mihomo' ? 'text/yaml' : 'text/plain',
    };
  }

  function list() {
    return store.list('file').map(({ id, config, snapshot }) => ({
      id,
      name: config.name,
      kind: config.kind,
      profileId: config.profileId,
      host: config.url && new URL(config.url).hostname,
      path: `/files/${config.token}/${encodeURIComponent(config.name)}${config.ageRecipients ? '.age' : ''}`,
      hasRemote: Boolean(config.url),
      encrypted: Boolean(config.ageRecipients),
      error: snapshot?.error,
      updatedAt: snapshot?.updatedAt,
    }));
  }

  return {
    list,
    renderPlaintext,
    async render(file) {
      return encryptArtifact(await renderPlaintext(file), file.config.ageRecipients);
    },
    refresh,
    create: (body) => store.create('file', validate(body)),
    edit(id, body) {
      const previous = store.get('file', id);
      const config = validate(body, previous);
      return store.edit('file', previous, config, {
        reset: config.url !== previous.config.url || config.kind !== previous.config.kind,
      });
    },
    rotate(id) {
      const file = store.get('file', id);
      return store.edit('file', file, { ...file.config, token: newToken() });
    },
    byToken: (token) => store.list('file').find(({ config }) => config.token === token),
    get: (id) => store.get('file', id),
    validate,
  };
}
