import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { chmod, lstat, mkdir, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { json } from './responses.mjs';

const DOWNLOAD = /^\/(?:share|sub|files)\/[a-zA-Z0-9_-]{43}\/[^/]+$/;

export function createDownloadServer(app) {
  return createServer((request, response) => {
    let path;
    try {
      path = new URL(request.url, 'http://submeld.local').pathname;
    } catch {
      return json(response, { error: '页面不存在' }, 404);
    }
    if (!['GET', 'HEAD'].includes(request.method) || !DOWNLOAD.test(path)) {
      response.setHeader('cache-control', 'no-store');
      return json(response, { error: '页面不存在' }, 404);
    }
    app.emit('request', request, response);
  });
}

function socketActive(path) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', (error) => {
      if (['ECONNREFUSED', 'ENOENT'].includes(error.code)) resolve(false);
      else reject(error);
    });
    socket.setTimeout(1000, () => {
      socket.destroy();
      reject(new Error('Download socket did not respond'));
    });
  });
}

export async function listenDownloadSocket(server, path) {
  await mkdir(dirname(path), { recursive: true, mode: 0o750 });
  const previous = await lstat(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (previous) {
    if (!previous.isSocket() || (await socketActive(path))) {
      throw new Error('Download socket path is already in use');
    }
    await unlink(path);
  }
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, resolve);
  });
  await chmod(path, 0o660);
}
