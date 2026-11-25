import {
  action,
  emptyState,
  escape,
  heading,
  icon,
  routeLabel,
  status,
  timestamp,
} from './views.js';

const ITEM_LABELS = {
  source: '订阅',
  profile: '配置',
  file: '文件',
  sync: '同步任务',
  share: '分享',
  module: '处理模块',
  archived: '归档',
};
const LINK_STATES = {
  pending: '待刷新',
  fresh: '已更新',
  partial: '部分更新',
  cached: '使用缓存',
  'waiting-home': '等待家宽',
  error: '失败',
  disabled: '已停用',
  processing: '正在刷新',
};
const STAGES = {
  tunnel: '家宽通道',
  download: '下载',
  parse: '解析',
  compatibility: '格式转换',
  connect: '连接',
  fetch: '拉取',
  provider: '节点提供者',
};

export function countsText(counts) {
  return (
    Object.entries(counts)
      .filter(([, count]) => count)
      .map(([kind, count]) => `${count} 项${ITEM_LABELS[kind] || kind}`)
      .join('、') || '没有可导入的记录'
  );
}

function stepTrace(trace = [], operations = []) {
  if (!trace.length) return '';
  return `<details class="details" open><summary>处理步骤前后对照</summary><ol class="trace-list">${trace
    .map((step) => {
      const renamed = step.renamed?.map(({ from, to }) => `${from} → ${to}`) ?? [];
      const before = step.beforeNames ?? [];
      const after = step.afterNames ?? [];
      const details =
        renamed.length || step.removed?.length
          ? `<small>${escape([...renamed, ...(step.removed ?? []).map((name) => `移除 ${name}`)].join(' · '))}</small>`
          : before.join(' · ') !== after.join(' · ')
            ? `<small>${escape(before.join(' · '))} → ${escape(after.join(' · '))}</small>`
            : '';
      return `<li><strong>${escape(operations.find(({ id }) => id === step.type)?.label ?? (step.type === 'legacy' ? '兼容操作' : step.type))}</strong><span>${step.before} → ${step.after} 节点</span>${details}</li>`;
    })
    .join('')}</ol></details>`;
}

export function sourceDiagnostics(source, operations) {
  return `<section class="diagnosis"><div class="preview-summary"><span><strong>${source.count ?? 0}</strong> 个节点</span>${source.skipped ? `<span>跳过 ${source.skipped}</span>` : ''}
    ${source.hideFailedNodes ? `<span>屏蔽失效已开启 · 导出 ${source.exportCount ?? source.count} 个</span>` : ''}
    ${source.probeRoute === 'home' ? '<span>节点检测通过家宽</span>' : ''}
    <span>上次成功 ${timestamp(source.lastUpdated)}</span>${source.replacementPending ? '<span class="error-detail">新来源未就绪 · 保留上次结果</span>' : ''}</div>
    ${source.hideFailedNodes && source.connectivity ? `<small>连通检测 ${timestamp(source.connectivity.checkedAt)} · ${source.connectivity.total} 个节点中 ${source.connectivity.failed} 个失败</small>` : ''}
    ${source.error ? `<p class="error-detail">${escape(source.error)}</p>` : ''}
    ${
      source.links?.length
        ? `<ul class="trace-list links-list">${source.links
            .map((link) => {
              const protocols = Array.isArray(link.protocols)
                ? link.protocols.join(' · ')
                : Object.entries(link.protocols ?? {})
                    .map(([key, count]) => `${key} ${count}`)
                    .join(' · ');
              return `<li><div class="diagnosis-line"><strong>${escape(link.host || '本地内容')}</strong>${status(LINK_STATES[link.status] || link.status, link.status === 'fresh' ? 'positive' : 'neutral')}</div>
        <small>${link.count ?? 0} 个节点${link.skipped ? ` · 跳过 ${link.skipped}` : ''}${link.format ? ` · ${escape(link.format)}` : ''}${protocols ? ` · ${escape(protocols)}` : ''}</small>
        <small>上次成功 ${timestamp(link.lastUpdated)}${link.lastRoute ? ` · ${escape(routeLabel[link.lastRoute] ?? link.lastRoute)}` : ''}</small>
        ${link.error ? `<small class="error-detail">${escape(link.error)}</small>` : ''}
        ${link.attempts?.length ? `<details><summary>拉取记录</summary><ul>${link.attempts.map((attempt) => `<li>${escape(routeLabel[attempt.route] ?? attempt.route)} · ${escape(STAGES[attempt.stage] ?? attempt.stage ?? '拉取并解析')} · ${escape(attempt.message ?? attempt.code ?? '完成')}${attempt.status ? ` (${attempt.status})` : ''}${attempt.durationMs == null ? '' : ` · ${attempt.durationMs} ms`}</li>`).join('')}</ul></details>` : ''}
      </li>`;
            })
            .join('')}</ul>`
        : ''
    }
    ${stepTrace(source.trace, operations)}</section>`;
}

export function profileDiagnostics(result, operations) {
  const group = result.tagGroup;
  return `<section class="diagnosis"><div class="preview-summary"><span><strong>${result.total}</strong> 个候选节点</span><span>${result.availableSources}/${result.selectedSources} 个可用来源</span></div>
  ${group ? `<p class="${group.matches ? '' : 'error-detail'}">标签策略组「${escape(group.name)}」匹配 ${group.matches} 个节点。${group.matches ? '' : '调整条件后再发布。'}</p>` : ''}
  ${result.groups?.length ? `<ul class="node-list">${result.groups.map((group) => `<li><span>${escape(group.name)}</span><span>${escape(group.default)} · ${group.choices} 个选项</span></li>`).join('')}</ul>` : ''}
  ${stepTrace(result.trace, operations)}</section>`;
}

export function publicationHistory(profile) {
  if (!profile.active && !profile.error) return '';
  const checkLabels = { mihomo: 'Mihomo 已校验', structure: '结构已校验', format: '格式已生成' };
  const active = profile.active;
  return `<div class="publication">
    <div class="diagnosis-line">
      <span>${active ? `已发布 · ${timestamp(active.createdAt)} · ${escape(checkLabels[active.check] || active.check)}` : '尚未发布'}</span>
      ${profile.draft ? status('有未发布修改', 'warning') : ''}${profile.paused ? status('自动发布已暂停', 'warning') : ''}
    </div>
    ${profile.error ? `<p class="error-detail">${escape(profile.error)}${active ? '。当前链接仍提供上一份已发布配置。' : ''}</p>` : ''}
    ${
      profile.versions?.length > 1
        ? `<details class="details"><summary>版本历史 · ${profile.versions.length} 份</summary><ul class="trace-list">${profile.versions
            .map(
              (version) => `<li class="diagnosis-line">
      <span>${timestamp(version.createdAt)} · ${version.total} 个节点</span>${version.id === active?.id ? status('正在使用', 'positive') : `<button type="button" class="button compact" data-action="rollback-profile" data-id="${escape(profile.id)}" data-version="${escape(version.id)}">${icon('arrow-counter-clockwise')} 回滚</button>`}</li>`,
            )
            .join('')}</ul></details>`
        : ''
    }
  </div>`;
}

export function domainResult(result) {
  return `${escape(result.hostname)} → ${escape(result.target || '没有匹配')} · ${escape(result.rule ?? '')}${result.unresolved?.length ? '<br>实际结果还取决于客户端的规则列表、GeoSite、GeoIP 数据与解析地址。' : ''}`;
}

export function sharesPage(state) {
  return `${heading('设备分享', '为不同设备创建独立链接，可设置到期、下载次数或单独停用。', action('创建分享', 'plus', 'new-share', '', 'primary'))}
  <section class="panel"><div class="panel-header"><div><h2>分享链接</h2><p>${state.shares.length} 条</p></div></div>
  ${
    state.shares.length
      ? `<div class="listing">${state.shares
          .map(
            (item) => `<div class="listing-row">
    <span class="source-icon">${icon('link-simple')}</span>
    <div class="listing-label"><strong>${escape(item.name)}</strong><small>${
      item.platform === 'qx'
        ? 'Quantumult X · 仅节点'
        : item.platform === 'clash'
          ? `Clash / Mihomo · ${item.includeConfig === false ? '仅节点' : '完整配置'}`
          : ITEM_LABELS[item.kind]
    } · ${escape((item.kind === 'file' ? state.files : state.profiles).find((resource) => resource.id === item.resource)?.name || '来源不可用')} · 已下载 ${item.usedCount} 次${item.maxUses ? ` / ${item.maxUses}` : ''}${item.expiresAt ? ` · 到期 ${timestamp(item.expiresAt)}` : ''}${item.ageRecipients ? ' · age 加密' : ''}</small></div>
    <div class="actions">${status(item.available ? '可访问' : '已停用或不可用', item.available ? 'positive' : 'neutral')}
    ${action('复制链接', 'copy', 'copy-share', item.id, '', !item.available)}${item.legacyPath ? action('复制旧地址', 'copy', 'copy-legacy-share', item.id, '', !item.available) : ''}
    ${action(item.enabled ? '停用' : '启用', 'power', 'toggle-share', item.id)}${action('编辑', 'pencil-simple', 'edit-share', item.id)}</div>
  </div>`,
          )
          .join('')}</div>`
      : emptyState('link-simple', '还没有设备链接', '为设备选择导出配置或文件，创建独立分享链接。')
  }</section>`;
}

export function archivePanel(state) {
  return `<section class="panel"><div class="panel-header"><div><h2>归档</h2><p>${state.archived.length} 项</p></div></div>
    ${
      state.archived.length
        ? `<div class="listing">${state.archived
            .map(
              (item) => `<div class="listing-row">
      <span class="source-icon">${icon('archive')}</span><div class="listing-label"><strong>${escape(item.name)}</strong><small>${ITEM_LABELS[item.kind]} · ${timestamp(item.archivedAt)}</small></div>
      <div class="actions">${action('恢复', 'arrow-counter-clockwise', 'restore-archived', item.id)}${action('永久删除', 'trash', 'purge-archived', item.id, 'quiet')}</div></div>`,
            )
            .join('')}</div>`
        : emptyState('archive', '还没有归档', '可在订阅、配置或分享的编辑窗口归档。')
    }</section>`;
}

export function backupPanel() {
  return `<section class="panel"><div class="panel-header"><div><h2>完整备份</h2><p>保留节点、已发布版本和原有链接</p></div></div><form id="full-backup-form" class="panel-form">
    <label>加密口令<input type="password" name="passphrase" required minlength="12" autocomplete="new-password"><small>至少 12 个字符，恢复时需要同一口令。</small></label>
    <div class="actions"><button type="submit" class="button primary">${icon('download-simple')} 下载加密备份</button>
      ${action('恢复加密备份', 'upload-simple', 'restore-backup')}</div>
    <input type="file" id="encrypted-file" accept=".json,application/json" hidden><p class="form-error" hidden role="alert"></p>
  </form></section>`;
}

export function restoreBackupForm() {
  return `<form id="full-restore-form" class="fields">
    <label>备份口令<input name="passphrase" type="password" required minlength="12" autocomplete="current-password"></label>
    <p class="form-error" hidden role="alert"></p><div class="actions"><button type="submit" class="button primary">${icon('eye')} 查看恢复内容</button></div>
  </form>`;
}

function featureRow(title, enabled, note) {
  return `<div class="diagnosis-line feature-row"><div><strong>${title}</strong><small>${note}</small></div>${status(enabled ? '可用' : '未配置', enabled ? 'positive' : 'neutral')}</div>`;
}

function addressLookupPanel(sources) {
  return `<section class="panel">
    <div class="panel-header"><div><h2>批量查询节点入口 IP</h2><p>一次查看整条订阅的 IPv4、IPv6 和归属信息。实际出口需要另行探测。</p></div></div>
    <form id="node-address-form" class="panel-form">
      <div class="address-query-controls">
        <label>选择订阅<select name="sourceId" required${sources.length ? '' : ' disabled'}>
          ${sources.map(({ id, name, count }) => `<option value="${escape(id)}">${escape(name)} · ${escape(count)} 个节点</option>`).join('') || '<option value="">暂无已刷新的订阅</option>'}
        </select></label>
        <label>DNS 解析方式<select name="resolver"${sources.length ? '' : ' disabled'}>
          <option value="system">系统 DNS</option>
          <option value="google">Google 公共 DNS</option>
        </select></label>
        <button type="submit" class="button primary"${sources.length ? '' : ' disabled'}>${icon('magnifying-glass')} 查询入口 IP</button>
      </div>
      <small>系统 DNS 返回 Fake IP 时，可以手动切换。选择公共 DNS 会将入口域名发送给 Google 公共 DNS。</small>
      <p class="address-query-progress" role="status" hidden>正在解析节点入口地址…</p>
      <p class="form-error" role="alert" hidden></p>
      <div data-tool-result hidden></div>
    </form>
  </section>`;
}

const ADDRESS_STATES = {
  resolved: ['已解析', 'positive'],
  partial: ['部分解析', 'warning'],
  'fake-ip': ['Fake IP', 'warning'],
  unresolved: ['未解析', 'warning'],
  'no-host': ['无入口地址', 'neutral'],
};

function addressList(addresses) {
  if (!addresses.length) return '<span class="address-missing">—</span>';
  return `<ul class="address-list">${addresses
    .map(({ ip, country, asn }) => {
      const location = country?.name || country?.code;
      const network =
        asn &&
        [asn.number == null ? '' : `AS${asn.number}`, asn.organization].filter(Boolean).join(' ');
      return `<li><code>${escape(ip)}</code>${location || network ? `<small>${escape([location, network].filter(Boolean).join(' · '))}</small>` : ''}</li>`;
    })
    .join('')}</ul>`;
}

export function nodeAddressResults(result) {
  const { totalNodes, distinctHosts, rows, databases, metadataIssues = [] } = result;
  const missingDatabases = [!databases.country && '归属地', !databases.asn && 'ASN'].filter(
    Boolean,
  );
  return `<div class="address-query-summary">
    <p><strong>${escape(totalNodes)}</strong> 个节点 · <strong>${escape(distinctHosts)}</strong> 个不同入口 · ${result.resolver === 'google' ? 'Google 公共 DNS' : '系统 DNS'}</p>
    ${
      metadataIssues.length
        ? `<small class="error-detail">${escape(metadataIssues.join(' · '))}</small>`
        : missingDatabases.length
          ? `<small>${missingDatabases.join('、')}需配置 MMDB。IPv4 和 IPv6 查询可直接使用。</small>`
          : ''
    }
    ${result.resolver !== 'google' && rows.some(({ fakeIps }) => fakeIps.length) ? '<small>检测到 Fake IP，可选择 Google 公共 DNS 重查。</small>' : ''}
  </div>
  <div class="table-wrap address-table-wrap" tabindex="0" role="region" aria-label="节点入口 IP 查询结果">
    <table class="address-table" role="table" aria-label="节点入口 IP">
      <thead><tr><th scope="col">节点</th><th scope="col">入口主机</th><th scope="col">IPv4</th><th scope="col">IPv6</th><th scope="col">解析状态</th></tr></thead>
      <tbody>${rows
        .map(
          (row) => `<tr role="row">
        <td role="cell" data-label="节点"><strong>${escape(row.name)}</strong>${row.type ? `<small>${escape(row.type)}</small>` : ''}</td>
        <td role="cell" data-label="入口主机">${row.host ? `<code>${escape(row.host)}</code>` : '<span class="address-missing">—</span>'}</td>
        <td role="cell" data-label="IPv4">${addressList(row.ipv4)}</td>
        <td role="cell" data-label="IPv6">${addressList(row.ipv6)}</td>
        <td role="cell" data-label="解析状态">${status(...(ADDRESS_STATES[row.status] ?? ADDRESS_STATES.unresolved))}
          ${row.fakeIps.length ? `<small>Fake IP 地址</small>${addressList(row.fakeIps.map((ip) => ({ ip })))}` : ''}
          ${row.issues.map(({ family, message }) => `<small>${escape(family)} · ${escape(message)}</small>`).join('')}
        </td>
      </tr>`,
        )
        .join('')}</tbody>
    </table>
  </div>`;
}

function ipPurePanel(sources, available) {
  return `<section class="panel">
    <div class="panel-header"><div><h2>IPPure 出口 IP 检测</h2><p>每次通过一个选定节点访问 IPPure。IPPure 会看到这次连接的出口地址。</p></div></div>
    <form id="ippure-exit-form" class="panel-form">
      <div class="address-query-controls">
        <label>选择订阅<select name="sourceId" required${available && sources.length ? '' : ' disabled'}>
          ${sources.map(({ id, name }) => `<option value="${escape(id)}">${escape(name)}</option>`).join('') || '<option value="">暂无已刷新的订阅</option>'}
        </select></label>
        <label>选择节点<select name="nodeIndex" required disabled><option value="">请选择节点</option></select></label>
        <button type="submit" class="button primary" disabled>${icon('magnifying-glass')} 查询出口 IP</button>
      </div>
      ${available ? '' : '<small>服务端需配置本地 Mihomo 引擎，才能使用出口检测。</small>'}
      <p class="address-query-progress" role="status" hidden></p>
      <p class="form-error" role="alert" hidden></p>
      <div class="actions" data-ippure-retry hidden>${action('重新加载节点', 'arrow-clockwise', 'reload-ippure-nodes')}</div>
      <div data-tool-result hidden></div>
    </form>
  </section>`;
}

export function ipPureResults(result) {
  const location = [result.country || result.countryCode, result.region, result.city].filter(
    Boolean,
  );
  const network = [
    result.asn == null ? null : `AS${String(result.asn).replace(/^AS/i, '')}`,
    result.asOrganization,
  ].filter(Boolean);
  const booleanLabel = (value) => (value == null ? null : value ? '是' : '否');
  const details = [
    ['归属地', [...new Set(location)].join(' · ')],
    ['ASN', network.join(' · ')],
    ['风险评分', result.fraudScore],
    ['住宅网络', booleanLabel(result.isResidential)],
    ['广播 IP', booleanLabel(result.isBroadcast)],
  ];
  return `<div class="feature-result ippure-readout">
    <div><small>${escape([result.name, result.type].filter(Boolean).join(' · '))}</small><strong><code>${escape(result.ip)}</code></strong></div>
    <dl>${details.map(([label, value]) => `<div><dt>${label}</dt><dd>${escape(value === '' || value == null ? '—' : value)}</dd></div>`).join('')}</dl>
  </div>`;
}

export function advancedPage(state) {
  const capabilities = state.advanced;
  const sources = state.sources.filter(({ count }) => count);
  return `${heading('进阶工具', '重用节点处理步骤，按需验证节点连通性、查询地区和发送通知。')}
  <div class="feature-stack">
    ${addressLookupPanel(sources)}
    ${ipPurePanel(sources, capabilities.ipPure)}
    <section class="panel"><div class="panel-header"><div><h2>处理模块</h2><p>在订阅和导出配置中引用同一组处理步骤</p></div>${action('新建模块', 'plus', 'new-module', '', 'primary')}</div>
      ${
        state.modules.length
          ? `<div class="listing">${state.modules
              .map(
                (
                  item,
                ) => `<div class="listing-row"><span class="source-icon">${icon('sliders')}</span><div class="listing-label"><strong>${escape(item.name)}</strong><small>${item.mode === 'native' ? '原生步骤' : '兼容处理'} · ${item.stepCount} 步${item.description ? ` · ${escape(item.description)}` : ''}</small></div>
        <div class="actions">${action('试运行', 'play', 'preview-module', item.id)}${action('编辑', 'pencil-simple', 'edit-module', item.id)}</div></div>`,
              )
              .join('')}</div>`
          : emptyState('sliders', '还没有处理模块', '保存可复用的过滤、重命名或兼容处理步骤。')
      }</section>
    <div class="tools-grid">
      <section class="panel"><div class="panel-header"><div><h2>节点连通性</h2><p>在服务端通过 HTTP-META 发起实际测试</p></div></div>
        <form id="node-test-form" class="panel-form"><div class="fields two"><label>订阅<select name="sourceId" required>${sources
          .map(({ id, name }) => `<option value="${escape(id)}">${escape(name)}</option>`)
          .join('')}</select></label>
        <label>测试方式<select name="mode"><option value="https">HTTPS 连通与延迟</option><option value="udp">UDP 连通</option></select></label></div>
        <label>节点名 <small>可留空，每行一项</small><textarea name="names" rows="2" spellcheck="false"></textarea><small>最多测试 ${capabilities.maxProbeNodes} 个。留空时按订阅顺序取样。</small></label>
        <div class="actions"><button type="submit" class="button primary"${capabilities.httpMeta && sources.length ? '' : ' disabled'}>${icon('pulse')} 开始测试</button></div>
        <p class="form-error" hidden role="alert"></p><div class="feature-result" data-tool-result hidden></div></form>
      </section>
      <section class="panel"><div class="panel-header"><div><h2>地区与 ASN</h2><p>查询本机已配置的 MMDB 数据</p></div></div>
        <form id="lookup-form" class="panel-form"><label>IP 地址<input name="ip" placeholder="203.0.113.1" required spellcheck="false"></label>
        <div class="actions"><button type="submit" class="button"${capabilities.countryDb || capabilities.asnDb ? '' : ' disabled'}>${icon('magnifying-glass')} 查询</button></div>
        <p class="form-error" hidden role="alert"></p><div class="feature-result" data-tool-result hidden></div></form>
      </section>
    </div>
    <section class="panel"><div class="panel-header"><div><h2>服务状态</h2><p>可选服务在服务器环境中配置</p></div>${action('发送测试通知', 'bell', 'test-webhook', '', '', !capabilities.webhook)}</div>
    <div class="compact-list">
      ${featureRow('兼容处理服务', capabilities.legacyModules, '用于额外客户端格式和旧脚本')}
      ${featureRow('HTTP-META', capabilities.httpMeta, '用于节点探测')}
      ${featureRow('Country MMDB', capabilities.countryDb, '地区库')}
      ${featureRow('ASN MMDB', capabilities.asnDb, '自治系统库')}
      ${featureRow('Webhook', capabilities.webhook, '刷新、发布与同步状态通知')}
    </div></section>
  </div>`;
}

export function modulePreviewForm() {
  return `<form id="module-preview-form" class="fields"><label>样本节点<textarea name="content" rows="6" required placeholder="粘贴节点 URI、Clash YAML 或 Base64"></textarea></label>
  <p class="form-error" hidden role="alert"></p><div class="actions"><button type="submit" class="button primary">${icon('play')} 试运行</button></div>
  <div class="feature-result" data-tool-result hidden></div></form>`;
}

export function testResults(result) {
  return `<p>${result.tested} 个节点已测试</p><ul class="trace-list">${result.results.map((item) => `<li class="diagnosis-line"><span>${escape(item.name)}</span>${status(item.ok ? (item.latencyMs != null ? `${item.latencyMs} ms` : '通过') : item.error || '失败', item.ok ? 'positive' : 'warning')}</li>`).join('')}</ul>`;
}
