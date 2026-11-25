import { AppError } from '../domain/errors.mjs';
import { parseSubscription } from '../domain/parse-nodes.mjs';
import { yamlText } from '../domain/clash-profile.mjs';

function userinfo(value) {
  if (typeof value !== 'string') return null;
  const meta = {};
  for (const pair of value.split(';')) {
    const [key, number] = pair.trim().split('=');
    if (['upload', 'download', 'total', 'expire'].includes(key) && /^\d+$/.test(number))
      meta[key] = Number(number);
  }
  return Object.keys(meta).length ? meta : null;
}

export function linkIssue(error, stage, fallback = '无法完成此订阅链接的刷新') {
  const message = error instanceof AppError ? error.message : fallback;
  const httpStatus = error.httpStatus ?? Number(message.match(/^上游返回 HTTP (\d{3})/)?.[1]);
  const code =
    error.code ?? (httpStatus ? 'http' : message === '家宽通道未连接' ? 'home-offline' : stage);
  return { code, stage, message, ...(httpStatus && { status: httpStatus }) };
}

function nodeKey(node) {
  const { name, type, server, port, password, uuid, token, username } = node;
  return JSON.stringify([name, type, server, port, password, uuid, token, username]);
}

function parseInput(text) {
  if (/^\s*<(?:!doctype\s+html|html\b|head\b|body\b|\?xml)/i.test(text)) {
    throw Object.assign(new AppError('上游返回网页，请检查订阅地址、登录状态或访问限制', 502), {
      code: 'webpage',
    });
  }
  return parseSubscription(text);
}

export function acquireSubscription({ upstream, compatibility, maxNodes }) {
  async function decode(text) {
    let parsed;
    try {
      parsed = parseInput(text);
    } catch (error) {
      if (!compatibility.enabled || error.code === 'webpage') throw error;
    }

    let recovered = 0;
    const warnings = [];
    if (
      compatibility.enabled &&
      (!parsed || parsed.skipped || (!parsed.nodes.length && !parsed.providers.length))
    ) {
      const rejected = parsed?.rejected?.length
        ? parsed.format.endsWith('uri')
          ? parsed.rejected.join('\n')
          : yamlText({ proxies: parsed.rejected })
        : text;
      try {
        const converted = parseInput(await compatibility.convert(rejected, 'ClashMeta'));
        if (!parsed || (!parsed.nodes.length && !parsed.providers.length)) {
          recovered = converted.nodes.length;
          parsed = {
            ...converted,
            format:
              parsed?.format === 'unknown' ? 'compatibility' : (parsed?.format ?? 'compatibility'),
            skipped: Math.max(converted.skipped, (parsed?.skipped ?? 0) - recovered),
          };
        } else {
          const known = new Set(parsed.nodes.map(nodeKey));
          for (const node of converted.nodes) {
            const key = nodeKey(node);
            if (!known.has(key)) {
              known.add(key);
              parsed.nodes.push(node);
              recovered += 1;
            }
          }
          parsed.skipped = Math.max(0, parsed.skipped - recovered);
        }
      } catch (error) {
        if (!parsed?.nodes.length && !parsed?.providers.length) throw error;
        warnings.push('兼容转换失败，保留原生解析结果');
      }
    }

    if (!parsed) throw new AppError('无法识别上游订阅格式');
    return { ...parsed, recovered, warnings };
  }

  async function readNodes(text, load, base) {
    const result = await decode(text);
    for (const provider of result.providers) {
      let next;
      if (provider?.type === 'inline' && Array.isArray(provider.payload)) {
        next = await decode(yamlText(provider.payload));
      } else if (provider?.type === 'http' && typeof provider.url === 'string' && base && load) {
        try {
          next = await decode((await load(new URL(provider.url, base))).text);
        } catch (error) {
          const providerError = new AppError('上游节点提供者拉取失败', 502);
          throw Object.assign(providerError, {
            code: error.code ?? 'provider',
            httpStatus: error.httpStatus,
          });
        }
        if (!next.nodes.length) throw new AppError('上游节点提供者没有返回可用节点', 502);
      } else {
        result.skipped += 1;
        result.warnings.push('跳过不受支持的节点提供者');
        continue;
      }
      result.nodes.push(...next.nodes);
      result.skipped += next.skipped;
      result.recovered += next.recovered;
      result.warnings.push(...next.warnings);
      if (result.nodes.length > maxNodes) throw new AppError('订阅节点超过 8000 个');
    }
    if (result.nodes.length > maxNodes) throw new AppError('订阅节点超过 8000 个');
    const { nodes, skipped, format, recovered, warnings } = result;
    return { nodes, skipped, format, recovered, warnings: [...new Set(warnings)] };
  }

  async function readLink(input, config, route) {
    const load = (url) => upstream.fetchText(url, { route, userAgent: config.userAgent });
    let response;
    let parsed;
    try {
      response = input.url ? await load(input.url) : { text: input.content };
    } catch (error) {
      return { issue: linkIssue(error, 'fetch') };
    }
    try {
      parsed = await readNodes(response.text, input.url && load, response.url ?? input.url);
    } catch (error) {
      return { issue: linkIssue(error, 'parse', '无法识别订阅内容') };
    }
    if (!parsed.nodes.length) {
      const source = input.url ? '上游' : '本地内容';
      const { format, skipped, warnings } = parsed;
      return {
        issue: {
          code: 'no-nodes',
          stage: 'parse',
          format,
          skipped,
          warnings,
          message: `${source}没有返回可用节点，请检查链接和客户端格式`,
        },
      };
    }
    return { data: { ...parsed, traffic: userinfo(response.headers?.['subscription-userinfo']) } };
  }

  return readLink;
}
