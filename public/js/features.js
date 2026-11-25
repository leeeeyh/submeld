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
    <span>上次成功 ${timestamp(source.lastUpdated)}</span>${source.replacementPending ? '<span class="error-detail">新来源未就绪 · 保留上次结果</span>' : ''}</div>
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
  return `<section class="diagnosis"><div class="preview-summary"><span><strong>${result.total}</strong> 个候选节点</span><span>${result.availableSources}/${result.selectedSources} 个可用来源</span></div>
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
  return `${escape(result.hostname)} → ${escape(result.target || '没有匹配')} · ${escape(result.rule ?? '')}${result.unresolved?.length ? '<br>实际结果还取决于客户端的 GeoSite、GeoIP 数据与解析地址。' : ''}`;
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
    <div class="listing-label"><strong>${escape(item.name)}</strong><small>${ITEM_LABELS[item.kind]} · 已下载 ${item.usedCount} 次${item.maxUses ? ` / ${item.maxUses}` : ''}${item.expiresAt ? ` · 到期 ${timestamp(item.expiresAt)}` : ''}${item.ageRecipients ? ' · age 加密' : ''}</small></div>
    <div class="actions">${status(item.available ? '可访问' : '已停用或不可用', item.available ? 'positive' : 'neutral')}
    ${action('复制链接', 'copy', 'copy-share', item.id, '', !item.available)}${item.legacyPath ? action('复制旧地址', 'copy', 'copy-legacy-share', item.id, '', !item.available) : ''}
    ${action(item.enabled ? '停用' : '启用', 'power', 'toggle-share', item.id)}${action('编辑', 'pencil-simple', 'edit-share', item.id)}</div>
  </div>`,
          )
          .join('')}</div>`
      : emptyState(
          'link-simple',
          '还没有设备链接',
          '选择一个已发布配置或文件，再给设备生成自己的链接。',
        )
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

export function advancedPage(state) {
  const capabilities = state.advanced;
  return `${heading('进阶工具', '重用节点处理步骤，按需验证节点连通性、查询地区和发送通知。')}
  <div class="feature-stack">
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
        <form id="node-test-form" class="panel-form"><div class="fields two"><label>订阅<select name="sourceId" required>${state.sources
          .filter(({ count }) => count)
          .map(({ id, name }) => `<option value="${escape(id)}">${escape(name)}</option>`)
          .join('')}</select></label>
        <label>测试方式<select name="mode"><option value="https">HTTPS 连通与延迟</option><option value="udp">UDP 连通</option></select></label></div>
        <label>节点名 <small>可留空，每行一项</small><textarea name="names" rows="2" spellcheck="false"></textarea><small>最多测试 ${capabilities.maxProbeNodes} 个。留空时按订阅顺序取样。</small></label>
        <div class="actions"><button type="submit" class="button primary"${capabilities.httpMeta && state.sources.some(({ count }) => count) ? '' : ' disabled'}>${icon('pulse')} 开始测试</button></div>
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
