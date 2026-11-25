import { request } from './api.js';
import {
  countryKey,
  countryLabel,
  hasPlayback,
  mountNodeTagDialog,
  nodeTagDialogMarkup,
  nodeTagsMarkup,
  STREAMING_SERVICES,
} from './node-tags.js';
import { emptyState, escape, heading, icon, status, timestamp } from './views.js';

const PAGE_SIZE = 100;
const IPPURE_RESULT_LIFETIME_MS = 15 * 60 * 1000;
const ROW_STATES = {
  unchecked: ['未检测', 'neutral'],
  queued: ['等待检测', 'neutral'],
  running: ['检测中', 'working'],
  success: ['已测通', 'positive'],
  failed: ['失败', 'warning'],
  unsupported: ['暂不支持', 'neutral'],
  cancelled: ['已取消', 'neutral'],
};
const JOB_STATES = { running: '检测进行中', completed: '检测完成', cancelled: '检测已取消' };

export function nodeStatusPage() {
  return `${heading('节点状态', '查看已缓存节点的入口、实际出口、流媒体记录和标签。')}
    <section class="panel" id="node-status-page">
      <div class="node-status-controls">
        <div class="node-status-filters">
          <label>订阅<select name="source" aria-label="订阅"><option value="all">全部订阅</option></select></label>
          <label>协议<select name="protocol" aria-label="协议"><option value="all">全部协议</option></select></label>
          <label>检测状态<select name="status" aria-label="检测状态"><option value="all">全部状态</option>
            ${Object.entries(ROW_STATES)
              .map(([key, [name]]) => `<option value="${key}">${name}</option>`)
              .join('')}
          </select></label>
          <label>搜索<input type="search" name="search" placeholder="节点名、IP、地区或标签"></label>
          <label>手动标签<select name="tag"><option value="all">全部标签</option></select></label>
          <label>最高倍率<input type="number" name="multiplier" step="any" min="0" placeholder="不限，例如 1"></label>
          <label>已确认播放<select name="playback"><option value="all">不限</option><option value="any">至少一项已确认</option>
            ${Object.entries(STREAMING_SERVICES).map(([key, label]) => `<option value="${key}">${label}</option>`).join('')}
          </select></label>
          <label>出口国家 / 地区<select name="country"><option value="all">全部国家 / 地区</option></select></label>
        </div>
        <div class="actions">
          <button type="button" class="button primary" data-node-action="start" disabled>${icon('pulse')}<span>检测全部</span></button>
          <button type="button" class="button" data-node-action="cancel" hidden>${icon('stop')} 停止检测</button>
          <button type="button" class="button" data-node-action="media" aria-haspopup="dialog" disabled>${icon('play')}<span>检测流媒体连通性</span></button>
          <button type="button" class="button" data-node-action="media-cancel" hidden>${icon('stop')} 停止流媒体检测</button>
          <button type="button" class="button" data-node-action="edit-selected" aria-haspopup="dialog" disabled><span>编辑选中标签</span></button>
        </div>
        <small data-node-hint>检测时，ipify 会看到探测请求的出口地址。归属地和坐标为估算值。</small>
        <small data-node-quality-hint hidden>单独查询时，IPPure 会看到该次连接的出口地址。风险评分越低越好。</small>
        <small data-node-media-hint>选择节点后可检测流媒体连通性。点击服务标签可查看检测详情或确认实际播放。</small>
        <p class="form-error" data-node-error role="alert" hidden></p>
      </div>
      <div data-node-job></div>
      <p class="sr-only" data-node-quality-announcement role="status"></p>
      <p class="sr-only" data-node-tags-announcement role="status"></p>
      <div data-node-results><div class="node-status-loading" role="status">正在读取已缓存的节点…</div></div>
      ${nodeTagDialogMarkup()}
    </section>`;
}

function endpoint({ host, port }) {
  if (!host) return '—';
  if (port == null) return host;
  const label = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `${label}:${port}`;
}

function locationDetails(row) {
  const country = row.country || countryLabel(row);
  const fields = [country, row.region, row.city].filter(Boolean);
  const place = [...new Set(fields)].join(' · ');
  const fine = !row.country && country ? ['上次出口地区'] : [];
  if (row.postalCode) fine.push(`邮编 ${row.postalCode}`);
  if (Number.isFinite(row.latitude) && Number.isFinite(row.longitude)) {
    const point = [row.latitude, row.longitude].map((value) => value.toFixed(2)).join(', ');
    fine.push(`约 ${point}`);
  }
  if (Number.isFinite(row.accuracyRadius)) fine.push(`半径 ${row.accuracyRadius} km`);
  return `${escape(place || '—')}${fine.length ? `<small>${escape(fine.join(' · '))}</small>` : ''}`;
}

function networkDetails({ asn, organization }) {
  const number = asn == null || asn === '' ? '' : `AS${String(asn).replace(/^AS/i, '')}`;
  return `${escape(number || organization || '—')}${number && organization ? `<small>${escape(organization)}</small>` : ''}`;
}

function describeJob(job, streaming = false) {
  if (!job) return '';
  const { completed, total } = job;
  const label = streaming ? '流媒体' : '出口 IP';
  const services = streaming ? job.services?.map((key) => STREAMING_SERVICES[key]).filter(Boolean) : [];
  return `<section class="node-status-job" aria-label="${label}检测任务">
    <div class="node-status-job-summary"><strong>${label} ${escape(JOB_STATES[job.status] || '检测任务')}</strong>
      ${services?.length ? `<span>${escape(services.join(' · '))}</span>` : ''}
      <span>${escape(completed)} / ${escape(total)} · 成功 ${escape(job.ok)} · 失败 ${escape(job.failed)}</span>
      ${job.finishedAt ? `<time datetime="${escape(job.finishedAt)}">${escape(timestamp(job.finishedAt))}</time>` : ''}
    </div>
    <progress max="${escape(total || 1)}" value="${escape(completed)}" aria-label="${label}检测进度"></progress>
  </section>`;
}

function canonicalIp(ip) {
  if (!ip?.includes(':')) return ip;
  try {
    return new URL(`http://[${ip}]`).hostname;
  } catch {
    return ip;
  }
}

function qualityReadout(row, result) {
  const differentExit = Boolean(row.exitIp && canonicalIp(row.exitIp) !== canonicalIp(result.ip));
  const score = Number.isFinite(result.fraudScore)
    ? `风险分 ${result.fraudScore} / 100`
    : result.ip.includes(':')
      ? 'IPv6 暂无评分'
      : '暂无评分';
  const residential =
    result.isResidential === true ? '是' : result.isResidential === false ? '否' : '未知';
  const origin =
    result.isBroadcast === true
      ? '广播 IP'
      : result.isBroadcast === false
        ? '原生 IP'
        : '归属类型未知';
  return `<div class="node-ippure-readout">
    <small>IPPure 出口 <code>${escape(result.ip)}</code></small>
    ${differentExit ? '<small class="node-ippure-warning">与批量检测的出口不同</small>' : ''}
    <small><strong>${escape(score)}</strong></small>
    <small>家宽 ${residential} · ${origin}</small>
    ${result.checkedAt ? `<small><time datetime="${escape(result.checkedAt)}">${escape(timestamp(result.checkedAt))}</time></small>` : ''}
  </div>`;
}

function qualityControl(row, { available, pending, entries }) {
  if (!available || !row.supported) return '';
  const entry = entries.get(row.id);
  const querying = pending === row.id;
  return `<div class="node-ippure-control">
    <button type="button" class="button compact node-ippure-button" data-node-action="ippure" data-node-id="${escape(row.id)}"
      aria-label="${querying ? '正在查询纯净度' : '查纯净度'} ${escape(row.name)}"${pending ? ' aria-disabled="true"' : ''}>
      ${querying ? '查询中…' : '查纯净度'}
    </button>
    ${entry?.error ? `<small class="node-ippure-warning">${escape(entry.error)}</small>` : ''}
    ${entry?.result ? qualityReadout(row, entry.result) : ''}
  </div>`;
}

function rowMarkup(row, selected, quality) {
  const state = ROW_STATES[row.status] || ROW_STATES.unchecked;
  return `<tr role="row">
    <td role="cell" class="node-status-checkbox"><input type="checkbox" value="${escape(row.id)}" data-node-row aria-label="选择 ${escape(row.name)}"${selected.has(row.id) ? ' checked' : ''}></td>
    <td role="cell" class="node-status-identity"><strong>${escape(row.name)}</strong><small>${escape([row.sourceName, row.type].filter(Boolean).join(' · '))}</small></td>
    <td role="cell" class="node-status-tags" data-label="标签">${nodeTagsMarkup(row)}</td>
    <td role="cell" data-label="入口"><code>${escape(endpoint(row))}</code></td>
    <td role="cell" data-label="状态">${status(...state)}${row.error ? `<small>${escape(row.error)}</small>` : ''}</td>
    <td role="cell" data-label="延迟">${Number.isFinite(row.latencyMs) ? `${escape(row.latencyMs)} ms` : '—'}</td>
    <td role="cell" data-label="出口 IP"><code>${escape(row.exitIp || '—')}</code>${qualityControl(row, quality)}</td>
    <td role="cell" data-label="归属地（估算）">${locationDetails(row)}</td>
    <td role="cell" data-label="ASN">${networkDetails(row)}</td>
    <td role="cell" data-label="最近检测">${row.checkedAt ? `<time datetime="${escape(row.checkedAt)}">${escape(timestamp(row.checkedAt))}</time>` : '—'}</td>
  </tr>`;
}

function tableMarkup(rows, { selected, page, pageCount, total, filteredCount, hasDbIp, quality }) {
  return `<div class="node-status-results-summary">
    <label><input type="checkbox" data-node-select-all>全选本页</label>
    <span>显示 ${escape(filteredCount)} / ${escape(total)} 个节点</span>
    ${selected.size ? `<span>已选择 ${selected.size} 个节点</span>` : ''}
    ${hasDbIp ? '<a class="node-status-credit" href="https://db-ip.com" target="_blank" rel="noopener noreferrer">IP 地理信息（DB-IP）</a>' : ''}
  </div>
  <div class="table-wrap node-status-table-wrap" tabindex="0" role="region" aria-label="节点检测结果">
    <table class="node-status-table" role="table" aria-label="节点状态">
      <thead><tr role="row">
        <th scope="col" class="node-status-checkbox"><span class="sr-only">选择节点</span></th>
        <th scope="col">节点 / 协议</th><th scope="col" class="node-status-tags">标签</th><th scope="col">入口</th><th scope="col">状态</th><th scope="col">延迟</th>
        <th scope="col">${quality.available ? '出口 IP / IPPure' : '出口 IP'}</th><th scope="col">归属地（估算）</th><th scope="col">ASN</th><th scope="col">最近检测</th>
      </tr></thead>
      <tbody>${rows.map((row) => rowMarkup(row, selected, quality)).join('')}</tbody>
    </table>
  </div>
  ${
    pageCount > 1
      ? `<div class="node-status-pagination"><button type="button" class="button compact" data-node-action="previous"${page ? '' : ' disabled'}>上一页</button>
    <span>第 ${page + 1} / ${pageCount} 页</span>
    <button type="button" class="button compact" data-node-action="next"${page + 1 < pageCount ? '' : ' disabled'}>下一页</button></div>`
      : ''
  }`;
}

function updateOptions(select, choices) {
  if (
    choices.length === select.options.length &&
    choices.every(
      ([label, key], i) => select.options[i].text === label && select.options[i].value === key,
    )
  )
    return;
  const value = select.value;
  select.replaceChildren(...choices.map(([label, key]) => new Option(label, key)));
  if (choices.some(([, key]) => key === value)) select.value = value;
}

function matchesSearch(row, words) {
  if (!words.length) return true;
  const text = [
    row.name,
    row.type,
    row.sourceName,
    endpoint(row),
    row.exitIp,
    row.country || countryLabel(row),
    row.region,
    row.city,
    row.postalCode,
    row.asn,
    row.organization,
    row.attributes?.countryCode,
    ...(row.attributes?.tags || []),
  ]
    .filter(Boolean)
    .join(' ')
    .toLocaleLowerCase();
  return words.every((word) => text.includes(word));
}

function focusControl(container, control) {
  if (control?.isConnected) {
    control.focus({ preventScroll: true });
    return;
  }
  if (!control?.dataset.nodeAction) return;
  const { nodeAction, nodeId, service } = control.dataset;
  const action = `[data-node-action="${CSS.escape(nodeAction)}"]`;
  const row = nodeId ? `[data-node-id="${CSS.escape(nodeId)}"]` : '';
  const stream = service ? `[data-service="${CSS.escape(service)}"]` : '';
  container.querySelector(action + row + stream)?.focus({ preventScroll: true });
}

export function mountNodeStatus(container) {
  const source = container.querySelector('[name="source"]');
  const protocol = container.querySelector('[name="protocol"]');
  const stateFilter = container.querySelector('[name="status"]');
  const search = container.querySelector('[name="search"]');
  const tag = container.querySelector('[name="tag"]');
  const multiplier = container.querySelector('[name="multiplier"]');
  const playback = container.querySelector('[name="playback"]');
  const country = container.querySelector('[name="country"]');
  const start = container.querySelector('[data-node-action="start"]');
  const cancel = container.querySelector('[data-node-action="cancel"]');
  const mediaStart = container.querySelector('[data-node-action="media"]');
  const mediaCancel = container.querySelector('[data-node-action="media-cancel"]');
  const editSelected = container.querySelector('[data-node-action="edit-selected"]');
  const hint = container.querySelector('[data-node-hint]');
  const qualityHint = container.querySelector('[data-node-quality-hint]');
  const mediaHint = container.querySelector('[data-node-media-hint]');
  const qualityAnnouncement = container.querySelector('[data-node-quality-announcement]');
  const tagsAnnouncement = container.querySelector('[data-node-tags-announcement]');
  const error = container.querySelector('[data-node-error]');
  const jobView = container.querySelector('[data-node-job]');
  const results = container.querySelector('[data-node-results]');
  const selected = new Set();
  const qualityEntries = new Map();
  const tagDialog = mountNodeTagDialog(container.querySelector('[data-node-tag-dialog]'), {
    onClose: (control) => focusControl(container, control),
    onSaved: async (mode, result) => {
      if (!active()) return;
      if (mode === 'media' && data) {
        data.mediaJob = result.job;
        renderJob();
      }
      tagsAnnouncement.textContent =
        mode === 'media' ? '已开始流媒体检测' : mode === 'playback' ? '已保存播放记录' : '已保存手动标签';
      await refresh();
    },
  });
  const pending = new Set();
  let data;
  let page = 0;
  let visible = [];
  let timer;
  let requestVersion = 0;
  let qualityPending = null;
  let readError = '';
  let actionError = '';
  const active = () => container.isConnected && location.hash === '#node-status';
  const selectedRows = () => (data?.rows || []).filter(({ id }) => selected.has(id));
  const selectedSupported = () => selectedRows().filter(({ supported }) => supported);

  function renderError() {
    const message = actionError || readError;
    error.hidden = !message;
    error.textContent = message || '';
  }

  function renderRows() {
    if (!data) return;
    const now = Date.now();
    for (const [id, entry] of qualityEntries) {
      if (entry.expiresAt <= now) qualityEntries.delete(id);
    }
    const words = search.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const maxMultiplier = multiplier.valueAsNumber;
    const filtered = data.rows.filter(
      (row) =>
        (protocol.value === 'all' || row.type === protocol.value) &&
        (stateFilter.value === 'all' || row.status === stateFilter.value) &&
        (tag.value === 'all' || row.attributes?.tags?.includes(tag.value.slice(4))) &&
        (!Number.isFinite(maxMultiplier) || maxMultiplier < 0 ||
          (Number.isFinite(row.attributes?.multiplier) && row.attributes.multiplier <= maxMultiplier)) &&
        (playback.value === 'all' || hasPlayback(row, playback.value)) &&
        (country.value === 'all' || countryKey(row) === country.value) &&
        matchesSearch(row, words),
    );
    const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    page = Math.min(page, pageCount - 1);
    visible = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    const tableScroll = results.querySelector('.node-status-table-wrap');
    const scroll = tableScroll && { top: tableScroll.scrollTop, left: tableScroll.scrollLeft };
    const focused = document.activeElement;
    const rowId =
      results.contains(focused) && focused.matches('[data-node-row]') ? focused.value : null;
    const allFocused = results.contains(focused) && focused.matches('[data-node-select-all]');
    results.innerHTML = filtered.length
      ? tableMarkup(visible, {
          selected,
          page,
          pageCount,
          total: data.rows.length,
          filteredCount: filtered.length,
          hasDbIp: visible.some(({ locationProvider }) => locationProvider === 'db-ip'),
          quality: {
            available: data.ipPureAvailable,
            pending: qualityPending,
            entries: qualityEntries,
          },
        })
      : emptyState(
          'pulse',
          data.rows.length ? '暂无符合条件的节点' : '暂无已缓存的节点',
          data.rows.length ? '调整搜索词或筛选条件。' : '刷新订阅后，节点会出现在这里。',
        );
    const currentScroll = results.querySelector('.node-status-table-wrap');
    if (scroll && currentScroll) currentScroll.scrollTo(scroll);
    const all = results.querySelector('[data-node-select-all]');
    if (all) {
      all.disabled = !visible.length;
      all.checked = Boolean(visible.length) && visible.every(({ id }) => selected.has(id));
      all.indeterminate = !all.checked && visible.some(({ id }) => selected.has(id));
    }
    if (allFocused) all?.focus({ preventScroll: true });
    else if (rowId != null)
      results
        .querySelector(`[data-node-row][value="${CSS.escape(rowId)}"]`)
        ?.focus({ preventScroll: true });
    else if (focused && !focused.isConnected) focusControl(results, focused);
  }

  function renderJob() {
    const job = data?.job;
    const running = job?.status === 'running';
    const mediaJob = data?.mediaJob;
    const mediaRunning = mediaJob?.status === 'running';
    const mediaCount = selectedSupported().length;
    const count = selected.size ? mediaCount : data?.rows.filter(({ supported }) => supported).length;
    const busy = running || mediaRunning || pending.size > 0;
    start.disabled = !data?.available || !count || busy;
    const scope = selected.size ? '检测选中' : source.value === 'all' ? '检测全部' : '检测此订阅';
    start.querySelector('span').textContent = count ? `${scope} (${count})` : scope;
    cancel.hidden = !running;
    cancel.disabled = pending.has('exit');
    mediaStart.disabled = !data?.mediaAvailable || !mediaCount || busy;
    mediaStart.querySelector('span').textContent = mediaCount
      ? `检测流媒体连通性 (${mediaCount})`
      : '检测流媒体连通性';
    mediaCancel.hidden = !mediaRunning;
    mediaCancel.disabled = pending.has('media');
    editSelected.disabled = !selected.size;
    editSelected.querySelector('span').textContent = selected.size
      ? `编辑选中标签 (${selected.size})`
      : '编辑选中标签';
    hint.textContent =
      !data || data.available
        ? '检测时，ipify 会看到探测请求的出口地址。归属地和坐标只提供大致位置。'
        : '配置本地 Mihomo 引擎后可检测出口，已缓存的节点仍可查看。';
    qualityHint.hidden = !data?.ipPureAvailable;
    mediaHint.textContent =
      data && !data.mediaAvailable
        ? '配置本地 Mihomo 引擎后可检测流媒体连通性。点击服务标签可记录实际播放。'
        : '选择节点后可检测流媒体连通性。点击服务标签可查看检测详情或确认实际播放。';
    jobView.innerHTML = describeJob(job) + describeJob(mediaJob, true);
  }

  async function refresh() {
    window.clearTimeout(timer);
    if (!active()) return;
    const version = ++requestVersion;
    const scope = source.value;
    try {
      const value = await request(
        `/api/advanced/node-status?sourceId=${encodeURIComponent(scope)}`,
      );
      if (!active() || version !== requestVersion) return;
      readError = '';
      renderError();
      data = value;
      const identifiers = new Set(data.rows.map(({ id }) => id));
      for (const id of selected) if (!identifiers.has(id)) selected.delete(id);
      updateOptions(source, [
        ['全部订阅', 'all'],
        ...data.sources.map(({ id, name, count }) => [`${name} · ${count} 个节点`, id]),
      ]);
      const protocols = [...new Set(data.rows.map(({ type }) => type).filter(Boolean))].sort();
      updateOptions(protocol, [['全部协议', 'all'], ...protocols.map((type) => [type, type])]);
      const tags = [...new Set(data.rows.flatMap((row) => row.attributes?.tags || []))].sort((a, b) =>
        a.localeCompare(b, 'zh-CN'),
      );
      updateOptions(tag, [['全部标签', 'all'], ...tags.map((name) => [name, `tag:${name}`])]);
      const countries = new Map();
      for (const row of data.rows) {
        const key = countryKey(row);
        if (key) countries.set(key, countryLabel(row));
      }
      updateOptions(country, [
        ['全部国家 / 地区', 'all'],
        ...[...countries.entries()]
          .map(([key, name]) => [name, key])
          .sort(([a], [b]) => a.localeCompare(b, 'zh-CN')),
      ]);
      renderRows();
      renderJob();
    } catch (failure) {
      if (!active() || version !== requestVersion) return;
      readError = failure.message;
      renderError();
      if (!data) results.innerHTML = emptyState('warning', '读取节点状态失败', '页面会自动重试。');
    } finally {
      if (active() && version === requestVersion) {
        const running = data?.job?.status === 'running' || data?.mediaJob?.status === 'running';
        timer = window.setTimeout(refresh, running ? 1100 : 15_000);
      }
    }
  }

  async function run(command) {
    const channel = command === 'media-cancel' ? 'media' : 'exit';
    if (pending.has(channel)) return;
    pending.add(channel);
    actionError = '';
    renderError();
    renderJob();
    try {
      const suffix = command === 'start' ? '' : `/${command}`;
      const job = channel === 'media' ? data.mediaJob : data.job;
      const body = command === 'start' ? { sourceId: source.value } : { id: job.id };
      if (command === 'start' && selected.size) body.nodeIds = selectedSupported().map(({ id }) => id);
      await request(`/api/advanced/node-status${suffix}`, {
        method: 'POST',
        body,
      });
      await refresh();
    } catch (failure) {
      if (active()) {
        actionError = failure.message;
        renderError();
      }
    } finally {
      pending.delete(channel);
      if (active()) renderJob();
    }
  }

  async function queryQuality(nodeId) {
    const row = data?.rows.find(({ id, supported }) => id === nodeId && supported);
    if (!row || qualityPending || !data.ipPureAvailable) return;
    qualityPending = nodeId;
    qualityEntries.delete(nodeId);
    qualityAnnouncement.textContent = `正在查询 ${row.name} 的 IPPure 结果`;
    renderRows();
    try {
      const result = await request('/api/advanced/node-status/ippure', {
        method: 'POST',
        body: { nodeId },
      });
      if (active()) {
        qualityEntries.set(nodeId, { result, expiresAt: Date.now() + IPPURE_RESULT_LIFETIME_MS });
        qualityAnnouncement.textContent = `${row.name} 的 IPPure 查询已完成`;
      }
    } catch (failure) {
      if (active()) {
        const message =
          failure.status === 429 ? 'IPPure 查询频率受限，请稍后重试。' : failure.message;
        qualityEntries.set(nodeId, {
          error: message,
          expiresAt: Date.now() + IPPURE_RESULT_LIFETIME_MS,
        });
        qualityAnnouncement.textContent = `${row.name}，${message}`;
      }
    } finally {
      qualityPending = null;
      if (active()) renderRows();
    }
  }

  container.addEventListener('input', (event) => {
    if (event.target !== search && event.target !== multiplier) return;
    page = 0;
    renderRows();
  });

  container.addEventListener('change', ({ target }) => {
    if (target === source) {
      page = 0;
      selected.clear();
      data = null;
      results.innerHTML =
        '<div class="node-status-loading" role="status">正在读取已缓存的节点…</div>';
      readError = '';
      actionError = '';
      renderError();
      renderJob();
      void refresh();
      return;
    }
    if ([protocol, stateFilter, tag, playback, country].includes(target)) page = 0;
    else if (target.matches('[data-node-select-all]')) {
      for (const { id } of visible) {
        if (target.checked) selected.add(id);
        else selected.delete(id);
      }
    } else if (target.matches('[data-node-row]')) {
      if (target.checked) selected.add(target.value);
      else selected.delete(target.value);
    } else return;
    renderRows();
    renderJob();
  });

  container.addEventListener('click', (event) => {
    const control = event.target.closest('[data-node-action]');
    if (!control || control.disabled || control.getAttribute('aria-disabled') === 'true') return;
    const { nodeAction } = control.dataset;
    if (nodeAction === 'ippure') {
      void queryQuality(control.dataset.nodeId);
      return;
    }
    if (['start', 'cancel', 'media-cancel'].includes(nodeAction)) {
      void run(nodeAction);
      return;
    }
    if (['playback', 'edit-tags', 'edit-selected', 'media'].includes(nodeAction)) {
      const { nodeId, service } = control.dataset;
      const rows = nodeId
        ? data.rows.filter(({ id }) => id === nodeId)
        : nodeAction === 'media' ? selectedSupported() : selectedRows();
      tagDialog.open({ mode: nodeAction, rows, service, trigger: control });
      return;
    }
    page += nodeAction === 'previous' ? -1 : 1;
    renderRows();
    results.querySelector('.node-status-table-wrap')?.scrollTo(0, 0);
  });

  void refresh();
  return () => window.clearTimeout(timer);
}
