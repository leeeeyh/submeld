import { request } from './api.js';
import {
  countryKey,
  countryLabel,
  hasPlayback,
  manualTagsMarkup,
  mountNodeTagDialog,
  NODE_MEDIA_SERVICES,
  nodeTagDialogMarkup,
  stabilityMarkup,
  streamingMarkup,
} from './node-tags.js';
import { utcOffsetLabel } from './utc-offset.js';
import { emptyState, escape, heading, icon, status, timestamp } from './views.js';

const PAGE_SIZE = 100;
const IPPURE_RESULT_LIFETIME_MS = 15 * 60 * 1000;
const ROW_STATES = {
  unchecked: ['未检测', 'neutral'],
  queued: ['等待检测', 'neutral'],
  running: ['检测中', 'working'],
  success: ['已测通', 'positive'],
  failed: ['失败', 'warning'],
  unavailable: ['通道不可用', 'warning'],
  unsupported: ['暂不支持', 'neutral'],
  cancelled: ['已取消', 'neutral'],
};
const JOB_STATES = {
  queued: '等待中',
  running: '进行中',
  completed: '已完成',
  cancelled: '已取消',
  limited: '受供应商频率限制',
  unavailable: '未启用',
  skipped: '已跳过',
  failed: '失败',
};
const STAGE_NAMES = { exit: '出口 IP', media: 'AI HTTP / 流媒体 TLS', quality: 'IPPure' };
const AI_SERVICES = { openai: 'OpenAI API', claude: 'Claude API', gemini: 'Gemini API' };
const NODE_COLUMNS = [
  ['source', '订阅名'],
  ['name', '节点名'],
  ['connectivity', '连通性'],
  ['ip', 'IP'],
  ['location', '归属地'],
  ['protocol', '协议'],
  ['timezone', '时区'],
  ['purity', '纯净度 / 风险分'],
  ['multiplier', '倍率'],
  ['residential', '住宅 IP'],
  ['origin', '原生 / 广播'],
  ...Object.entries(AI_SERVICES),
  ...Object.entries(NODE_MEDIA_SERVICES),
  ['latency', '延迟'],
  ['stability', '近期成功率'],
  ['asn', 'ASN'],
  ['organization', '网络组织'],
  ['tags', '手动标签'],
  ['endpoint', '入口'],
  ['checked', '上次出口检测'],
  ['quality-ip', 'IPPure 出口 IP'],
  ['quality-checked', 'IPPure 查询时间'],
];

const OVERVIEW = ['name', 'source', 'connectivity', 'location', 'latency', 'stability', 'checked'];
const EXTRA_COLUMNS = NODE_COLUMNS.filter(([key]) => !OVERVIEW.includes(key));
const COLUMN_LABELS = Object.fromEntries(NODE_COLUMNS);

export function nodeStatusPage() {
  return `${heading('节点状态', '查看已缓存节点的入口、实际出口、流媒体记录和标签。')}
    <section class="panel" id="node-status-page">
      <div class="node-status-controls">
        <div class="node-view-switch" role="group" aria-label="节点视图">
          <button type="button" data-view="overview" aria-pressed="true">节点列表</button>
          <button type="button" data-view="ai" aria-pressed="false">AI 选线</button>
        </div>
        <div class="node-status-filters">
          <label>订阅<select name="source" aria-label="订阅"><option value="all">全部订阅</option></select></label>
          <label>协议<select name="protocol" aria-label="协议"><option value="all">全部协议</option></select></label>
          <label>检测状态<select name="status" aria-label="检测状态"><option value="all">全部状态</option>
            ${Object.entries(ROW_STATES)
              .map(([key, [name]]) => `<option value="${key}">${name}</option>`)
              .join('')}
          </select></label>
          <label>搜索<input type="search" name="search" placeholder="节点名、IP、地区、时区或标签"></label>
        </div>
        <details class="node-extra-filters"><summary>更多筛选</summary><div class="node-status-filters">
          <label>手动标签<select name="tag"><option value="all">全部标签</option></select></label>
          <label>最高倍率<input type="number" name="multiplier" step="any" min="0" placeholder="不限，例如 1"></label>
          <label>已确认播放<select name="playback"><option value="all">不限</option><option value="any">至少一项已确认</option>
            ${Object.entries(NODE_MEDIA_SERVICES)
              .map(([key, label]) => `<option value="${key}">${label}</option>`)
              .join('')}
          </select></label>
          <label>出口国家 / 地区<select name="country"><option value="all">全部国家 / 地区</option></select></label>
        </div>
        </details>
        <div class="actions">
          <button type="button" class="button primary" data-node-action="start" disabled>${icon('arrows-clockwise')}<span>更新全部</span></button>
          <button type="button" class="button" data-node-action="filtered" hidden></button>
          <button type="button" class="button" data-node-action="all" hidden></button>
          <button type="button" class="button" data-node-action="cancel" hidden>${icon('stop')} 停止更新</button>
          <button type="button" class="button" data-node-action="edit-selected" aria-haspopup="dialog" disabled><span>编辑选中标签</span></button>
        </div>
        <small data-node-hint>更新先检测连通性并读取出口 IP。</small>
        <small data-node-quality-hint hidden>单独查询时，IPPure 会看到该次连接的出口地址。风险评分越低越好。</small>
        <p class="form-error" data-node-error role="alert" hidden></p>
      </div>
      <div data-node-job></div>
      <section class="node-ai-panel" data-node-ai hidden>
        <label>AI 服务<select name="ai-service">${Object.entries(AI_SERVICES)
          .map(([id, label]) => `<option value="${id}">${label}</option>`)
          .join('')}</select></label>
        <p data-ai-summary></p>
        <small>依据最近 24 小时的 API 响应排序。少于 3 次的结果标记为观察中。主备偏好在配置重新发布后生效。 <a href="#profiles">导出配置</a></small>
      </section>
      <details class="node-column-picker"><summary>比较更多列</summary><div>${EXTRA_COLUMNS.map(([key, label]) => `<label><input type="checkbox" data-column="${key}"> ${label}</label>`).join('')}</div></details>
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

function networkNumber(asn) {
  return asn == null || asn === '' ? '—' : escape(`AS${String(asn).replace(/^AS/i, '')}`);
}

function timeMarkup(value) {
  return value
    ? `<time datetime="${escape(value)}" title="${escape(value)}">${escape(timestamp(value))}</time>`
    : '—';
}

function stageMarkup(key, stage) {
  const { completed, total, ok, failed, skipped } = stage;
  const skipCount = Number.isFinite(skipped) ? ` · 跳过 ${escape(skipped)}` : '';
  return `<li><strong>${STAGE_NAMES[key]}</strong> <span>${escape(JOB_STATES[stage.status] || stage.status)}</span>
    ${Number.isFinite(total) && total ? `<span>${escape(completed || 0)} / ${escape(total)}</span>` : ''}
    ${Number.isFinite(ok) && Number.isFinite(failed) ? `<small>成功 ${escape(ok)} · 失败 ${escape(failed)}${skipCount}</small>` : ''}
  </li>`;
}

function describeJob(data) {
  const { updateJob, job, mediaJob } = data || {};
  const legacy = [job, mediaJob].find((entry) => entry?.status === 'running');
  const current =
    updateJob?.status === 'running' ? updateJob : legacy || updateJob || job || mediaJob;
  if (!current) return '';
  const integrated = current === updateJob;
  const stages = integrated
    ? updateJob.stages
    : current === mediaJob
      ? { media: mediaJob }
      : { exit: job };
  const { completed, total } = current;
  return `<section class="node-status-job" aria-label="节点更新进度">
    <div class="node-status-job-summary"><strong>${integrated ? '节点更新' : '节点检测'}${escape(JOB_STATES[current.status] || '')}</strong>
      ${Number.isFinite(current.nodeCount) ? `<span>${escape(current.nodeCount)} 个节点</span>` : ''}
      <span>${escape(completed || 0)} / ${escape(total || 0)} ${integrated ? '项检查' : '个节点'}</span>
      ${current.skipped > 0 ? `<span>跳过 ${escape(current.skipped)} 项</span>` : ''}
      ${current.unavailable > 0 ? `<span>通道不可用 ${escape(current.unavailable)} 个</span>` : ''}
      ${current.finishedAt ? timeMarkup(current.finishedAt) : ''}
    </div>
    <progress max="${escape(total || 1)}" value="${escape(completed || 0)}" aria-label="总体进度"></progress>
    <ul class="node-status-stages">${Object.keys(STAGE_NAMES)
      .filter((key) => stages?.[key])
      .map((key) => stageMarkup(key, stages[key]))
      .join('')}</ul>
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

function qualityControl(row, { available, pending, updateBusy, entries }) {
  if (!available || !row.supported) return '';
  const entry = entries.get(row.id);
  const querying = pending === row.id;
  return `<div class="node-ippure-control">
    <button type="button" class="button compact node-ippure-button" data-node-action="ippure" data-node-id="${escape(row.id)}"
      aria-label="${querying ? '正在查询纯净度' : '查纯净度'} ${escape(row.name)}"${pending || updateBusy ? ' aria-disabled="true"' : ''}>
      ${querying ? '查询中…' : '查纯净度'}
    </button>
    ${entry?.error ? `<small class="node-ippure-warning">${escape(entry.error)}</small>` : ''}
  </div>`;
}

function qualityResult(row, entries) {
  const manual = entries.get(row.id)?.result;
  if (!row.quality) return manual;
  return manual?.checkedAt >= row.quality.checkedAt ? manual : row.quality;
}

function scoreMarkup(result) {
  if (!result) return '—';
  if (Number.isFinite(result.fraudScore))
    return `<strong>${escape(result.fraudScore)} / 100</strong>`;
  return result.ip?.includes(':') ? 'IPv6 暂无评分' : '暂无评分';
}

function aiMarkup(row, service, controls, busy) {
  const probe = row.attributes?.media?.[service]?.probe;
  if (!probe) return '未检测';
  const labels = {
    reachable: 'HTTP 可达',
    restricted: '访问受限',
    failed: '连接失败',
    unknown: '待确认',
  };
  return `<span title="${escape(probe.detail || '')}">${escape(labels[probe.status] || '待确认')}${probe.stale ? '（过期）' : ''}</span>
    <small>${escape(probe.samples || 0)} 次 · ${escape(probe.successRate ?? '—')}%</small>
    <small>${timeMarkup(probe.checkedAt)}</small>
    ${controls ? `<small>${['primary', 'backup', 'auto'].map((role, index) => `<button class="node-tag" type="button"${busy ? ' disabled' : ''} data-node-action="ai-preference" data-node-id="${escape(row.id)}" data-service="${service}" data-role="${role}" aria-label="${escape(row.name)} ${service} ${['设为主用', '设为备用', '自动排序'][index]}">${['主用', '备用', '自动'][index]}${row.attributes?.tags?.includes(`${service}-${role}`) ? ' ✓' : ''}</button>`).join(' ')}</small>` : ''}`;
}

function rowMarkup(row, selected, quality, offset, columns, expanded, aiService) {
  const state = ROW_STATES[row.status] || ROW_STATES.unchecked;
  const result = qualityResult(row, quality.entries);
  const differentExit =
    row.exitIp && result?.ip && canonicalIp(row.exitIp) !== canonicalIp(result.ip);
  const residential = result?.isResidential;
  const broadcast = result?.isBroadcast;
  const multiplier = row.attributes?.multiplier;
  const values = {
    source: `${escape(row.sourceName || '—')}${row.probeRoute === 'home' ? '<small>家宽检测</small>' : ''}`,
    name: `<div class="node-status-name"><input type="checkbox" value="${escape(row.id)}" data-node-row
      aria-label="选择 ${escape(row.name)}"${selected.has(row.id) ? ' checked' : ''}><button type="button" class="node-expand" data-node-action="detail" data-node-id="${escape(row.id)}" aria-expanded="${expanded}" aria-label="${expanded ? '收起' : '展开'} ${escape(row.name)} 的详情">${icon(expanded ? 'caret-down' : 'caret-right')}${escape(row.name)}</button></div>`,
    connectivity: `${status(...state)}${row.error ? `<small>${escape(row.error)}</small>` : ''}
      ${row.downstreamSkipped ? '<small>后续检测已跳过</small>' : ''}`,
    ip: `<code>${escape(row.exitIp || '—')}</code>`,
    location: locationDetails(row),
    protocol: escape(row.type || '—'),
    timezone: offset
      ? `<code${row.timezoneSource === 'coordinates' ? ' title="根据出口归属地坐标估算"' : ''}>${escape(offset)}</code>`
      : '—',
    purity: scoreMarkup(result) + qualityControl(row, quality),
    multiplier: Number.isFinite(multiplier)
      ? `<span title="从节点名称识别">${escape(multiplier)}×</span>`
      : '未识别',
    residential: residential === true ? '是' : residential === false ? '否' : result ? '未知' : '—',
    origin:
      broadcast === true ? '广播 IP' : broadcast === false ? '原生 IP' : result ? '未知' : '—',
    ...Object.fromEntries(
      Object.keys(AI_SERVICES).map((service) => [
        service,
        aiMarkup(row, service, aiService === service, quality.updateBusy || quality.pending),
      ]),
    ),
    netflix: streamingMarkup(row, 'netflix'),
    disney: streamingMarkup(row, 'disney'),
    latency: Number.isFinite(row.latencyMs)
      ? `${escape(row.latencyMs)} ms${row.probeRoute === 'home' ? '<small>含 SSH 家宽隧道</small>' : ''}`
      : '—',
    stability: stabilityMarkup(row.attributes?.stability),
    asn: networkNumber(row.asn),
    organization: escape(row.organization || '—'),
    tags: manualTagsMarkup(row),
    endpoint: `<code>${escape(endpoint(row))}</code>`,
    checked: timeMarkup(row.checkedAt),
    'quality-ip': `<code>${escape(result?.ip || '—')}</code>${differentExit ? '<small class="node-ippure-warning">与 IP 列不同</small>' : ''}`,
    'quality-checked': timeMarkup(result?.checkedAt),
  };
  const cells = columns.map((key) => `<td data-field="${key}">${values[key]}</td>`).join('');
  if (!expanded) return `<tr>${cells}</tr>`;
  const details = NODE_COLUMNS.filter(([key]) => !columns.includes(key));
  return `<tr>${cells}</tr><tr><td colspan="${columns.length}"><dl class="node-detail-grid">${details
    .map(([key, label]) => `<div><dt>${label}</dt><dd>${values[key]}</dd></div>`)
    .join('')}</dl></td></tr>`;
}

function tableMarkup(
  rows,
  {
    selected,
    page,
    pageCount,
    total,
    filteredCount,
    hasDbIp,
    quality,
    offsetFor,
    columns,
    expanded,
    aiService,
  },
) {
  return `<div class="node-status-results-summary">
    <label><input type="checkbox" data-node-select-all>全选本页</label>
    <span>显示 ${escape(filteredCount)} / ${escape(total)} 个节点</span>
    ${selected.size ? `<span>已选择 ${selected.size} 个节点</span>` : ''}
    ${hasDbIp ? '<a class="node-status-credit" href="https://db-ip.com" target="_blank" rel="noopener noreferrer">IP 地理信息（DB-IP）</a>' : ''}

  </div>
  <div class="table-wrap node-status-table-wrap" tabindex="0" role="region" aria-label="节点检测结果">
    <table class="node-status-table" aria-label="节点状态">
      <thead><tr>
        ${columns.map((key) => `<th scope="col" data-field="${key}">${COLUMN_LABELS[key]}</th>`).join('')}
      </tr></thead>
      <tbody>${rows.map((row) => rowMarkup(row, selected, quality, offsetFor(row.timezone), columns, expanded === row.id, aiService)).join('')}</tbody>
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

function matchesSearch(row, words, offsetFor) {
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
    offsetFor(row.timezone),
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
  container
    .querySelector(
      action +
        row +
        stream +
        (control.dataset.role ? `[data-role="${CSS.escape(control.dataset.role)}"]` : ''),
    )
    ?.focus({ preventScroll: true });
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
  const editSelected = container.querySelector('[data-node-action="edit-selected"]');
  const hint = container.querySelector('[data-node-hint]');
  const qualityHint = container.querySelector('[data-node-quality-hint]');
  const qualityAnnouncement = container.querySelector('[data-node-quality-announcement]');
  const tagsAnnouncement = container.querySelector('[data-node-tags-announcement]');
  const error = container.querySelector('[data-node-error]');
  const jobView = container.querySelector('[data-node-job]');
  const results = container.querySelector('[data-node-results]');
  const selected = new Set();
  const qualityEntries = new Map();
  const tagDialog = mountNodeTagDialog(container.querySelector('[data-node-tag-dialog]'), {
    onClose: (control) => focusControl(container, control),
    onSaved: async (mode) => {
      if (!active()) return;
      tagsAnnouncement.textContent = mode === 'playback' ? '已保存播放记录' : '已保存手动标签';
      await refresh();
    },
  });
  let pending = false;
  let data;
  let page = 0;
  let visible = [];
  let filtered = [];
  let hasFilters = false;
  let expanded = null;
  let aiMode = false;
  const extra = new Set();
  const aiPanel = container.querySelector('[data-node-ai]');
  const serviceSelect = aiPanel.querySelector('select');
  const picker = container.querySelector('.node-column-picker');
  const allButton = container.querySelector('[data-node-action="all"]');
  const filteredButton = container.querySelector('[data-node-action="filtered"]');
  let timer;
  let requestVersion = 0;
  let qualityPending = null;
  let readError = '';
  let actionError = '';
  const active = () => container.isConnected && location.hash === '#node-status';
  const selectedRows = () => (data?.rows || []).filter(({ id }) => selected.has(id));
  const selectedSupported = () => selectedRows().filter(({ supported }) => supported);
  const anyJobRunning = () =>
    [data?.updateJob, data?.job, data?.mediaJob].some((job) => job?.status === 'running');
  const updateRunning = () => data?.updateJob?.status === 'running';

  function renderError() {
    const message = actionError || readError;
    error.hidden = !message;
    error.textContent = message || '';
  }

  function renderRows() {
    if (!data) return;
    const now = Date.now();
    const offsets = new Map();
    const offsetFor = (timezone) => {
      if (!offsets.has(timezone)) offsets.set(timezone, utcOffsetLabel(timezone, now));
      return offsets.get(timezone);
    };
    for (const [id, entry] of qualityEntries) {
      if (entry.expiresAt <= now) qualityEntries.delete(id);
    }
    const words = search.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const maxMultiplier = multiplier.valueAsNumber;
    hasFilters = Boolean(
      words.length ||
        Number.isFinite(maxMultiplier) ||
        [protocol, stateFilter, tag, playback, country].some((input) => input.value !== 'all'),
    );
    filtered = data.rows.filter(
      (row) =>
        (protocol.value === 'all' || row.type === protocol.value) &&
        (stateFilter.value === 'all' || row.status === stateFilter.value) &&
        (tag.value === 'all' || row.attributes?.tags?.includes(tag.value.slice(4))) &&
        (!Number.isFinite(maxMultiplier) ||
          maxMultiplier < 0 ||
          (Number.isFinite(row.attributes?.multiplier) &&
            row.attributes.multiplier <= maxMultiplier)) &&
        (playback.value === 'all' || hasPlayback(row, playback.value)) &&
        (country.value === 'all' || countryKey(row) === country.value) &&
        matchesSearch(row, words, offsetFor),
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
          expanded,
          columns: aiMode
            ? ['name', 'source', 'location', serviceSelect.value, 'latency']
            : [...OVERVIEW, ...extra],
          aiService: aiMode ? serviceSelect.value : null,
          page,
          pageCount,
          total: data.rows.length,
          filteredCount: filtered.length,
          hasDbIp: visible.some(({ locationProvider }) => locationProvider === 'db-ip'),
          offsetFor,
          quality: {
            available: data.ipPureAvailable,
            pending: qualityPending,
            updateBusy: pending || anyJobRunning(),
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
    if (focused === tableScroll) currentScroll?.focus({ preventScroll: true });
    else if (allFocused) all?.focus({ preventScroll: true });
    else if (rowId != null)
      results
        .querySelector(`[data-node-row][value="${CSS.escape(rowId)}"]`)
        ?.focus({ preventScroll: true });
    else if (focused && !focused.isConnected) focusControl(results, focused);
  }

  function renderJob() {
    const allCount = data?.rows.filter(({ supported }) => supported).length ?? 0;
    const filteredCount = filtered.filter(({ supported }) => supported).length;
    const ready = data?.available;
    const busy = anyJobRunning() || pending || Boolean(qualityPending);
    const allLabel = source.value === 'all' ? '检测全部' : '检测此订阅全部';
    const count = selected.size
      ? selectedSupported().length
      : hasFilters
        ? filteredCount
        : allCount;
    const scope = selected.size ? '检测选中' : hasFilters ? '检测筛选结果' : allLabel;
    start.disabled = !ready || !count || busy;
    start.querySelector('span').textContent = `${scope} ${count} 个`;
    allButton.hidden = !selected.size && !hasFilters;
    allButton.disabled = !ready || !allCount || busy;
    allButton.textContent = `${allLabel} ${allCount} 个`;
    filteredButton.hidden = !selected.size || !hasFilters;
    filteredButton.disabled = !ready || !filteredCount || busy;
    filteredButton.textContent = `检测筛选结果 ${filteredCount} 个`;
    cancel.hidden = !updateRunning();
    cancel.disabled = pending;
    editSelected.disabled = !selected.size;
    editSelected.querySelector('span').textContent = selected.size
      ? `编辑选中标签 (${selected.size})`
      : '编辑选中标签';
    if (data && !ready) {
      hint.textContent = '配置本地 Mihomo 引擎后可检测连通性和出口 IP。';
    } else {
      const mediaStep = data?.mediaAvailable
        ? '连通的节点随后检测 AI API 的 HTTP 响应和流媒体 TLS。AI 检测无需密钥，未验证真实调用或流式输出。'
        : '';
      hint.textContent = `更新先通过 ipify 检测连通性和出口 IP。${mediaStep}`;
    }
    qualityHint.hidden = !data?.ipPureAvailable;
    qualityHint.textContent = data?.ipPureBatchAvailable
      ? '批量授权已启用。连通的节点最后查询 IPPure，风险分越低越好。'
      : '自动批量查询需要 IPPure 授权，可在纯净度列单独查询。风险分越低越好。';
    if (aiMode) {
      const candidates = data?.ai.find(({ id }) => id === serviceSelect.value)?.candidates ?? [];
      const primary = candidates.find((node) => !node.backupOnly);
      const backup = candidates.find((node) => node !== primary);
      const summary = (node) =>
        node
          ? `${node.name}（${node.samples} 次，${node.successRate}%${node.samples < 3 ? '，观察中' : ''}）`
          : '暂无';
      aiPanel.querySelector('[data-ai-summary]').textContent =
        `推荐主用　${summary(primary)}　 ·　备用　${summary(backup)}`;
    }
    const progress = describeJob(data);
    if (progress !== jobView.dataset.markup) {
      jobView.innerHTML = progress;
      jobView.dataset.markup = progress;
    }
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
      const tags = [...new Set(data.rows.flatMap((row) => row.attributes?.tags || []))].sort(
        (a, b) => a.localeCompare(b, 'zh-CN'),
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
        timer = window.setTimeout(refresh, anyJobRunning() ? 1100 : 15_000);
      }
    }
  }

  async function run(command) {
    if (pending) return;
    const cancelling = command === 'cancel';
    const body = cancelling ? { id: data.updateJob.id } : { sourceId: source.value };
    if (command === 'start' && selected.size)
      body.nodeIds = selectedSupported().map(({ id }) => id);
    else if (command === 'filtered' || (command === 'start' && hasFilters)) {
      body.nodeIds = filtered.filter(({ supported }) => supported).map(({ id }) => id);
    }
    if (body.nodeIds?.length === 0) return;
    pending = true;
    actionError = '';
    renderError();
    renderJob();
    renderRows();
    try {
      const response = await request(
        `/api/advanced/node-status/update${cancelling ? '-cancel' : ''}`,
        {
          method: 'POST',
          body,
        },
      );
      if (!active()) return;
      if (data && response.job) {
        data.updateJob = response.job;
        renderJob();
      }
      await refresh();
    } catch (failure) {
      if (active()) {
        actionError = failure.message;
        renderError();
      }
    } finally {
      pending = false;
      if (active()) {
        renderJob();
        renderRows();
      }
    }
  }

  async function setAiPreference({ nodeId, service, role }) {
    if (pending || anyJobRunning() || qualityPending) return;
    pending = true;
    actionError = '';
    renderRows();
    renderJob();
    try {
      await request('/api/advanced/node-status/tags', {
        method: 'POST',
        body: { nodeIds: [nodeId], aiPreference: { service, role } },
      });
      await refresh();
    } catch (failure) {
      actionError = failure.message;
      renderError();
    } finally {
      pending = false;
      renderRows();
      renderJob();
    }
  }

  async function queryQuality(nodeId) {
    const row = data?.rows.find(({ id, supported }) => id === nodeId && supported);
    if (!row || qualityPending || pending || updateRunning() || !data.ipPureAvailable) return;
    qualityPending = nodeId;
    qualityEntries.delete(nodeId);
    qualityAnnouncement.textContent = `正在查询 ${row.name} 的 IPPure 结果`;
    renderRows();
    renderJob();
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
      if (active()) {
        renderRows();
        renderJob();
      }
    }
  }

  container.addEventListener('input', (event) => {
    if (event.target !== search && event.target !== multiplier) return;
    page = 0;
    renderRows();
    renderJob();
  });

  container.addEventListener('change', ({ target }) => {
    if (target.matches('[data-column]')) {
      if (target.checked) extra.add(target.dataset.column);
      else extra.delete(target.dataset.column);
      renderRows();
      return;
    }
    if (target === serviceSelect) {
      renderRows();
      renderJob();
      return;
    }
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
    const view = event.target.closest('[data-view]');
    if (view) {
      aiMode = view.dataset.view === 'ai';
      for (const button of container.querySelectorAll('[data-view]'))
        button.setAttribute('aria-pressed', String(button === view));
      aiPanel.hidden = !aiMode;
      picker.hidden = aiMode;
      expanded = null;
      page = 0;
      renderRows();
      renderJob();
      return;
    }
    const control = event.target.closest('[data-node-action]');
    if (!control || control.disabled || control.getAttribute('aria-disabled') === 'true') return;
    const { nodeAction } = control.dataset;
    if (nodeAction === 'detail') {
      expanded = expanded === control.dataset.nodeId ? null : control.dataset.nodeId;
      renderRows();
      return;
    }
    if (nodeAction === 'ai-preference') {
      void setAiPreference(control.dataset);
      return;
    }
    if (nodeAction === 'ippure') {
      void queryQuality(control.dataset.nodeId);
      return;
    }
    if (['start', 'all', 'filtered', 'cancel'].includes(nodeAction)) {
      void run(nodeAction);
      return;
    }
    if (['playback', 'edit-tags', 'edit-selected'].includes(nodeAction)) {
      const { nodeId, service } = control.dataset;
      const rows = nodeId ? data.rows.filter(({ id }) => id === nodeId) : selectedRows();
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
