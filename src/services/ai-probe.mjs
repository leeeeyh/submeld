import { request } from 'node:https';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { AI_SERVICES } from '../domain/node-ai.mjs';

export function classifyAiResponse(code, contentType, body) {
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    return 'unknown';
  }
  if (!/^application\/json\b/i.test(contentType)) return 'unknown';
  const missingCredentials =
    payload?.error?.status === 'UNAUTHENTICATED' ||
    /unregistered callers|missing.*(?:api.key|authentication)/i.test(payload?.error?.message || '');
  if (code === 200 || (code === 401 && payload?.error) || (code === 403 && missingCredentials)) {
    return 'reachable';
  }
  return code === 403 ? 'restricted' : 'unknown';
}

// Fixed public endpoints only. Response bodies are discarded after classification.
export async function checkAiHttp(proxyUrl, service, signal) {
  const target = AI_SERVICES.find(({ id }) => id === service);
  if (!target) throw new Error('未知 AI 服务');
  const agent = new SocksProxyAgent(proxyUrl);
  try {
    return await new Promise((resolve, reject) => {
      const req = request(target.url, { agent, signal, method: 'GET' }, (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > 65536) res.destroy(new Error('响应超出检测限制'));
          else chunks.push(chunk);
        });
        res.on('error', reject);
        res.on('end', () =>
          resolve({
            status: classifyAiResponse(
              res.statusCode,
              res.headers['content-type'] || '',
              Buffer.concat(chunks).toString('utf8'),
            ),
            detail: `API HTTP ${res.statusCode}；未验证账号权限、网页访问或流式输出`,
          }),
        );
      });
      req.on('error', reject);
      req.end();
    });
  } finally {
    agent.destroy();
  }
}
