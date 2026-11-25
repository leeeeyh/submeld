import { AppError } from '../domain/errors.mjs';

export function probeRouting({ store, homeProxy, homeOnline }) {
  function offline() {
    const error = new AppError('家宽通道未连接，无法检测此订阅的节点', 503);
    error.code = 'PROBE_HOME_OFFLINE';
    return error;
  }

  function wrap(probe) {
    if (typeof probe !== 'function') return probe;
    return async (node, options = {}) => {
      const source = options.sourceId && store.get('source', options.sourceId);
      if (source?.config.probeRoute !== 'home') return probe(node, options);
      if (!(await homeOnline())) throw offline();
      try {
        return await probe(node, { ...options, upstreamProxy: homeProxy });
      } catch (error) {
        if (!options.signal?.aborted && !(await homeOnline())) throw offline();
        throw error;
      }
    };
  }

  return { wrap };
}
