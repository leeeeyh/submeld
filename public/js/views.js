export const NAV = [
  ['overview', 'squares-four', '订阅总览'],
  ['node-status', 'pulse', '节点状态'],
  ['profiles', 'export', '导出配置'],
  ['home', 'house-line', '家宽连接'],
  ['shares', 'link-simple', '设备分享'],
  ['files', 'files', '文件与模板'],
  ['sync', 'cloud-arrow-up', '同步任务'],
  ['tools', 'wrench', '转换与备份'],
  ['advanced', 'sliders', '进阶工具'],
  ['activity', 'clock-counter-clockwise', '活动记录'],
];

export const routeLabel = {
  cloud: '云端直连',
  home: '家宽',
  auto: '云端 → 家宽',
  local: '本地内容',
  mixed: '混合拉取',
};
const timeFormatter = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function escape(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  );
}

export function icon(name, classes = '') {
  return `<i aria-hidden="true" class="ph ph-${name} ${classes}"></i>`;
}

export function timestamp(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : timeFormatter.format(date);
}

function numeral(value) {
  return Intl.NumberFormat('zh-CN').format(value);
}

export function action(label, glyph, key, id = '', classes = '', disabled = false) {
  return `<button type="button" class="button ${classes}" data-action="${key}" data-id="${escape(id)}"${disabled ? ' disabled' : ''}>${icon(glyph)}<span>${escape(label)}</span></button>`;
}

function iconButton(label, glyph, key, id) {
  return `<button type="button" class="icon-button" title="${label}" aria-label="${label}" data-action="${key}" data-id="${escape(id)}">${icon(glyph)}</button>`;
}

export function heading(title, description, actions = '') {
  return `<header class="page-heading"><div><h1>${title}</h1><p>${description}</p></div>${actions && `<div class="actions">${actions}</div>`}</header>`;
}

export function emptyState(glyph, title, description) {
  return `<div class="empty"><div class="empty-icon">${icon(glyph)}</div><strong>${title}</strong><p>${description}</p></div>`;
}

export function brand() {
  return `<div class="brand"><span class="brand-mark">${icon('git-merge')}</span><span><strong>SubMeld</strong></span></div>`;
}

export function shell(view, state, body, canLogout) {
  return `<div class="workspace">
    <aside class="sidebar">
      <a class="brand-link" href="#overview" aria-label="SubMeld 首页">${brand()}</a>
      <nav aria-label="工作区导航">
        ${NAV.map(([id, symbol, text]) => `<a class="nav-link${view === id ? ' selected' : ''}" href="#${id}"${view === id ? ' aria-current="page"' : ''}>${icon(symbol)}<span>${text}</span></a>`).join('')}
      </nav>
      <div class="sidebar-footer">
        <span class="local-label">${icon('lock-simple')} 自托管工作区</span>
        ${canLogout ? iconButton('退出登录', 'sign-out', 'logout', '') : ''}
      </div>
    </aside>
    <main class="main" id="main" tabindex="-1">${body}</main>
  </div>`;
}

export function status(text, scheme) {
  return `<span class="status ${scheme}"><span class="status-dot"></span>${escape(text)}</span>`;
}

function sourceStatus(source) {
  if (source.busy) return status(source.connectivityPending ? '检测连通性' : '正在刷新', 'working');
  if (!source.enabled) return status('已停用', 'neutral');
  if (source.waitingForHome || source.status === 'waiting-home')
    return status('等待家宽', 'warning');
  if (source.status === 'partial') return status('部分更新', 'warning');
  if (source.error) return status(source.count ? '使用缓存' : '刷新失败', 'warning');
  if (source.lastUpdated) return status('已更新', 'positive');
  return status('未刷新', 'neutral');
}

function traffic(source) {
  if (!source.traffic?.total) return '';
  const gib = (value) => `${(value / 1024 ** 3).toFixed(1)} GB`;
  const total = source.traffic.total;
  const used = (source.traffic.upload ?? 0) + (source.traffic.download ?? 0);
  const expiry = source.traffic.expire ? ` · 到期 ${timestamp(source.traffic.expire * 1000)}` : '';
  return `<small>流量 ${gib(used)} / ${gib(total)}${expiry}</small>`;
}

function sourcesTable(sources) {
  if (!sources.length)
    return emptyState(
      'link-simple',
      '先添加第一条订阅',
      '粘贴服务商链接，或导入已有节点。拉取结果会显示在这里。',
    );
  return `<div class="table-wrap"><table class="sources-table">
    <thead><tr><th>来源</th><th>拉取方式</th><th class="number">节点</th><th>状态 / 更新时间</th><th><span class="sr-only">操作</span></th></tr></thead>
    <tbody>${sources
      .map(
        (source) => `<tr>
      <td data-label="来源"><div class="source-identity"><span class="source-icon">${icon(source.route === 'local' ? 'file-text' : 'link-simple')}</span><div class="truncate">
        <button type="button" class="source-title" data-action="source-details" data-id="${escape(source.id)}">${escape(source.name)}</button><small>${escape(source.hosts.join(' · ') || '粘贴的节点')}${source.tags ? ` · ${escape(source.tags)}` : ''}</small>
        ${traffic(source)}</div></div></td>
      <td data-label="拉取方式"><span class="route">${escape(routeLabel[source.route])}</span>${source.lastRoute && source.route === 'auto' ? `<small>上次：${escape(routeLabel[source.lastRoute])}</small>` : ''}${source.probeRoute === 'home' ? '<small>节点检测：家宽</small>' : ''}</td>
      <td data-label="节点" class="number mono">${numeral(source.count)}${source.hideFailedNodes ? `<small>导出 ${numeral(source.exportCount)}</small>` : ''}${source.skipped ? `<small>跳过 ${source.skipped}</small>` : ''}</td>
      <td data-label="状态">${sourceStatus(source)}<small>${timestamp(source.lastUpdated)}</small>${source.error ? `<small class="error-detail">${escape(source.error)}</small>` : ''}</td>
      <td><div class="row-actions">${iconButton('刷新订阅', 'arrows-clockwise', 'refresh-source', source.id)}${iconButton('编辑订阅', 'pencil-simple', 'edit-source', source.id)}</div></td>
    </tr>`,
      )
      .join('')}</tbody>
  </table></div>`;
}

function metrics(state, preview) {
  const sources = state.sources.filter(({ enabled }) => enabled);
  const ready = sources.filter(
    (source) => source.count && !source.error && !source.waitingForHome,
  ).length;
  const cached = sources.filter(
    (source) => source.count && (source.error || source.waitingForHome),
  ).length;
  const nodes = preview?.total ?? (sources.length ? null : 0);
  return `<div class="metrics">
    <div class="metric"><div class="metric-label">${icon('link-simple')} 启用的订阅</div><strong class="mono">${numeral(sources.length)}</strong><small>共 ${numeral(state.sources.length)} 个来源</small></div>
    <div class="metric"><div class="metric-label">${icon('stack')} 导出节点</div><strong class="mono">${nodes === null ? '—' : numeral(nodes)}</strong><small>默认配置去重后</small></div>
    <div class="metric"><div class="metric-label">${icon('pulse')} 订阅状态</div><strong class="mono">${numeral(ready)} <span>正常</span></strong><small>${cached ? `${cached} 个来源使用缓存` : '上次刷新成功的来源'}</small></div>
  </div>`;
}

function exportCard(state, preview) {
  const profile = state.profiles.find(({ id }) => id === 'default');
  return `<section class="panel export-card">
    <div class="panel-head"><span class="panel-icon">${icon('export')}</span><div><h2>默认 Clash 导出</h2><p>${escape(profile.name)}</p></div></div>
    <div class="export-data"><div><span>${escape(state.presets.find(({ id }) => id === profile.preset)?.label || profile.target)}</span><strong>${preview?.total ? `${numeral(preview.total)} 个节点` : '等待订阅'}</strong></div>
      ${preview?.groups.length ? `<small>${preview.groups.length} 个策略组 · ${preview.ruleCount} 条分流规则</small>` : '<small>刷新来源后可复制订阅链接</small>'}</div>
    ${action('复制 Clash 链接', 'copy', 'copy-profile', profile.id, 'primary full', !preview?.total)}
    <a class="text-link" href="#profiles">查看配置 ${icon('arrow-right')}</a>
  </section>`;
}

function homeCard(state) {
  return `<section class="panel home-card">
    <div class="panel-head"><span class="panel-icon muted">${icon('house-line')}</span><div><h2>家宽连接</h2><p>用于刷新指定的订阅</p></div></div>
    <div class="connection-strip">
      <div><span>${icon('desktop-tower')}</span><small>家中电脑</small></div>
      <span class="connection-line"></span>
      <div><span>${icon('cloud')}</span><small>云服务器</small></div>
    </div>
    <div class="home-card-footer">${state.home.online ? status('已连接', 'positive') : status('未连接', 'neutral')}<a class="text-link" href="#home">连接设置 ${icon('arrow-right')}</a></div>
  </section>`;
}

export function overview(state, preview) {
  return `${heading(
    '订阅总览',
    '管理订阅来源，刷新节点，导出完整的 Clash 配置。',
    action(
      state.batch ? '正在刷新' : '刷新全部',
      'arrows-clockwise',
      'refresh-all',
      '',
      '',
      !state.sources.some(({ enabled }) => enabled) || state.batch,
    ) + action('添加订阅', 'plus', 'new-source', '', 'primary'),
  )}
    ${metrics(state, preview)}
    <div class="dashboard">
      <section class="panel sources-panel"><div class="panel-header"><div><h2>订阅来源</h2><p>拉取状态和缓存更新一览</p></div><span class="counter">${state.sources.length}</span></div>${sourcesTable(state.sources)}</section>
      <div class="dashboard-aside">${exportCard(state, preview)}${homeCard(state)}</div>
    </div>`;
}

const CONNECTION_LABELS = {
  success: '已测通',
  failed: '失败',
  queued: '等待检测',
  running: '检测中',
  cancelled: '已取消',
  unsupported: '暂不支持',
  unchecked: '未检测',
};
const SERVICE_NAMES = { netflix: 'Netflix', disney: 'Disney+' };
const DESTINATION_LABELS = { DIRECT: '直连', REJECT: '拒绝', 'REJECT-DROP': '丢弃' };
const MEMBERS_PER_PAGE = 50;

function destinationLabel(name) {
  return Object.hasOwn(DESTINATION_LABELS, name) ? DESTINATION_LABELS[name] : name;
}

function memberDetails(node) {
  const { quality, stability, media } = node;
  const location = [...new Set([node.country || node.countryCode, node.city].filter(Boolean))].join(
    ' · ',
  );
  const rate = Number.isFinite(stability?.successRate) ? `${stability.successRate}%` : '—';
  const median = Number.isFinite(stability?.medianMs) ? `${stability.medianMs} ms` : '—';
  const risk = Number.isFinite(quality?.fraudScore) ? `${quality.fraudScore} / 100` : '—';
  const home =
    quality?.isResidential === true ? '家宽' : quality?.isResidential === false ? '非家宽' : '';
  const services = Object.entries(SERVICE_NAMES)
    .filter(([key]) => media?.[key]?.confirmation?.checkedAt && !media[key].confirmation.stale)
    .map(([, label]) => label);
  return `<tr>
    <th scope="row">${escape(node.name)}</th>
    <td>${escape(node.sourceName || '—')}</td>
    <td><code>${escape(node.protocol || node.type || '—')}</code></td>
    <td>${escape(location || '—')}</td>
    <td>${CONNECTION_LABELS[node.status] || '未检测'}</td>
    <td>${Number.isFinite(node.multiplier) ? `${escape(node.multiplier)}×` : '—'}</td>
    <td>${escape(rate)}${Number.isFinite(stability?.samples) ? `<small>${escape(stability.samples)} 次</small>` : ''}</td>
    <td>${escape(median)}</td>
    <td>${escape(risk)}${home ? `<small>${home}</small>` : ''}</td>
    <td>${escape(services.join('、') || '—')}</td>
    <td>${escape(node.tags?.join('、') || '—')}</td>
  </tr>`;
}

export function profileGroupDetails(group, nodes, page = 0, routesOpen = false) {
  const members = group.members || [];
  const pages = Math.max(1, Math.ceil(members.length / MEMBERS_PER_PAGE));
  const current = Math.min(page, pages - 1);
  const routes = (group.proxies ?? []).filter((name) => !nodes.has(name)).map(destinationLabel);
  const choices = routes.length
    ? `<p class="profile-group-choices"><strong>${group.groupSelection ? '可选线路组' : '其他线路选项'}</strong> ${escape(routes.join('、'))}</p>`
    : '';
  const memberLabel = group.groupSelection ? '线路组' : '节点';
  const memberTable = members.length
    ? `<div class="table-wrap profile-group-table-wrap" tabindex="0" role="region" aria-label="${escape(group.name)}的节点详情">
      <table class="profile-group-table"><thead><tr>
        <th scope="col">节点</th><th scope="col">订阅</th><th scope="col">协议</th><th scope="col">出口地区（估算）</th>
        <th scope="col">连通性</th><th scope="col">倍率</th><th scope="col">近 24 小时成功率</th><th scope="col">延迟中位数</th>
        <th scope="col">IPPure 风险 / 家宽</th><th scope="col">已确认播放</th><th scope="col">标签</th>
      </tr></thead><tbody>${members
        .slice(current * MEMBERS_PER_PAGE, (current + 1) * MEMBERS_PER_PAGE)
        .map((name) => memberDetails(nodes.get(name) ?? { name }))
        .join('')}</tbody></table>
    </div>${
      pages > 1
        ? `<div class="profile-group-pagination">
      ${action('上一页', 'caret-left', 'previous-group-members', group.name, 'compact', current === 0)}
      <span>第 ${current + 1} / ${pages} 页</span>
      ${action('下一页', 'caret-right', 'next-group-members', group.name, 'compact', current + 1 === pages)}
    </div>`
        : ''
    }`
    : `<p class="profile-group-empty">${group.filter ? `没有匹配的${memberLabel}，此组将拒绝连接。` : '此组没有节点。'}</p>`;
  const content =
    group.groupSelection && members.length
      ? `<details class="profile-route-members"${routesOpen ? ' open' : ''}>
      <summary>查看线路内的节点 · ${numeral(members.length)} 个</summary>${memberTable}
    </details>`
      : memberTable;
  return { markup: choices + content, page: current };
}

function groupPreview(preview, canFilter) {
  const groups = preview.groups ?? [];
  if (!preview.total && !groups.length)
    return emptyState(
      'stack',
      '配置暂时没有可用节点',
      '刷新此配置关联的订阅来源后，就能查看策略组和节点。',
    );
  return `<div class="preview">
    <div class="preview-summary"><span>${preview.active ? '已发布配置' : '草稿预览'}</span><span><strong>${numeral(preview.total)}</strong> 个节点</span><span><strong>${preview.availableSources}/${preview.selectedSources}</strong> 个可用来源</span>
    ${preview.ruleCount ? `<span><strong>${preview.ruleCount}</strong> 条分流规则</span>` : ''}
    ${preview.staleSources ? `<span class="error-detail">${preview.staleSources} 个来源使用缓存</span>` : ''}</div>
    ${
      groups.length
        ? `<div class="profile-groups">${groups
            .map(
              (
                group,
                index,
              ) => `<section class="profile-group" data-profile-group="${escape(group.name)}">
      <div class="profile-group-heading">
        <button type="button" class="profile-group-toggle" data-action="toggle-group-members" data-id="${escape(group.name)}" aria-expanded="false" aria-controls="group-members-${index}">
          ${icon('caret-right')}<span><strong>${escape(group.name)}</strong>
            <small>${group.type === 'url-test' ? '延迟测试' : `默认 ${escape(destinationLabel(group.default) ?? '—')}`}</small></span>
          <small>${Array.isArray(group.members) ? `${numeral(group.members.length)} 个节点 · ` : ''}${numeral(group.choices ?? group.proxies?.length ?? 0)} 个选项</small>
        </button>
        ${canFilter ? action(group.filter ? `编辑筛选 (${group.filter.conditions?.length ?? 0})` : '筛选', 'funnel', 'edit-group-filter', group.name, 'compact') : ''}
      </div>
      <div class="profile-group-content" id="group-members-${index}" data-group-members hidden></div>
    </section>`,
            )
            .join('')}</div>`
        : ''
    }
  </div>`;
}

const RULE_LABELS = {
  ruleSet: '规则列表',
  domain: '精确域名',
  domainSuffix: '域名及子域名',
  domainKeyword: '域名关键词',
  network: 'IPv4 网段',
  network6: 'IPv6 网段',
  geoip: 'IP 归属地',
  geosite: '域名分类',
  fallback: '其余流量',
};

function rulePreview(rules) {
  if (!rules?.length) return '';
  return `<details class="profile-rules" data-profile-rules>
    <summary>分流规则 · ${numeral(rules.length)} 条</summary>
    <div class="table-wrap profile-group-table-wrap" tabindex="0" role="region" aria-label="分流规则">
      <table class="profile-rule-table">
        <thead><tr><th scope="col">顺序</th><th scope="col">匹配方式</th><th scope="col">匹配条件</th><th scope="col">走哪条线路</th></tr></thead>
        <tbody>${rules.map((rule, index) => `<tr><td>${index + 1}</td><td>${escape(RULE_LABELS[rule.kind] || '其他条件')}</td><td>${escape(rule.value || '—')}</td><td>${escape(destinationLabel(rule.target))}</td></tr>`).join('')}</tbody>
      </table>
    </div>
  </details>`;
}

function profileListItem(state, profile, selectedId) {
  const format = state.targets.find(([id]) => id === profile.target)?.[1] || profile.target;
  const label = profile.busy
    ? '正在校验'
    : profile.draft
      ? '有未发布修改'
      : profile.active
        ? '已发布'
        : '未发布';
  return `<button type="button" class="profile-list-item" data-action="select-profile" data-id="${escape(profile.id)}"${profile.id === selectedId ? ' aria-current="true"' : ''}>
    <span class="profile-list-icon">${icon('file-code')}</span>
    <span class="profile-list-text"><span class="profile-list-name">${escape(profile.name)}${profile.id === 'default' ? '<span class="profile-default">默认</span>' : ''}</span>
      <small>${escape(format)}</small><small class="${profile.draft ? 'profile-draft' : ''}">${label}</small></span>
  </button>`;
}

function profileSourcesLabel(profile, sources) {
  if (profile.sources == null) return '全部启用的订阅';
  const chosen = new Set(profile.sources);
  const labels = sources
    .filter(({ id }) => chosen.has(id))
    .map(({ name, enabled }) => (enabled ? name : `${name}（已停用）`));
  const missing = chosen.size - labels.length;
  if (missing) labels.push(`${missing} 个来源已移除`);
  return labels.join('、') || '未选择订阅';
}

export function profiles(state, preview, history, selectedId = 'default') {
  const profile =
    state.profiles.find(({ id }) => id === selectedId) ??
    state.profiles.find(({ id }) => id === 'default');
  const targetName = state.targets.find(([id]) => id === profile.target)?.[1] || profile.target;
  return `${heading('导出配置', '为不同设备或用途保存配置，分别管理策略、来源和发布版本。', action('新建配置', 'plus', 'new-profile', '', 'primary'))}
    <div class="profiles-layout">
      <aside class="panel profiles-sidebar">
        <div class="panel-header profile-list-header"><h2>配置列表</h2><small>${state.profiles.length} 份</small></div>
        <nav class="profiles-nav" aria-label="导出配置列表">${state.profiles.map((item) => profileListItem(state, item, profile.id)).join('')}</nav>
      </aside>
    <section class="panel detail-panel profiles-content">
      <div class="panel-header"><div><h2>${escape(profile.name)}</h2><p>${escape(targetName)}</p></div><div class="actions">
          ${action('编辑草稿', 'pencil-simple', 'edit-profile', profile.id)}
          ${action('复制为新配置', 'copy', 'copy-profile-config', profile.id)}
          ${action('创建分享', 'link-simple', 'share-profile', profile.id, '', !profile.active)}
          ${action('复制链接', 'copy', 'copy-profile', profile.id, 'primary', !profile.active)}
          ${profile.id === 'default' ? '' : `<button type="button" class="button danger quiet" data-action="delete-item" data-kind="profile" data-id="${escape(profile.id)}">${icon('trash')}<span>删除配置</span></button>`}
        </div></div>
        <div class="profile-source-summary">
          <div><strong>订阅来源</strong><p>${escape(profileSourcesLabel(profile, state.sources))}</p></div>
          ${action('选择订阅来源', 'list-checks', 'edit-profile-sources', profile.id)}
        </div>
        ${history(profile)}
        ${preview ? groupPreview(preview, profile.target === 'mihomo' && Boolean(state.routing.groupFilterFields?.length)) : emptyState('file-code', '暂无草稿预览', '')}
        ${preview?.total ? `<section class="profile-group" data-profile-group="">
          <div class="panel-header"><div><h3>全部节点 · ${numeral(preview.total)}</h3><p>已发布节点及已有检测信息；未检测不代表不可用。</p></div><a class="text-link" href="#node-status">节点检测</a></div>
          <div data-group-members></div>
        </section>` : ''}
        ${rulePreview(preview?.rules)}
        ${profile.active && preview?.rules?.length ? `<form class="domain-check" id="domain-form" data-id="${escape(profile.id)}"><label>已发布配置的分流查询<input name="domain" placeholder="chatgpt.com" required spellcheck="false"></label><button type="submit" class="button">查询</button><p class="form-error" hidden role="alert"></p><div data-tool-result class="feature-result" hidden></div></form>` : ''}
        <div class="panel-end">${action('下载配置', 'download-simple', 'download-profile', profile.id, 'quiet', !profile.active)}
          ${action(profile.busy ? '正在校验' : '校验并发布', 'check', 'publish-profile', profile.id, profile.draft || profile.paused ? 'primary' : '', profile.busy)}
          ${action('重置分享链接', 'key', 'rotate-profile', profile.id, 'quiet')}</div>
    </section></div>`;
}

export function home(state) {
  const homeSources = state.sources.filter(({ route }) => ['home', 'auto'].includes(route));
  return `${heading(
    '家宽连接',
    '家中电脑建立临时连接后，等待中的订阅会继续刷新。',
    action('检查连接', 'arrows-clockwise', 'check-home') +
      action(
        '通过家宽刷新',
        'house-line',
        'refresh-home',
        '',
        'primary',
        !homeSources.some(({ enabled }) => enabled),
      ),
  )}
    <div class="split home-layout">
      <section class="panel"><div class="panel-header"><div><h2>连接状态</h2><p>云服务器上的 SOCKS 入口</p></div>${state.home.online ? status('端口已接通', 'positive') : status('未连接', 'neutral')}</div>
        <ol class="steps">
          <li><div><strong>在家中的电脑打开终端</strong><p>${state.home.configured ? '运行下面的命令，保持终端连接。' : '把命令末尾的 user@your-vps 换成你的云服务器 SSH 用户和地址。'}</p>
            <div class="command"><code>${escape(state.home.command)}</code>${iconButton('复制 SSH 命令', 'copy', 'copy-command', '')}</div></div></li>
          <li><div><strong>选择要走家宽的订阅</strong><p>在订阅编辑页把拉取方式设为「家宽」，然后刷新该订阅。</p></div></li>
          <li><div><strong>确认刷新结果后断开</strong><p>成功刷新后可以关闭终端。Clash 继续从云端读取保存的节点。</p></div></li>
        </ol>
      </section>
      <section class="panel"><div class="panel-header"><div><h2>使用家宽的来源</h2><p>包括云端失败后使用家宽的订阅</p></div></div>
       ${
         state.sources.some(({ route }) => ['home', 'auto'].includes(route))
           ? `<div class="compact-list">${state.sources
               .filter(({ route }) => ['home', 'auto'].includes(route))
               .map(
                 (source) =>
                   `<div><div><button type="button" class="source-title" data-action="source-details" data-id="${escape(source.id)}">${escape(source.name)}</button><small>缓存于 ${timestamp(source.lastUpdated)}${source.lastRoute ? ` · ${escape(routeLabel[source.lastRoute])}` : ''}</small></div>${sourceStatus(source)}</div>`,
               )
               .join('')}</div>`
           : emptyState('house-line', '还没有家宽来源', '在订阅的拉取方式中选择家宽。')
       }
      </section>
    </div>`;
}

export function files(state) {
  return `${heading('文件与模板', '托管文本，或用自己的模板生成 Mihomo 配置。', action('新建文件', 'plus', 'new-file', '', 'primary'))}
    <section class="panel"><div class="panel-header"><div><h2>文件</h2><p>${state.files.length} 项</p></div></div>
    ${
      state.files.length
        ? `<div class="listing">${state.files
            .map(
              (file) => `<div class="listing-row">
      <span class="source-icon">${icon('file-code')}</span><div class="listing-label"><strong>${escape(file.name)}</strong><small>${file.kind === 'mihomo' ? 'Mihomo 模板' : '文本文件'}${file.encrypted ? ' · age 加密' : ''}${file.host ? ` · ${escape(file.host)}` : ''}${file.updatedAt ? ` · ${timestamp(file.updatedAt)}` : ''}</small>
      ${file.error ? `<small class="error-detail">${escape(file.error)}</small>` : ''}</div><div class="actions">
      ${file.hasRemote ? action('刷新', 'arrows-clockwise', 'refresh-file', file.id) : ''}
      ${action('预览', 'eye', 'preview-file', file.id)}${action('复制链接', 'copy', 'copy-file', file.id)}
      ${iconButton('重置文件链接', 'key', 'rotate-file', file.id)}
      ${iconButton('编辑文件', 'pencil-simple', 'edit-file', file.id)}</div></div>`,
            )
            .join('')}</div>`
        : emptyState('files', '还没有文件', '保存本地文本、远程规则或你的 Mihomo 模板。')
    }</section>`;
}

export function syncPage(state) {
  const connected = Object.keys(state.syncProviders).some((key) => state.syncProviders[key]);
  return `${heading('同步任务', '将已发布的配置或文件同步到 GitHub 或 GitLab。', action('新建任务', 'plus', 'new-sync', '', 'primary'))}
    ${!connected ? '<div class="notice">在服务端环境变量中配置 <code>SUBMELD_GITHUB_TOKEN</code> 或 <code>SUBMELD_GITLAB_TOKEN</code> 后，就能运行相应任务。</div>' : ''}
    <section class="panel"><div class="panel-header"><div><h2>任务</h2><p>${state.jobs.length} 项</p></div></div>
    ${
      state.jobs.length
        ? `<div class="listing">${state.jobs
            .map(
              (job) => `<div class="listing-row">
      <span class="source-icon">${icon('cloud-arrow-up')}</span><div class="listing-label"><strong>${escape(job.name)}</strong><small>${job.provider === 'gist' ? 'GitHub Gist · 持链接可见' : 'GitLab Snippet · 账户授权'} · ${job.interval ? `每 ${job.interval} 分钟` : '手动同步'}${job.status?.updatedAt ? ` · ${timestamp(job.status.updatedAt)}` : ''}</small>
      ${job.status?.error ? `<small class="error-detail">${escape(job.status.error)}</small>` : ''}</div><div class="actions">
      ${action(job.busy ? '正在同步' : '立即同步', 'arrows-clockwise', 'run-sync', job.id, '', job.busy || !state.syncProviders[job.provider])}
      ${job.status?.url && job.provider === 'gist' ? action('复制链接', 'copy', 'copy-sync', job.id) : ''}
      ${job.status?.webUrl && job.provider === 'gitlab' ? `<a class="button" href="${escape(job.status.webUrl)}" target="_blank" rel="noopener noreferrer">在 GitLab 打开</a>` : ''}
      ${iconButton('编辑任务', 'pencil-simple', 'edit-sync', job.id)}</div></div>`,
            )
            .join('')}</div>`
        : emptyState('cloud-arrow-up', '还没有任务', '选一个配置或文件，稍后可以手动或定时同步。')
    }</section>`;
}

export function toolsPage(state, backup, archive) {
  return `${heading('转换与备份', '转换节点或规则格式，导出工作区，或从 Sub-Store 导入配置。')}
    <div class="tools-grid">
      <section class="panel"><div class="panel-header"><div><h2>格式转换</h2><p>将原文转换为客户端可识别的格式</p></div>
      ${state.compatibility ? status('兼容服务已配置', 'positive') : status('本地转换可用', 'positive')}</div>
      <form id="convert-form" class="panel-form"><div class="fields two">
        <label>转换类型<select name="type" id="convert-type"><option value="proxy">节点订阅</option><option value="rule">规则列表</option></select></label>
        <label>目标格式<select id="convert-target" name="target">${state.targets
          .filter(([key]) => key !== 'mihomo')
          .map(
            ([key, label, extra]) =>
              `<option value="${escape(key)}"${extra && !state.compatibility ? ' disabled' : ''}>${escape(label)}</option>`,
          )
          .join('')}</select></label>
      </div><label>原始内容<textarea name="content" rows="7" placeholder="粘贴需要转换的文本" required></textarea></label>
      <div class="actions"><button class="button primary" type="submit">${icon('arrows-left-right')} 转换</button></div>
      <p class="form-error" hidden role="alert"></p></form></section>
      <section class="panel"><div class="panel-header"><div><h2>设置备份与迁移</h2><p>导入前检查可迁移的项目</p></div></div>
      <div class="backup-content"><p>备份包含原始订阅链接和本地内容，请妥善保存。</p><div class="actions">
      <a class="button" href="/api/archive" download>${icon('download-simple')} 导出备份</a>
      ${action('导入 JSON 备份', 'upload-simple', 'import-backup')}</div>
      <input type="file" id="archive-file" accept="application/json,.json" hidden>
      <p>可导入 SubMeld 备份或 Sub-Store 的 <code>sub-store.json</code>。导入为新记录。</p></div></section>
    </div><div class="feature-stack">${backup()}${archive(state)}</div>`;
}

export function activity(state) {
  const labels = { source: '订阅', file: '文件', sync: '同步', profile: '发布' };
  return `${heading('活动记录', '查看最新的刷新、同步结果和失败原因。', action('刷新记录', 'arrows-clockwise', 'reload'))}
    <section class="panel"><div class="panel-header"><div><h2>最近活动</h2><p>最近 ${state.events.length} 条</p></div></div>
      ${
        state.events.length
          ? `<div class="listing">${state.events
              .map(
                (event) => `<div class="listing-row">
        <span class="source-icon ${event.ok ? '' : 'attention'}">${icon(event.ok ? 'check' : 'warning')}</span>
        <div class="listing-label"><strong>${escape(event.name)}</strong><small>${labels[event.kind]} · ${escape(event.message)}</small></div>
        <time class="mono" datetime="${escape(event.at)}">${timestamp(event.at)}</time></div>`,
              )
              .join('')}</div>`
          : emptyState(
              'clock-counter-clockwise',
              '还没有活动',
              '刷新订阅或同步文件后，结果会留在这里。',
            )
      }
    </section>`;
}

export function login() {
  return `<main class="login"><section class="panel login-panel">${brand()}<h1>登录工作区</h1>
    <form id="login-form" class="fields"><label>管理密码<input type="password" name="password" required autofocus autocomplete="current-password"></label>
    <p class="form-error" role="alert" hidden></p>
    <button class="button primary full" type="submit">${icon('sign-in')} 登录</button></form></section></main>`;
}
