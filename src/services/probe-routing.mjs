import { AppError } from '../domain/errors.mjs';

export function probeRouting({ store, homeProxy, homeOnline, concurrency = 2 }) {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 8)
    throw new AppError('节点检测并发必须是 1 到 8 的整数');
  let active = 0;
  const waiting = [];

  function acquire(signal) {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const entry = {
        grant() {
          signal?.removeEventListener('abort', abort);
          active++;
          resolve();
        },
      };
      const abort = () => {
        const position = waiting.indexOf(entry);
        if (position >= 0) waiting.splice(position, 1);
        reject(signal.reason);
      };
      if (active < concurrency) entry.grant();
      else {
        waiting.push(entry);
        signal?.addEventListener('abort', abort, { once: true });
      }
    });
  }

  function offline() {
    const error = new AppError('家宽通道未连接，无法检测此订阅的节点', 503);
    error.code = 'PROBE_HOME_OFFLINE';
    return error;
  }

  function wrap(probe) {
    if (typeof probe !== 'function') return probe;
    return async (node, options = {}) => {
      await acquire(options.signal);
      try {
        options.signal?.throwIfAborted();
        const source = options.sourceId && store.get('source', options.sourceId);
        if (source?.config.probeRoute !== 'home') return await probe(node, options);
        if (!(await homeOnline())) throw offline();
        try {
          return await probe(node, { ...options, upstreamProxy: homeProxy });
        } catch (error) {
          if (!options.signal?.aborted && !(await homeOnline())) throw offline();
          throw error;
        }
      } finally {
        active--;
        waiting.shift()?.grant();
      }
    };
  }

  return { wrap };
}
