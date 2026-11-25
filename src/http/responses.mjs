import { AppError } from '../domain/errors.mjs';

export async function jsonBody(request, limit = 2_100_000) {
  if (!request.headers['content-type']?.toLowerCase().startsWith('application/json')) {
    throw new AppError('请求需要使用 JSON', 415);
  }
  if (Number(request.headers['content-length']) > limit) throw new AppError('请求内容过大', 413);
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > limit) throw new AppError('请求内容过大', 413);
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (body && typeof body === 'object') return body;
  } catch {
    // Responses never echo the original request.
  }
  throw new AppError('请求内容不是有效的 JSON');
}

export function json(response, body, status = 200) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

export function artifact(response, result, method) {
  const traffic =
    result.traffic &&
    Object.entries(result.traffic)
      .map(([key, value]) => `${key}=${value}`)
      .join('; ');
  response.writeHead(200, {
    'content-type': `${result.type}; charset=utf-8`,
    'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(result.filename).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)}`,
    ...(traffic && { 'subscription-userinfo': traffic }),
  });
  response.end(method === 'HEAD' ? undefined : result.text);
}
