import { AppError } from '../domain/errors.mjs';

export const EXTRA_TARGETS = [
  ['ClashMeta', 'Mihomo 节点列表'],
  ['Clash', 'Clash 节点列表'],
  ['Surge', 'Surge'],
  ['SurgeMac', 'Surge for macOS'],
  ['QX', 'Quantumult X'],
  ['Loon', 'Loon'],
  ['Stash', 'Stash'],
  ['Shadowrocket', 'Shadowrocket'],
  ['Egern', 'Egern'],
  ['Surfboard', 'Surfboard'],
  ['sing-box', 'sing-box'],
  ['V2Ray', 'V2Ray'],
  ['URI', '节点分享链接（URI）'],
];

export const COMPATIBILITY_MATRIX = {
  inputs: [
    { name: 'Clash / Mihomo', mode: 'native', detail: 'YAML、JSON、HTTP 或内嵌节点提供者' },
    { name: '节点链接', mode: 'native', detail: '纯文本与 Base64 包装，按协议解析' },
    {
      name: 'Surge、Loon、Quantumult X 等客户端格式',
      mode: 'adapter',
      detail: '由已配置的转换服务解析，协议覆盖取决于该服务版本',
    },
  ],
  outputs: [
    { id: 'mihomo', name: 'Clash / Mihomo 完整配置', mode: 'native' },
    { id: 'yaml', name: 'Clash 节点 YAML', mode: 'native' },
    { id: 'json', name: '节点 JSON', mode: 'native' },
    ...EXTRA_TARGETS.map(([id, name]) => ({ id, name, mode: 'adapter' })),
  ],
  rules: ['Clash', 'Surge', 'QX', 'Loon'],
};

export function compatibilityService(base, { token, request = fetch } = {}) {
  const endpoint = base ? new URL(base) : null;
  if (endpoint) {
    if (
      !['http:', 'https:'].includes(endpoint.protocol) ||
      endpoint.username ||
      endpoint.password
    ) {
      throw new AppError('兼容服务地址需要使用不含用户名和密码的 HTTP(S) URL');
    }
    endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, '')}/`;
    endpoint.search = '';
    endpoint.hash = '';
  }

  async function post(path, body) {
    if (!endpoint) throw new AppError('此操作需要连接 Sub-Store 兼容服务', 503);
    try {
      const response = await request(new URL(path, endpoint), {
        method: 'POST',
        redirect: 'error',
        headers: {
          'content-type': 'application/json',
          ...(token && { authorization: `Bearer ${token}` }),
        },
        signal: AbortSignal.timeout(35_000),
        body: JSON.stringify(body),
      });
      const answer = await response.json();
      if (!response.ok || answer?.status !== 'success') throw new Error('Conversion');
      return answer.data;
    } catch {
      throw new AppError('兼容服务未能完成处理，请检查服务或输入格式', 502);
    }
  }

  return {
    enabled: Boolean(endpoint),
    async convert(content, target, type = 'proxy') {
      if (!['proxy', 'rule'].includes(type)) throw new AppError('转换类型无效');
      const result = await post(`api/${type}/parse`, { data: content, client: target });
      const value = result?.par_res;
      if (value == null || value === '') throw new AppError('当前客户端格式没有可导出的内容', 422);
      return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    },
    async process(content, process, target = 'JSON') {
      const result = await post(`api/preview/sub?target=${encodeURIComponent(target)}`, {
        name: 'submeld',
        source: 'local',
        content,
        process,
      });
      return result?.processed ?? [];
    },
    async previewFile(body) {
      return post('api/preview/file', body);
    },
  };
}
