import { STREAMING_SERVICES } from './node-tags.js';
import { escape, icon, routeLabel } from './views.js';

const serviceRoutingDrafts = new WeakMap();
const FIXED_REGION_PRESET = 'qx-regions';

function selected(current, value) {
  return current === value ? ' selected' : '';
}

function checked(value) {
  return value ? ' checked' : '';
}

function options(choices, current) {
  return choices
    .map(
      ([value, label, disabled]) =>
        `<option value="${escape(value)}"${selected(current, value)}${disabled ? ' disabled' : ''}>${escape(label)}</option>`,
    )
    .join('');
}

function legacyField(data, state) {
  return `<details class="field-details" ${data.legacyPipeline?.length ? 'open' : ''}><summary>Sub-Store 兼容处理</summary>
    <label>兼容处理步骤（JSON）
      <textarea class="mono" name="legacyPipeline" rows="4" spellcheck="false" placeholder="[]">${data.legacyPipeline?.length ? escape(JSON.stringify(data.legacyPipeline, null, 2)) : ''}</textarea>
    </label><small>${state.compatibility ? '可粘贴原备份的 process 数组，包含脚本和高级处理器。' : '运行这些步骤前，需要配置 SUBMELD_COMPAT_URL。'}</small>
  </details>`;
}

function encryptionField(data) {
  return `<details class="field-details" ${data.ageRecipients ? 'open' : ''}><summary>发布加密</summary>
    <label>age 公钥<textarea class="mono" name="ageRecipients" rows="2" spellcheck="false" placeholder="age1…">${escape(data.ageRecipients)}</textarea>
      <small>每行一个公钥。只有对应的私钥能解密，留空时发布原文。</small>
    </label></details>`;
}

function operationRow(step, state) {
  const operation = state.operations.find(({ id }) => id === step.type) ?? state.operations[0];
  const value = step.value ?? operation.default ?? operation.choices?.[0][0] ?? '';
  return `<div class="pipeline-row">
    <div class="step-head"><label>处理方式<select data-step-type>${options(
      state.operations.map(({ id, label }) => [id, label]),
      operation.id,
    )}</select></label>
      <div class="step-actions">
        <button type="button" class="icon-button" data-step="up" aria-label="上移步骤" title="上移">${icon('arrow-up')}</button>
        <button type="button" class="icon-button" data-step="down" aria-label="下移步骤" title="下移">${icon('arrow-down')}</button>
        <button type="button" class="icon-button" data-step="remove" aria-label="删除步骤" title="删除">${icon('x')}</button>
      </div></div>
    <div class="fields ${operation.replacement ? 'two' : ''}">
      ${
        operation.choices
          ? `<label>选项<select data-step-value>${options(operation.choices, value)}</select></label>`
          : `<label>${escape(operation.input)}<input type="text" data-step-value value="${escape(value)}" required></label>`
      }
      ${operation.replacement ? `<label>替换为<input type="text" data-step-replacement value="${escape(step.replacement)}"></label>` : ''}
    </div>
  </div>`;
}

function pipelineFields(data, state) {
  return `<details class="field-details" ${data.pipeline?.length ? 'open' : ''}><summary>节点处理</summary>
    <small>按顺序执行。可筛选、重命名、排序，或批量设置属性。</small>
    <div data-pipeline>${(data.pipeline ?? []).map((step) => operationRow(step, state)).join('')}</div>
    <button type="button" class="button compact" data-step="add">${icon('plus')} 添加处理步骤</button>
  </details>${legacyField(data, state)}`;
}

function routeSelect(route, allowAuto = true) {
  const routes = allowAuto ? ['cloud', 'home', 'auto'] : ['cloud', 'home'];
  return `<label>拉取方式<select name="route">${options(
    routes.map((key) => [key, routeLabel[key]]),
    route ?? 'cloud',
  )}</select></label>`;
}

function moduleChoices(data, state) {
  if (!state.modules?.length) return '';
  return `<details class="field-details" ${data.moduleIds?.length ? 'open' : ''}><summary>复用处理模块</summary><div class="choice-list">
    ${state.modules.map((item) => `<label class="check"><input type="checkbox" name="moduleIds" value="${escape(item.id)}"${checked(data.moduleIds?.includes(item.id))}> ${escape(item.name)}</label>`).join('')}
  </div></details>`;
}

function routingTargets(routing, preset) {
  return routing.targetsByPreset?.[preset] ?? routing.targets;
}

function exceptionDestinations(routing, preset, target) {
  const targets = routingTargets(routing, preset);
  if (target && !targets.some(([id]) => id === target)) {
    return options([['', '请选择此预设的线路', true], ...targets], '');
  }
  return options(targets, target || targets[0]?.[0]);
}

function exceptionRow(item, state, preset) {
  return `<div class="exception-row" data-exception>
    <label>域名<input data-domain value="${escape(item.domain)}" placeholder="example.com" spellcheck="false" required></label>
    <label>匹配<select data-match>${options(
      [
        ['suffix', '包含子域名'],
        ['exact', '精确域名'],
      ],
      item.match || 'suffix',
    )}</select></label>
    <label>走哪条线路<select data-destination data-route-target="${escape(item.target || '')}" required>${exceptionDestinations(state.routing, preset, item.target)}</select></label>
    <button type="button" class="icon-button" data-exception-action="remove" aria-label="移除规则">${icon('x')}</button>
  </div>`;
}

function tagGroupFields(group = {}, fixedRegions = false) {
  const enabled = Boolean(group.name);
  const active = enabled && !fixedRegions;
  const disabled = active ? '' : ' disabled';
  return `<details class="field-details" data-optional-clash-layout${fixedRegions ? ' hidden' : ''}${enabled ? ' open' : ''}><summary>按节点标签建立策略组</summary><div class="fields">
    <label class="check"><input type="checkbox" name="enableTagGroup"${checked(enabled)}> 启用标签策略组</label>
    <div class="fields" data-if="tag-group"${active ? '' : ' hidden'}>
      <label>策略组名称<input name="tagGroupName" value="${escape(group.name)}" maxlength="80" placeholder="例如 低倍率日本流媒体"${disabled}></label>
      <div class="fields two">
        <label>最高倍率<input name="tagGroupMultiplier" value="${escape(group.maxMultiplier)}" type="number" min="0" step="any" placeholder="不限"${disabled}></label>
        <label>实测出口地区代码<input name="tagGroupCountry" value="${escape(group.countryCode)}" maxlength="2" placeholder="不限，例如 JP" spellcheck="false"${disabled}></label>
      </div>
      <div class="fields two">
        <label>已确认播放<select name="tagGroupService"${disabled}>${options(
          [['', '不限'], ...Object.entries(STREAMING_SERVICES)],
          group.service || '',
        )}</select></label>
        <label>手动标签<input name="tagGroupTag" value="${escape(group.tag)}" maxlength="40" placeholder="不限"${disabled}></label>
      </div>
      <label class="check"><input type="checkbox" name="tagGroupMedia"${checked(group.useForMedia)}${disabled}> 作为流媒体默认线路</label>
      <small>填写的条件须同时满足。先预览匹配结果，有匹配节点时才可发布。</small>
    </div>
  </div></details>`;
}

function serviceRoutingFields(routing, preset, values) {
  const services = routing.servicesByPreset?.[preset] ?? routing.services;
  const targets = [['', '沿用预设'], ...routingTargets(routing, preset)];
  return services
    .map(([id, label]) => {
      const choices = id === 'global' ? targets.filter(([target]) => target !== 'proxy') : targets;
      return `<label>${escape(label)}默认线路<select name="route-${escape(id)}" data-route-service="${escape(id)}">${options(choices, values.get(id) ?? '')}</select></label>`;
    })
    .join('');
}

function routingFields(data, state) {
  const routing = data.routing ?? {};
  const routes = new Map(Object.entries(routing.services ?? {}));
  const fixedRegions = data.preset === FIXED_REGION_PRESET;
  return `<details class="field-details"><summary>自定义分流</summary><div class="fields">
    <div class="fields two" data-route-services>${serviceRoutingFields(state.routing, data.preset || 'smart', routes)}</div>
    <div class="fields" data-optional-clash-layout${fixedRegions ? ' hidden' : ''}>
      <label class="check"><input type="checkbox" name="failover"${checked(routing.failover)}> 加入故障切换组</label>
      <label class="check"><input type="checkbox" name="limitRegions"${checked(Boolean(routing.regions))}> 限定地区组</label>
      <div class="choice-list" data-if="region-options"${routing.regions ? '' : ' hidden'}>
        ${state.routing.regions.map(([key, label]) => `<label class="check"><input type="checkbox" name="regionIds" value="${key}"${checked(routing.regions?.includes(key))}> ${escape(label)}</label>`).join('')}
      </div>
    </div>
    <div><strong>域名例外</strong><small> 按填写顺序匹配，优先于服务默认规则。</small></div>
    <div data-exceptions>${(routing.exceptions || []).map((item) => exceptionRow(item, state, data.preset || 'smart')).join('')}</div>
    <button type="button" class="button compact" data-exception-action="add">${icon('plus')} 添加域名规则</button>
  </div></details>`;
}

function sourceForm(data, state) {
  return `<label>订阅链接<textarea name="urls" rows="2" placeholder="https://provider.example/subscribe/…" spellcheck="false" autocomplete="off">${escape(data.urls?.join('\n'))}</textarea><small>可以填写多个链接，每行一个。</small></label>
    <div class="fields two"><label>名称 <small>可留空</small><input name="name" value="${escape(data.name)}" maxlength="100" placeholder="默认取自链接域名"></label>${routeSelect(data.route)}</div>
    <label>节点检测方式<select name="probeRoute">${options(
      [
        ['cloud', '服务器直连'],
        ['home', '家宽通道'],
      ],
      data.probeRoute ?? 'cloud',
    )}</select>
      <small>家宽通道用于连接节点入口，连通性、延迟、流媒体和 IPPure 均经过家宽。SSH 通道仅支持 TCP；断开时提示通道不可用，不回退直连。</small></label>
    <label class="check"><input type="checkbox" name="hideFailedNodes"${checked(data.hideFailedNodes === true)}> 屏蔽失效节点</label>
    <small>每次刷新先拉取全部节点并检测连通性，订阅链接会屏蔽本轮确认失败的节点。「节点状态」保留全部节点。需要服务端配置 Mihomo。</small>
    <details class="field-details" ${data.content ? 'open' : ''}><summary>本地内容与刷新设置</summary>
      <label>本地节点<textarea name="content" rows="4" spellcheck="false" placeholder="粘贴节点链接、Base64 或 Clash YAML">${escape(data.content)}</textarea></label>
      <div class="fields two"><label>User-Agent<input name="userAgent" value="${escape(data.userAgent || 'Clash.Meta')}" maxlength="200"></label>
        <label>自动刷新间隔（分钟）<input name="interval" type="number" min="0" max="10080" value="${data.interval ?? 360}"><small>填 0 关闭自动刷新。</small></label></div>
      <label>标签<input name="tags" value="${escape(data.tags)}" maxlength="240" placeholder="例如 家庭、备用"></label>
      <label>备注<textarea name="notes" rows="2" maxlength="1000">${escape(data.notes)}</textarea></label>
      <label class="check"><input type="checkbox" name="enabled"${checked(data.enabled !== false)}> 启用订阅</label>
    </details>${pipelineFields(data, state)}${moduleChoices(data, state)}`;
}

export function profileSourceFields(selectedSources, sources) {
  const all = selectedSources == null;
  const chosen = new Set(selectedSources);
  const missing = chosen.size - sources.filter(({ id }) => chosen.has(id)).length;
  return `<div class="fields">
    <label>订阅来源<select name="sourceScope">${options(
      [
        ['all', '全部启用的订阅'],
        ['selected', '指定订阅'],
      ],
      all ? 'all' : 'selected',
    )}</select>
      <small>选「全部」会自动包含以后启用的订阅，选「指定」只使用勾选且已启用的订阅。</small>
    </label>
    <div class="choice-list" data-if="sources"${all ? ' hidden' : ''}>
      ${sources.map(({ id, name, enabled }) => `<label class="check"><input type="checkbox" name="sources" value="${escape(id)}"${checked(chosen.has(id))}> ${escape(name)}${enabled ? '' : '（已停用）'}</label>`).join('') || '<p>请先在订阅页添加来源。</p>'}
    </div>
    ${missing ? `<p class="field-note">${missing} 个原选来源已移除，保存时会清除。</p>` : ''}
  </div>`;
}

export function selectedProfileSources(values) {
  return values.get('sourceScope') === 'all' ? null : values.getAll('sources');
}

function profileForm(data, state, id) {
  const isDefault = id === 'default';
  const target = isDefault ? 'mihomo' : data.target || 'mihomo';
  const fixedRegions = data.preset === FIXED_REGION_PRESET;
  return `<label>配置名称<input name="name" value="${escape(data.name)}" maxlength="100" required></label>
    ${profileSourceFields(data.sources, state.sources)}
    ${
      isDefault
        ? `<input type="hidden" name="target" value="mihomo">`
        : `<label>输出格式<select name="target">${options(
            state.targets.map(([key, label, extra]) => [
              key,
              label,
              extra && !state.compatibility && target !== key,
            ]),
            target,
          )}</select></label>`
    }
    <div class="fields" data-if="clash"${target === 'mihomo' ? '' : ' hidden'}>
      <label>分流预设<select name="preset">${options(
        state.presets.map(({ id: key, label }) => [key, label]),
        data.preset || 'smart',
      )}</select></label>
      <p class="field-note" data-preset>${escape(state.presets.find(({ id: key }) => key === (data.preset ?? 'smart'))?.description)}</p>
      <label class="check" data-optional-clash-layout${fixedRegions ? ' hidden' : ''}><input type="checkbox" name="regions"${checked(data.regions !== false)}> 按识别出的地区建立测速组</label>
      ${routingFields(data, state)}
      ${tagGroupFields(data.routing?.tagGroup, fixedRegions)}
    </div>
    ${isDefault ? '' : encryptionField(data)}${pipelineFields(data, state)}${moduleChoices(data, state)}`;
}

function fileForm(data, state) {
  const kind = data.kind || 'text';
  return `<div class="fields two"><label>文件名<input name="name" value="${escape(data.name)}" required maxlength="120" placeholder="rules.yaml"></label>
    <label>类型<select name="kind">${options(
      [
        ['text', '普通文本'],
        ['mihomo', 'Mihomo 模板'],
      ],
      kind,
    )}</select></label></div>
    <label data-if="mihomo"${kind === 'mihomo' ? '' : ' hidden'}>注入节点的配置<select name="profileId">${options(
      state.profiles
        .filter((profile) => profile.target === 'mihomo')
        .map((profile) => [profile.id, profile.name]),
      data.profileId || 'default',
    )}</select>
      <small>模板自定义字段会覆盖预设。节点来自所选配置。</small></label>
    <div class="fields two"><label>远程来源 <small>可留空</small><input name="url" value="${escape(data.url)}" placeholder="https://…" type="url"></label>${routeSelect(data.route, false)}</div>
    <label>本地内容 / YAML 模板<textarea class="mono" name="content" rows="7" spellcheck="false" placeholder="粘贴文本或配置模板">${escape(data.content)}</textarea></label>
    ${encryptionField(data)}${legacyField(data, state)}`;
}

function artifactFields(data, state, { share = false } = {}) {
  const kind = data.kind ?? 'profile';
  return `<label>${share ? '分享对象' : '同步内容'}<select name="kind">${options(
    [
      ['profile', '导出配置'],
      ['file', '文件'],
    ],
    kind,
  )}</select></label>
    <label>产物<select name="resource" required>${options(
      (kind === 'file' ? state.files : state.profiles).map((item) => [item.id, item.name]),
      data.resource,
    )}</select></label>`;
}

function syncForm(data, state) {
  return `<label>任务名称<input name="name" value="${escape(data.name)}" required maxlength="100"></label>
    <label>平台<select name="provider">${options(
      [
        ['gist', 'GitHub Gist（持链接可见）'],
        ['gitlab', 'GitLab Snippet（账户授权）'],
      ],
      data.provider || 'gist',
    )}</select></label>
    <div class="fields two">${artifactFields(data, state)}</div>
    <label>已有 Gist / Snippet ID <small>可留空</small><input name="remoteId" value="${escape(data.remoteId)}" maxlength="64"><small>留空时首次同步会创建远程产物。</small></label>
    <label>远端文件名 <small>可留空</small><input name="filename" value="${escape(data.filename)}" maxlength="120"></label>
    <label>自动同步间隔（分钟）<input name="interval" type="number" value="${data.interval ?? 0}" min="0" max="10080"><small>填 0 时按需手动同步。</small></label>`;
}

function shareFormatFields(data, state) {
  const kind = data.kind ?? 'profile';
  const platform = data.platform ?? 'clash';
  const file = kind === 'file';
  const qx = platform === 'qx';
  const full = !qx && data.includeConfig !== false;
  return `<label>分享内容<select name="kind">${options(
    [
      ['profile', '导出配置'],
      ['file', '文件', !state.files.length],
    ],
    kind,
  )}</select></label>
  <label data-if="share-profile"${file ? ' hidden' : ''}>导出配置<select name="resource" required${file ? ' disabled' : ''}>${options(
    state.profiles.map(({ id, name }) => [id, name]),
    data.resource || 'default',
  )}</select></label>
  <label data-if="share-file"${file ? '' : ' hidden'}>文件<select name="fileResource" required${file ? '' : ' disabled'}>${options(
    state.files.map(({ id, name }) => [id, name]),
    data.resource,
  )}</select></label>
  <div class="fields" data-if="share-subscription"${file ? ' hidden' : ''}>
    <label>客户端<select name="platform"${file ? ' disabled' : ''}>${options(
      [
        ['clash', 'Clash / Mihomo'],
        [
          'qx',
          state.compatibility || qx ? 'Quantumult X' : 'Quantumult X（需配置兼容服务）',
          !state.compatibility && !qx,
        ],
      ],
      platform,
    )}</select></label>
    <label class="check"><input name="includeConfig" type="checkbox" aria-describedby="share-format-hint" data-clash-checked="${qx || full}"${checked(full)}${file || qx ? ' disabled' : ''}> 包含完整配置</label>
    <small id="share-format-hint">${qx ? 'Quantumult X 支持分享节点订阅。' : '完整配置包含节点、策略组和分流规则。取消勾选则只分享节点。'}</small>
  </div>`;
}

function shareForm(data, state, id) {
  const localDate = data.expiresAt
    ? new Date(Date.parse(data.expiresAt) - new Date(data.expiresAt).getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16)
    : '';
  return `<label>设备或用途<input name="name" value="${escape(data.name)}" required maxlength="100" placeholder="例如 家里的 Mac"></label>
    ${id && !data.platform ? `<div class="fields two">${artifactFields(data, state, { share: true })}</div>` : shareFormatFields(data, state)}
    <div class="fields two"><label>到期时间<input name="expiresAt" type="datetime-local" value="${escape(localDate)}"></label>
    <label>最多下载次数<input name="maxUses" type="number" min="1" value="${escape(data.maxUses || '')}"></label></div>
    <small>留空时长期有效，下载次数不限。</small>
    <label>备注<textarea name="notes" rows="2" maxlength="1000">${escape(data.notes)}</textarea></label>
    <label class="check"><input name="enabled" type="checkbox"${checked(data.enabled !== false)}> 允许访问</label>
    ${encryptionField(data)}`;
}

function moduleForm(data, state) {
  const legacy = data.mode === 'legacy';
  return `<label>模块名称<input name="name" value="${escape(data.name)}" required maxlength="100"></label>
    <label>说明<input name="description" value="${escape(data.description)}" maxlength="300"></label>
    <label>类型<select name="mode">${options(
      [
        ['native', '原生步骤'],
        ['legacy', '兼容处理'],
      ],
      data.mode || 'native',
    )}</select></label>
    <div data-if="module-native"${legacy ? ' hidden' : ''}><div data-pipeline>${(!legacy ? (data.steps ?? []) : []).map((step) => operationRow(step, state)).join('')}</div>
    <button type="button" class="button compact" data-step="add">${icon('plus')} 添加处理步骤</button></div>
    <label data-if="module-legacy"${legacy ? '' : ' hidden'}>兼容步骤（JSON）<textarea name="steps" class="mono" rows="6" spellcheck="false">${legacy ? escape(JSON.stringify(data.steps, null, 2)) : ''}</textarea></label>`;
}

const FORMS = {
  source: { label: '订阅', draw: sourceForm },
  profile: { label: '配置', draw: profileForm },
  file: { label: '文件', draw: fileForm },
  sync: { label: '任务', draw: syncForm },
  share: { label: '分享', draw: shareForm },
  module: { label: '处理模块', draw: moduleForm },
};

export function drawEditor(dialog, kind, id, data, state) {
  const form = FORMS[kind];
  dialog.innerHTML = `<form id="edit-form" data-kind="${kind}" data-id="${escape(id)}">
    <div class="dialog-head"><h2 id="dialog-title">${id ? '编辑' : '添加'}${form.label}</h2><button type="button" class="icon-button" data-action="close-editor" aria-label="关闭">${icon('x')}</button></div>
    <div class="dialog-body fields">${form.draw(data, state, id)}
      ${['source', 'profile'].includes(kind) ? `<div class="actions"><button type="button" class="button" data-action="test-draft">${icon('eye')} ${kind === 'source' ? '测试并预览' : '预览草稿'}</button></div><div data-draft-result hidden></div>` : ''}
      <p class="form-error" role="alert" hidden></p></div>
    <div class="dialog-foot">
      ${
        id && id !== 'default'
          ? `<div class="actions">${kind !== 'module' ? `<button type="button" class="button quiet" data-action="archive-item" data-kind="${kind}" data-id="${escape(id)}">${icon('archive')} 归档</button>` : ''}
      <button type="button" class="button danger quiet" data-action="delete-item" data-kind="${kind}" data-id="${escape(id)}">${icon('trash')} 删除</button></div>`
          : '<span></span>'
      }
      <div class="actions"><button type="button" class="button" data-action="close-editor">取消</button>
      <button class="button primary" type="submit">${icon('check')} ${kind === 'profile' && id ? '保存草稿' : `保存${!id && kind === 'source' ? '并刷新' : ''}`}</button></div>
    </div>
  </form>`;
  if (kind === 'profile') {
    const form = dialog.querySelector('form');
    serviceRoutingDrafts.set(form, new Map(Object.entries(data.routing?.services ?? {})));
  }
  dialog.showModal();
  dialog.querySelector('input:not([type="checkbox"]),textarea,select')?.focus();
}

export function serializeEditor(form) {
  const values = new FormData(form);
  const payload = Object.fromEntries(values);
  if (['source', 'profile'].includes(form.dataset.kind))
    payload.moduleIds = values.getAll('moduleIds');
  if (form.dataset.kind === 'source') {
    payload.enabled = values.has('enabled');
    payload.hideFailedNodes = values.has('hideFailedNodes');
  }
  if (form.dataset.kind === 'share') {
    payload.enabled = values.has('enabled');
    payload.expiresAt = payload.expiresAt ? new Date(payload.expiresAt).toISOString() : null;
    if (payload.kind === 'profile' && values.has('platform')) {
      payload.resource = values.get('resource');
      payload.includeConfig = values.has('includeConfig');
    }
  }
  if (form.dataset.kind === 'share' && values.has('fileResource')) {
    payload.resource = values.get('fileResource');
    delete payload.fileResource;
  }
  if (form.dataset.kind === 'profile') {
    payload.target ??= 'mihomo';
    payload.sources = selectedProfileSources(values);
    delete payload.sourceScope;
    const fixedRegions = payload.preset === FIXED_REGION_PRESET;
    payload.regions = fixedRegions || values.has('regions');
    const services = {};
    for (const select of form.querySelectorAll('[data-route-service]')) {
      const value = values.get(select.name);
      if (value) services[select.dataset.routeService] = value;
      delete payload[select.name];
    }
    payload.routing = {
      services,
      failover: !fixedRegions && values.has('failover'),
      regions: !fixedRegions && values.has('limitRegions') ? values.getAll('regionIds') : null,
      exceptions: [...form.querySelectorAll('[data-exception]')].map((row) => ({
        domain: row.querySelector('[data-domain]').value,
        match: row.querySelector('[data-match]').value,
        target: row.querySelector('[data-destination]').value,
      })),
      ...(!fixedRegions &&
        payload.target === 'mihomo' &&
        values.has('enableTagGroup') && {
          tagGroup: {
            name: values.get('tagGroupName'),
            maxMultiplier: values.get('tagGroupMultiplier'),
            countryCode: values.get('tagGroupCountry'),
            service: values.get('tagGroupService'),
            tag: values.get('tagGroupTag'),
            useForMedia: values.has('tagGroupMedia'),
          },
        }),
    };
    for (const field of [
      'enableTagGroup',
      'tagGroupName',
      'tagGroupMultiplier',
      'tagGroupCountry',
      'tagGroupService',
      'tagGroupTag',
      'tagGroupMedia',
    ])
      delete payload[field];
  }
  if ('legacyPipeline' in payload) {
    try {
      payload.legacyPipeline = payload.legacyPipeline.trim()
        ? JSON.parse(payload.legacyPipeline)
        : [];
    } catch {
      throw new Error('兼容处理步骤不是有效的 JSON');
    }
  }
  payload.pipeline = [...form.querySelectorAll('.pipeline-row')].map((row) => ({
    type: row.querySelector('[data-step-type]').value,
    value: row.querySelector('[data-step-value]').value,
    replacement: row.querySelector('[data-step-replacement]')?.value,
  }));
  if (form.dataset.kind === 'module' && payload.mode === 'native') payload.steps = payload.pipeline;
  return payload;
}

export function changeEditor(event, state) {
  const input = event.target;
  const form = input.closest('#edit-form');
  if (!form) return;
  if (input.matches('[data-step-type]'))
    input.closest('.pipeline-row').outerHTML = operationRow({ type: input.value }, state);
  if (input.matches('[data-route-service]'))
    serviceRoutingDrafts.get(form).set(input.dataset.routeService, input.value);
  if (input.matches('[data-destination]')) input.dataset.routeTarget = input.value;
  if (input.name === 'preset') {
    form.querySelector('[data-preset]').textContent =
      state.presets.find(({ id }) => id === input.value)?.description || '';
    const routes = serviceRoutingDrafts.get(form);
    for (const select of form.querySelectorAll('[data-destination]')) {
      select.innerHTML = exceptionDestinations(
        state.routing,
        input.value,
        select.dataset.routeTarget,
      );
    }
    form.querySelector('[data-route-services]').innerHTML = serviceRoutingFields(
      state.routing,
      input.value,
      routes,
    );
    for (const option of form.querySelectorAll('[data-optional-clash-layout]')) {
      option.hidden = input.value === FIXED_REGION_PRESET;
    }
  }
  if (input.name === 'limitRegions')
    form.querySelector('[data-if="region-options"]').hidden = !input.checked;
  if (input.name === 'target')
    form.querySelector('[data-if="clash"]').hidden = input.value !== 'mihomo';
  if (
    form.dataset.kind === 'profile' &&
    ['target', 'preset', 'enableTagGroup'].includes(input.name)
  ) {
    const fields = form.querySelector('[data-if="tag-group"]');
    const active =
      form.elements.enableTagGroup.checked &&
      form.elements.target.value === 'mihomo' &&
      form.elements.preset.value !== FIXED_REGION_PRESET;
    fields.hidden = !active;
    for (const field of fields.querySelectorAll('input,select')) field.disabled = !active;
  }
  if (input.name === 'kind' && form.dataset.kind === 'file')
    form.querySelector('[data-if="mihomo"]').hidden = input.value !== 'mihomo';
  const shareFormat = form.querySelector('[data-if="share-subscription"]');
  if (shareFormat && ['kind', 'platform', 'includeConfig'].includes(input.name)) {
    const { kind, resource, fileResource, platform, includeConfig } = form.elements;
    const file = kind.value === 'file';
    const qx = platform.value === 'qx';
    if (input === includeConfig) includeConfig.dataset.clashChecked = String(input.checked);
    shareFormat.hidden = file;
    form.querySelector('[data-if="share-file"]').hidden = !file;
    form.querySelector('[data-if="share-profile"]').hidden = file;
    resource.disabled = file;
    fileResource.disabled = !file;
    platform.disabled = file;
    includeConfig.disabled = file || qx;
    includeConfig.checked = !qx && includeConfig.dataset.clashChecked === 'true';
    form.querySelector('#share-format-hint').textContent = qx
      ? 'Quantumult X 支持分享节点订阅。'
      : '完整配置包含节点、策略组和分流规则。取消勾选则只分享节点。';
  }
  if (input.name === 'kind' && !shareFormat && ['sync', 'share'].includes(form.dataset.kind)) {
    form.elements.resource.innerHTML = options(
      (input.value === 'profile' ? state.profiles : state.files).map(({ id, name }) => [id, name]),
    );
  }
  if (input.name === 'mode' && form.dataset.kind === 'module') {
    const legacy = input.value === 'legacy';
    form.querySelector('[data-if="module-native"]').hidden = legacy;
    form.querySelector('[data-if="module-legacy"]').hidden = !legacy;
    for (const field of form.querySelectorAll('[data-step-value]')) field.disabled = legacy;
  }
}

export function editException(button, state) {
  if (button.dataset.exceptionAction === 'remove') button.closest('[data-exception]').remove();
  else {
    const form = button.closest('form');
    const rows = form.querySelector('[data-exceptions]');
    rows.insertAdjacentHTML('beforeend', exceptionRow({}, state, form.elements.preset.value));
    rows.lastElementChild.querySelector('input').focus();
  }
}

export function editPipeline(button, state) {
  const form = button.closest('form');
  const row = button.closest('.pipeline-row');
  switch (button.dataset.step) {
    case 'add': {
      const pipeline = form.querySelector('[data-pipeline]');
      pipeline.insertAdjacentHTML(
        'beforeend',
        operationRow({ type: state.operations[0].id }, state),
      );
      pipeline.lastElementChild.querySelector('[data-step-type]').focus();
      break;
    }
    case 'remove':
      row.remove();
      break;
    case 'up':
      if (row.previousElementSibling) row.previousElementSibling.before(row);
      break;
    case 'down':
      if (row.nextElementSibling) row.nextElementSibling.after(row);
      break;
  }
}

export function showText(dialog, title, content) {
  dialog.innerHTML = `<div class="dialog-head"><h2 id="dialog-title">${escape(title)}</h2>
    <button type="button" class="icon-button" data-action="close-editor" aria-label="关闭">${icon('x')}</button></div>
    <div class="dialog-body"><pre class="output">${escape(content)}</pre></div>
    <div class="dialog-foot"><span></span><button type="button" class="button primary" data-action="copy-output">${icon('copy')} 复制内容</button></div>`;
  dialog.showModal();
}
