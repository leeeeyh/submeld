import { readFile } from 'node:fs/promises';
import { AppError } from '../domain/errors.mjs';

const FILES = new Map([
  ['/', ['public/index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['public/style.css', 'text/css; charset=utf-8']],
  [
    '/assets/icons.css',
    ['node_modules/@phosphor-icons/web/src/regular/style.css', 'text/css; charset=utf-8'],
  ],
  [
    '/assets/Phosphor.woff2',
    ['node_modules/@phosphor-icons/web/src/regular/Phosphor.woff2', 'font/woff2'],
  ],
  [
    '/assets/geist.woff2',
    ['node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2', 'font/woff2'],
  ],
]);

const root = new URL('../../', import.meta.url);

export async function serveStatic(path, request, response) {
  if (!['GET', 'HEAD'].includes(request.method)) return false;
  const file =
    FILES.get(path) ??
    (/^\/js\/[a-z-]+\.js$/.test(path) ? [`public${path}`, 'text/javascript; charset=utf-8'] : null);
  if (!file) return false;
  try {
    const body = await readFile(new URL(file[0], root));
    response.writeHead(200, { 'content-type': file[1] });
    response.end(request.method === 'HEAD' ? undefined : body);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') throw new AppError('页面不存在', 404);
    throw error;
  }
}
