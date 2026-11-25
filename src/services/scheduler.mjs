const POLL_MS = 30_000;

function due(record) {
  const previous = record.snapshot?.attemptedAt;
  const elapsed = Date.now() - (previous ? Date.parse(previous) : 0);
  return record.config.interval > 0 && elapsed >= record.config.interval * 60_000;
}

export function refreshScheduler({ store, subscriptions, upstream, sync, enabled }) {
  const queued = new Map();
  let batch = null;
  let cycle = null;
  let stopped = false;

  function report(error) {
    if (!stopped) console.error('后台任务失败', error.name);
  }

  async function runQueue() {
    while (!stopped && queued.size) {
      const groups = new Map();
      for (const [id, options] of queued) {
        const ids = groups.get(options) ?? [];
        ids.push(id);
        groups.set(options, ids);
      }
      queued.clear();
      for (const [options, ids] of groups) {
        if (stopped) return;
        await subscriptions.refreshMany(ids, options).catch(report);
      }
    }
  }

  function refreshBatch(ids, options) {
    if (stopped) return null;
    for (const id of ids) {
      if (options?.mode !== 'resume' || !queued.has(id)) queued.set(id, options);
    }
    if (queued.size && !batch) {
      batch = runQueue().finally(() => {
        batch = null;
        if (queued.size) refreshBatch([]);
      });
    }
    return batch;
  }

  function eligibleSources() {
    return store.list('source').filter(({ config }) => config.enabled && config.urls.length);
  }

  function refreshHome() {
    const ids = eligibleSources()
      .filter(({ config }) => config.route === 'home' || config.route === 'auto')
      .map(({ id }) => id);
    return refreshBatch(ids, { mode: 'home' });
  }

  async function scheduleDue() {
    const sources = eligibleSources();
    const needsHome = sources.some(
      ({ config, snapshot }) =>
        config.route !== 'cloud' && (snapshot?.waitingForHome || config.interval),
    );
    const homeOnline = needsHome && (await upstream.homeOnline());
    if (stopped) return;

    const waiting = sources
      .filter(({ config, snapshot }) => config.route !== 'cloud' && snapshot?.waitingForHome)
      .map(({ id }) => id);
    const resumed = new Set(homeOnline ? waiting : []);
    const normal = sources
      .filter((record) => {
        if (resumed.has(record.id) || !due(record)) return false;
        return homeOnline || record.config.route !== 'home' || !record.snapshot?.waitingForHome;
      })
      .map(({ id }) => id);

    if (resumed.size) refreshBatch([...resumed], { mode: 'resume', homeOnline });
    await refreshBatch(normal, { homeOnline: needsHome ? homeOnline : undefined });

    if (stopped) return;
    for (const task of store.list('sync').filter(due)) {
      if (stopped) return;
      await sync.run(task.id);
    }
  }

  function tick() {
    if (stopped) return;
    cycle ??= scheduleDue()
      .catch(report)
      .finally(() => {
        cycle = null;
      });
    return cycle;
  }

  const timer = enabled ? setInterval(tick, POLL_MS) : null;
  timer?.unref();

  return {
    refreshBatch,
    refreshHome,
    tick,
    get batchRunning() {
      return Boolean(batch);
    },
    stop() {
      stopped = true;
      queued.clear();
      clearInterval(timer);
    },
  };
}
