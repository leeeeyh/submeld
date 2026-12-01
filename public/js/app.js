import { request } from './api.js';
import * as views from './views.js';
import * as features from './features.js';
import { openGroupFilter } from './group-filters.js';
import { mountNodeStatus, nodeStatusPage } from './node-status.js';
import {
  changeEditor,
  drawEditor,
  editException,
  editPipeline,
  profileSourceFields,
  selectedProfileSources,
  serializeEditor,
  showText,
} from './forms.js';

const app = document.querySelector('#app');
const editor = document.querySelector('#editor');
const confirmation = document.querySelector('#confirmation');
const toast = document.querySelector('#toast');
const endpoints = {
  source: 'sources',
  profile: 'profiles',
  file: 'files',
  sync: 'sync',
  share: 'shares',
  module: 'modules',
};
const pages = {
  overview: (state, preview) => views.overview(state, preview),
  'node-status': nodeStatusPage,
  profiles: (state, preview) =>
    views.profiles(state, preview, features.publicationHistory, selectedProfileId),
  home: views.home,
  files: views.files,
  sync: views.syncPage,
  tools: (state) => views.toolsPage(state, features.backupPanel, features.archivePanel),
  shares: features.sharesPage,
  advanced: features.advancedPage,
  activity: views.activity,
};
let selectedProfileId = new URL(location.href).searchParams.get('profile') || 'default';
let state;
let preview;
let previewMessage = '';
let passwordRequired = false;
let timer;
let toastTimer;
let loadVersion = 0;
let selectedBackup = '';
let stopNodeStatus;
const profileMemberPages = new Map();
let profileNodes = new Map();

function view() {
  const key = location.hash.slice(1);
  return Object.hasOwn(pages, key) ? key : 'overview';
}

function notify(message, style = 'success') {
  window.clearTimeout(toastTimer);
  toast.innerHTML = `${views.icon(style === 'error' ? 'warning-circle' : 'check-circle')}<span>${views.escape(message)}</span>`;
  toast.dataset.style = style;
  toast.hidden = false;
  toastTimer = window.setTimeout(() => {
    toast.hidden = true;
  }, 4500);
}

function selectProfile(id) {
  selectedProfileId = id;
  profileMemberPages.clear();
  profileNodes.clear();
  const url = new URL(location.href);
  if (id === 'default') url.searchParams.delete('profile');
  else url.searchParams.set('profile', id);
  window.history.replaceState(null, '', url);
}

function renderProfileGroup(name) {
  const selector = `[data-profile-group="${CSS.escape(name)}"]`;
  const section = app.querySelector(selector);
  if (!section) return;
  const expanded = profileMemberPages.has(name);
  const toggle = section.querySelector('[data-action="toggle-group-members"]');
  const panel = section.querySelector('[data-group-members]');
  toggle?.setAttribute('aria-expanded', String(expanded));
  panel.hidden = !expanded;
  if (!expanded) {
    panel.replaceChildren();
    return;
  }
  const group = name === ''
    ? { name: '', members: [...profileNodes.keys()] }
    : preview.groups.find((item) => item.name === name);
  if (!group) return;
  const routesOpen = panel.querySelector('.profile-route-members')?.open;
  const detail = views.profileGroupDetails(
    group,
    profileNodes,
    profileMemberPages.get(name),
    routesOpen,
  );
  profileMemberPages.set(name, detail.page);
  panel.innerHTML = detail.markup;
  return panel;
}

function changeProfileGroupPage(name, delta, action) {
  if (!profileMemberPages.has(name)) return;
  profileMemberPages.set(name, Math.max(0, profileMemberPages.get(name) + delta));
  const panel = renderProfileGroup(name);
  const button = panel?.querySelector(`[data-action="${action}"]:enabled`);
  (button ?? panel?.querySelector('.profile-group-pagination button:enabled'))?.focus({
    preventScroll: true,
  });
}

function render() {
  const page = view();
  const button = document.activeElement?.closest('button[data-action]');
  const focused = button && [button.dataset.action, button.dataset.id];
  const alert =
    previewMessage && ['overview', 'profiles'].includes(page)
      ? `<div class="notice">预览失败：${views.escape(previewMessage)}</div>`
      : '';
  stopNodeStatus?.();
  app.innerHTML = views.shell(page, state, alert + pages[page](state, preview), passwordRequired);
  const nodeStatus = app.querySelector('#node-status-page');
  stopNodeStatus = nodeStatus ? mountNodeStatus(nodeStatus) : undefined;
  if (page === 'profiles') {
    profileNodes = new Map(
      (preview?.nodeDetails ?? preview?.nodes ?? []).map((node) => [node.name, node]),
    );
    if (!profileMemberPages.has('')) profileMemberPages.set('', 0);
    for (const name of profileMemberPages.keys()) renderProfileGroup(name);
    const list = app.querySelector('.profiles-nav');
    const selected = list?.querySelector('[aria-current="true"]');
    if (selected) {
      const container = list.getBoundingClientRect();
      const item = selected.getBoundingClientRect();
      if (item.top < container.top) list.scrollTop -= container.top - item.top;
      else if (item.bottom > container.bottom) list.scrollTop += item.bottom - container.bottom;
    }
  }
  const exitForm = app.querySelector('#ippure-exit-form');
  if (exitForm && !exitForm.elements.sourceId.disabled) void loadIpPureNodes(exitForm);
  const navigation = app.querySelector('.sidebar nav');
  const activeNav = navigation.querySelector('[aria-current="page"]');
  if (activeNav && navigation.scrollWidth > navigation.clientWidth) {
    navigation.scrollLeft = activeNav.offsetLeft - navigation.offsetLeft;
  }
  if (focused) {
    const [action, id] = focused;
    app
      .querySelector(
        `button[data-action="${CSS.escape(action)}"][data-id="${CSS.escape(id || '')}"]`,
      )
      ?.focus({ preventScroll: true });
  }
}

async function load({ live = false } = {}) {
  const version = ++loadVersion;
  const page = view();
  const next = await request('/api/state');
  let nextPreview = null;
  let nextError = '';
  if (['overview', 'profiles'].includes(page)) {
    const requested = page === 'profiles' ? selectedProfileId : 'default';
    const profile =
      next.profiles.find(({ id }) => id === requested) ??
      next.profiles.find(({ id }) => id === 'default');
    if (version !== loadVersion) return;
    if (page === 'profiles' && profile.id !== selectedProfileId) selectProfile(profile.id);
    const draft = page === 'profiles' && (!profile.active || profile.draft);
    try {
      nextPreview = await request(
        `/api/profiles/${profile.id}/preview${draft ? '?draft=true' : ''}`,
      );
    } catch (error) {
      nextError = error.message;
    }
  }
  if (version !== loadVersion) return;
  const changed =
    JSON.stringify([state, preview, previewMessage]) !==
    JSON.stringify([next, nextPreview, nextError]);
  state = next;
  preview = nextPreview;
  previewMessage = nextError;
  if (
    !live ||
    (changed &&
      !['tools', 'advanced', 'node-status'].includes(page) &&
      !editor.open &&
      !document.activeElement?.closest('form'))
  )
    render();
  poll();
}

function poll() {
  window.clearTimeout(timer);
  timer = window.setTimeout(
    async () => {
      try {
        await load({ live: true });
      } catch (error) {
        if (error.status === 401) app.innerHTML = views.login();
        else poll();
      }
    },
    state.batch || [...state.sources, ...state.profiles].some(({ busy }) => busy) ? 1200 : 15_000,
  );
}

async function boot() {
  try {
    const session = await request('/api/session');
    passwordRequired = session.passwordRequired;
    if (!session.authenticated) {
      app.innerHTML = views.login();
      return;
    }
    await load();
  } catch (error) {
    app.innerHTML = `<div class="initial"><p>${views.escape(error.message)}</p>${views.action('重新加载', 'arrows-clockwise', 'retry')}</div>`;
  }
}

async function copy(text, message = '已复制') {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
  } else {
    const target = document.createElement('textarea');
    target.value = text;
    target.className = 'clipboard';
    (editor.open ? editor : document.body).append(target);
    target.select();
    const success = document.execCommand('copy');
    target.remove();
    if (!success) {
      showText(editor, '手动复制', text);
      return;
    }
  }
  notify(message);
}

function shareUrl(path) {
  return new URL(path, state.publicBase || location.origin).href;
}

function openPanel(title, content) {
  editor.innerHTML = `<div class="dialog-head"><h2 id="dialog-title">${views.escape(title)}</h2>
    <button type="button" class="icon-button" data-action="close-editor" aria-label="关闭">${views.icon('x')}</button></div>
    <div class="dialog-body">${content}</div>`;
  editor.showModal();
}

async function backupDownload(form) {
  const response = await fetch('/api/archive/full', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(Object.fromEntries(new FormData(form))),
  });
  if (!response.ok) throw new Error((await response.json()).error || '备份失败');
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.download = 'submeld-backup.encrypted.json';
  link.href = url;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  form.reset();
  notify('已生成加密备份');
}

function showResult(form, html) {
  const result = form.querySelector('[data-tool-result]');
  result.innerHTML = html;
  result.hidden = false;
}

async function loadIpPureNodes(form) {
  const { sourceId, nodeIndex } = form.elements;
  const button = form.querySelector('button[type="submit"]');
  const progress = form.querySelector('.address-query-progress');
  const errorMessage = form.querySelector('.form-error');
  const retry = form.querySelector('[data-ippure-retry]');
  errorMessage.hidden = true;
  retry.hidden = true;
  form.querySelector('[data-tool-result]').hidden = true;
  button.disabled = true;
  nodeIndex.disabled = true;
  nodeIndex.replaceChildren(new Option('正在加载节点…', ''));
  sourceId.disabled = true;
  progress.textContent = '正在加载节点列表…';
  progress.hidden = false;
  try {
    const { nodes, version } = await request(
      `/api/advanced/ippure-nodes/${encodeURIComponent(sourceId.value)}`,
    );
    form.dataset.nodeVersion = version ?? '';
    const available = nodes.some(({ supported }) => supported);
    const placeholder = new Option(available ? '请选择节点' : '没有支持出口检测的节点', '');
    placeholder.disabled = true;
    nodeIndex.replaceChildren(
      placeholder,
      ...nodes.map(({ index, name, type, supported }) => {
        const option = new Option(`${name} · ${type}${supported ? '' : '（暂不支持）'}`, index);
        option.disabled = !supported;
        return option;
      }),
    );
    nodeIndex.value = '';
    nodeIndex.disabled = !available;
  } catch (error) {
    errorMessage.textContent = error.message;
    errorMessage.hidden = false;
    nodeIndex.replaceChildren(new Option('加载节点失败', ''));
    retry.hidden = false;
  } finally {
    progress.hidden = true;
    sourceId.disabled = false;
  }
}

function confirm(title, detail, label) {
  return new Promise((resolve) => {
    confirmation.innerHTML = `<form method="dialog">
      <div class="dialog-head"><h2 id="confirm-title">${views.escape(title)}</h2></div>
      <div class="dialog-body"><p>${views.escape(detail)}</p></div>
      <div class="dialog-foot"><span></span><div class="actions">
        <button type="submit" class="button" value="cancel" autofocus>取消</button>
        <button type="submit" class="button danger-solid" value="confirm">${views.escape(label)}</button>
      </div></div></form>`;
    confirmation.returnValue = '';
    confirmation.addEventListener('close', () => resolve(confirmation.returnValue === 'confirm'), {
      once: true,
    });
    confirmation.showModal();
  });
}

const actions = {
  retry: boot,
  reload: () => load(),
  async logout() {
    await request('/api/session', { method: 'DELETE' });
    window.clearTimeout(timer);
    await boot();
  },
  'toggle-group-members'(name) {
    if (profileMemberPages.has(name)) profileMemberPages.delete(name);
    else profileMemberPages.set(name, 0);
    renderProfileGroup(name);
  },
  'previous-group-members'(name) {
    changeProfileGroupPage(name, -1, 'previous-group-members');
  },
  'next-group-members'(name) {
    changeProfileGroupPage(name, 1, 'next-group-members');
  },
  'edit-group-filter'(name) {
    const group = preview?.groups?.find((item) => item.name === name);
    const fields = state.routing.groupFilterFields;
    if (!group || !fields?.length) return;
    const profileId = selectedProfileId;
    openGroupFilter(editor, group, fields, async (filter) => {
      await request(`/api/profiles/${profileId}/group-filter`, {
        method: 'POST',
        body: { name, filter },
      });
      editor.close();
      profileMemberPages.set(name, 0);
      notify(filter ? '已保存筛选草稿' : '已清除筛选草稿');
      await load().catch((error) => notify(error.message, 'error'));
    });
  },
  async 'select-profile'(id) {
    if (id === selectedProfileId) return;
    selectProfile(id);
    await load();
  },
  async 'copy-profile-config'(id) {
    const { id: copiedId } = await request(`/api/profiles/${id}/copy`, {
      method: 'POST',
      body: {},
    });
    selectProfile(copiedId);
    await load();
    const data = await request(`/api/profiles/${copiedId}`);
    drawEditor(editor, 'profile', copiedId, data, state);
    notify('副本已创建，可独立编辑并发布');
  },
  'share-profile'(id) {
    const profile = state.profiles.find((item) => item.id === id);
    drawEditor(
      editor,
      'share',
      '',
      {
        resource: id,
        platform: profile.target === 'QX' ? 'qx' : 'clash',
        includeConfig: profile.target === 'mihomo',
      },
      state,
    );
  },
  'edit-profile-sources'(id) {
    const profile = state.profiles.find((item) => item.id === id);
    openPanel(
      '选择订阅来源',
      `<form id="profile-sources-form" class="fields" data-id="${views.escape(id)}">
      ${profileSourceFields(profile.sources, state.sources)}
      <p class="field-note">保存草稿后，点击「校验并发布」更新订阅链接。</p>
      <p class="form-error" role="alert" hidden></p>
      <div class="actions">${views.action('取消', 'x', 'close-editor')}
        <button type="submit" class="button primary">保存草稿</button></div>
    </form>`,
    );
  },
  'close-editor': () => editor.close(),
  'copy-output': () => copy(editor.querySelector('.output').textContent, '已复制内容'),
  'copy-command': () => copy(state.home.command, '已复制连接命令'),
  'copy-profile': (id) =>
    copy(shareUrl(state.profiles.find((item) => item.id === id).path), '已复制订阅链接'),
  'copy-file': (id) =>
    copy(shareUrl(state.files.find((item) => item.id === id).path), '已复制文件链接'),
  'copy-sync': (id) => copy(state.jobs.find((item) => item.id === id).status.url, '已复制同步链接'),
  'download-profile'(id) {
    const link = document.createElement('a');
    link.href = state.profiles.find((item) => item.id === id).path;
    link.download = '';
    link.click();
  },
  async 'refresh-all'() {
    await request('/api/refresh', { method: 'POST' });
    await load();
    notify('已开始刷新订阅');
  },
  async 'refresh-source'(id) {
    await request(`/api/sources/${id}/refresh`, { method: 'POST' });
    await load();
  },
  async 'refresh-home'() {
    const { queued } = await request('/api/refresh/home', { method: 'POST' });
    await load();
    notify(queued ? '家宽订阅已加入刷新队列' : '没有启用的家宽订阅');
  },
  'source-details'(id) {
    const source = state.sources.find((item) => item.id === id);
    openPanel(source.name, features.sourceDiagnostics(source, state.operations));
  },
  async 'test-draft'(_id, button) {
    const form = button.closest('form');
    if (!form.reportValidity()) return;
    const source = form.dataset.kind === 'source';
    const result = form.querySelector('[data-draft-result]');
    result.hidden = false;
    result.textContent = source ? '正在检查订阅…' : '正在生成草稿预览…';
    try {
      const body = { id: form.dataset.id, ...serializeEditor(form) };
      const data = await request(`/api/${source ? 'sources' : 'profiles'}/preview`, {
        method: 'POST',
        body,
      });
      result.innerHTML = source
        ? features.sourceDiagnostics(data, state.operations)
        : features.profileDiagnostics(data, state.operations);
    } catch (error) {
      result.textContent = error.message;
    }
  },
  async 'check-home'() {
    await load();
    notify(
      state.home.online ? '家宽端口已接通。刷新订阅可验证实际拉取。' : '家宽端口未接通',
      state.home.online ? 'success' : 'error',
    );
  },
  async 'refresh-file'(id) {
    const result = await request(`/api/files/${id}/refresh`, { method: 'POST' });
    await load();
    notify(result.ok ? '文件刷新完成' : result.error, result.ok ? 'success' : 'error');
  },
  async 'preview-file'(id) {
    const { output } = await request(`/api/files/${id}/preview`);
    showText(editor, state.files.find((item) => item.id === id).name, output);
  },
  async 'rotate-profile'(id) {
    if (!(await confirm('重置分享链接', '已导入客户端的旧链接会立刻失效。', '重置链接'))) return;
    await request(`/api/profiles/${id}/rotate`, { method: 'POST' });
    await load();
    notify('已生成新链接');
  },
  async 'publish-profile'(id) {
    try {
      await request(`/api/profiles/${id}/publish`, { method: 'POST' });
      notify('已校验并发布');
    } finally {
      await load();
    }
  },
  async 'rollback-profile'(id, button) {
    if (
      !(await confirm(
        '恢复这个已发布版本',
        '恢复后会暂停自动发布，直到手动校验并发布新版本。',
        '回滚',
      ))
    )
      return;
    await request(`/api/profiles/${id}/rollback`, {
      method: 'POST',
      body: { versionId: button.dataset.version },
    });
    await load();
    notify('已恢复所选版本');
  },
  async 'rotate-file'(id) {
    if (!(await confirm('重置文件链接', '原有的文件链接会立即失效。', '重置链接'))) return;
    await request(`/api/files/${id}/rotate`, { method: 'POST' });
    await load();
    notify('已生成新链接');
  },
  async 'run-sync'(id) {
    const result = await request(`/api/sync/${id}/run`, { method: 'POST' });
    await load();
    notify(result.ok ? '同步完成' : result.error, result.ok ? 'success' : 'error');
  },
  async 'delete-item'(id, trigger) {
    const kind = trigger.dataset.kind;
    const profile = kind === 'profile' && state.profiles.find((item) => item.id === id);
    const title = profile ? `删除「${profile.name}」？` : '删除这条记录';
    const detail = profile
      ? '此配置及其版本历史会被删除，配置的下载链接会失效。'
      : '删除后需要重新添加。';
    if (!(await confirm(title, detail, '删除'))) return;
    await request(`/api/${endpoints[kind]}/${id}`, { method: 'DELETE' });
    editor.close();
    notify('已删除');
    await load();
  },
  async 'archive-item'(id, trigger) {
    if (
      !(await confirm(
        '归档这条记录',
        '归档期间停止刷新，关联的独立链接暂停访问，之后可以恢复。',
        '归档',
      ))
    )
      return;
    await request('/api/archived', { method: 'POST', body: { kind: trigger.dataset.kind, id } });
    editor.close();
    await load();
    notify('已移入归档');
  },
  async 'restore-archived'(id) {
    await request(`/api/archived/${id}/restore`, { method: 'POST' });
    await load();
    notify('已恢复到工作区');
  },
  async 'purge-archived'(id) {
    if (!(await confirm('永久删除这条归档', '删除后无法恢复。', '永久删除'))) return;
    await request(`/api/archived/${id}`, { method: 'DELETE' });
    await load();
    notify('已删除归档');
  },
  'copy-share': (id) =>
    copy(shareUrl(state.shares.find((item) => item.id === id).path), '已复制设备链接'),
  'copy-legacy-share': (id) =>
    copy(shareUrl(state.shares.find((item) => item.id === id).legacyPath), '已复制旧分享地址'),
  async 'toggle-share'(id) {
    const share = state.shares.find((item) => item.id === id);
    await request(`/api/shares/${id}`, { method: 'PUT', body: { enabled: !share.enabled } });
    await load();
    notify(share.enabled ? '已停用设备链接' : '已启用设备链接');
  },
  'preview-module'(id) {
    openPanel('试运行处理模块', features.modulePreviewForm());
    editor.querySelector('form').dataset.id = id;
  },
  async 'test-webhook'() {
    await request('/api/advanced/webhook', { method: 'POST' });
    notify('测试通知已发送');
  },
  'import-backup': () => document.querySelector('#archive-file')?.click(),
  'restore-backup': () => document.querySelector('#encrypted-file')?.click(),
  'reload-ippure-nodes': (_id, button) => loadIpPureNodes(button.form),
};

for (const kind of Object.keys(endpoints)) {
  actions[`new-${kind}`] = () => drawEditor(editor, kind, '', {}, state);
  actions[`edit-${kind}`] = async (id) => {
    const data = await request(`/api/${endpoints[kind]}/${id}`);
    drawEditor(editor, kind, id, data, state);
  };
}

document.addEventListener('click', async (event) => {
  const exception = event.target.closest('[data-exception-action]');
  if (exception) return editException(exception, state);
  const step = event.target.closest('button[data-step]');
  if (step) return editPipeline(step, state);
  const button = event.target.closest('button[data-action]');
  if (!button || !Object.hasOwn(actions, button.dataset.action)) return;
  button.disabled = true;
  try {
    await actions[button.dataset.action](button.dataset.id, button);
  } catch (error) {
    notify(error.message, 'error');
  } finally {
    button.disabled = false;
  }
});

document.addEventListener('change', async (event) => {
  const { target } = event;
  if (target.name === 'sourceScope' && target.form?.querySelector('[data-if="sources"]')) {
    target.form.querySelector('[data-if="sources"]').hidden = target.value === 'all';
    return;
  }
  if (target.closest('#edit-form')) return changeEditor(event, state);
  if (target.form?.id === 'ippure-exit-form') {
    if (target.name === 'sourceId') return loadIpPureNodes(target.form);
    target.form.querySelector('[data-tool-result]').hidden = true;
    target.form.querySelector('.form-error').hidden = true;
    target.form.querySelector('button[type="submit"]').disabled = !target.value;
    return;
  }
  if (target.form?.id === 'node-address-form' && ['sourceId', 'resolver'].includes(target.name)) {
    target.form.querySelector('[data-tool-result]').hidden = true;
    target.form.querySelector('.form-error').hidden = true;
  }
  if (target.id === 'convert-type') {
    const formats =
      target.value === 'rule'
        ? [
            ['Clash', 'Clash'],
            ['Surge', 'Surge'],
            ['QX', 'Quantumult X'],
            ['Loon', 'Loon'],
          ]
        : state.targets.filter(([key]) => key !== 'mihomo');
    const select = document.querySelector('#convert-target');
    select.replaceChildren(
      ...formats.map(([key, label, extra]) => {
        const option = new Option(label, key);
        option.disabled = Boolean(extra && !state.compatibility);
        return option;
      }),
    );
  }
  if (target.id === 'archive-file' && target.files[0]) {
    try {
      const backup = JSON.parse(await target.files[0].text());
      const plan = await request('/api/archive/preview', { method: 'POST', body: backup });
      const description = [features.countsText(plan.counts), ...(plan.warnings || [])].join('。');
      if (!(await confirm('确认导入设置', description, '导入记录'))) return;
      const result = await request('/api/archive/import', { method: 'POST', body: backup });
      notify(`已导入 ${features.countsText(result.counts)}`);
      await load();
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      target.value = '';
    }
  }
  if (target.id === 'encrypted-file' && target.files[0]) {
    selectedBackup = await target.files[0].text();
    target.value = '';
    openPanel('恢复加密备份', features.restoreBackupForm());
  }
});

const tools = {
  'full-backup-form': backupDownload,
  async 'full-restore-form'(form) {
    const body = { text: selectedBackup, passphrase: form.elements.passphrase.value };
    const plan = await request('/api/archive/full-restore', {
      method: 'POST',
      body: { ...body, preview: true },
    });
    const summary = features.countsText(plan.counts);
    if (
      !(await confirm(
        '恢复完整工作区',
        plan.requiresReplace ? `将替换现有工作区。恢复 ${summary}。` : `恢复 ${summary}。`,
        '确认恢复',
      ))
    )
      return;
    await request('/api/archive/full-restore', {
      method: 'POST',
      body: { ...body, replace: plan.requiresReplace },
    });
    editor.close();
    await load();
    notify('工作区已恢复');
  },
  async 'node-test-form'(form) {
    const body = Object.fromEntries(new FormData(form));
    body.names = body.names
      .split('\n')
      .map((name) => name.trim())
      .filter(Boolean);
    const result = await request('/api/advanced/node-test', { method: 'POST', body });
    showResult(form, features.testResults(result));
  },
  async 'node-address-form'(form) {
    const body = Object.fromEntries(new FormData(form));
    const controls = [form.elements.sourceId, form.elements.resolver];
    const progress = form.querySelector('.address-query-progress');
    form.querySelector('[data-tool-result]').hidden = true;
    for (const control of controls) control.disabled = true;
    progress.hidden = false;
    try {
      const result = await request('/api/advanced/node-addresses', {
        method: 'POST',
        body,
      });
      showResult(form, features.nodeAddressResults(result));
    } finally {
      progress.hidden = true;
      for (const control of controls) control.disabled = false;
    }
  },
  async 'ippure-exit-form'(form) {
    const { sourceId, nodeIndex } = form.elements;
    const body = {
      sourceId: sourceId.value,
      nodeIndex: Number(nodeIndex.value),
      version: form.dataset.nodeVersion || null,
    };
    const progress = form.querySelector('.address-query-progress');
    form.querySelector('[data-tool-result]').hidden = true;
    sourceId.disabled = true;
    nodeIndex.disabled = true;
    progress.textContent = '正在通过所选节点查询出口 IP…';
    progress.hidden = false;
    try {
      const result = await request('/api/advanced/ippure-exit', { method: 'POST', body });
      showResult(form, features.ipPureResults(result));
    } catch (error) {
      if (error.status === 409) {
        nodeIndex.replaceChildren(new Option('请重新加载节点', ''));
        form.querySelector('[data-ippure-retry]').hidden = false;
      }
      throw error;
    } finally {
      progress.hidden = true;
      sourceId.disabled = false;
      nodeIndex.disabled = nodeIndex.options.length === 1;
    }
  },
  async 'lookup-form'(form) {
    const body = Object.fromEntries(new FormData(form));
    const result = await request('/api/advanced/lookup', { method: 'POST', body });
    const country = result.country
      ? `${result.country.name} (${result.country.code})`
      : '无地区记录';
    const asn = result.asn ? `AS${result.asn.number} ${result.asn.organization}` : '无 ASN 记录';
    showResult(form, `${views.escape(country)} · ${views.escape(asn)}`);
  },
  async 'profile-sources-form'(form) {
    await request(`/api/profiles/${form.dataset.id}/sources`, {
      method: 'PUT',
      body: { sources: selectedProfileSources(new FormData(form)) },
    });
    editor.close();
    await load();
    notify('已保存订阅来源草稿');
  },
  async 'domain-form'(form) {
    const body = Object.fromEntries(new FormData(form));
    const result = await request(`/api/profiles/${form.dataset.id}/match`, {
      method: 'POST',
      body,
    });
    showResult(form, features.domainResult(result));
  },
  async 'module-preview-form'(form) {
    const body = Object.fromEntries(new FormData(form));
    const result = await request(`/api/modules/${form.dataset.id}/preview`, {
      method: 'POST',
      body,
    });
    showResult(
      form,
      `<p>${result.before} → ${result.after} 个节点</p><ul class="node-list">${result.nodes.map(({ name, type }) => `<li><span>${views.escape(name)}</span><code>${views.escape(type)}</code></li>`).join('')}</ul>`,
    );
  },
};

document.addEventListener('submit', async (event) => {
  const form = event.target;
  if (
    !['login-form', 'edit-form', 'convert-form'].includes(form.id) &&
    !Object.hasOwn(tools, form.id)
  )
    return;
  event.preventDefault();
  const button = form.querySelector('button[type="submit"]');
  const message = form.querySelector('.form-error');
  message.hidden = true;
  button.disabled = true;
  try {
    if (Object.hasOwn(tools, form.id)) {
      await tools[form.id](form);
    } else if (form.id === 'login-form') {
      await request('/api/session', {
        method: 'POST',
        body: Object.fromEntries(new FormData(form)),
      });
      await load();
    } else if (form.id === 'convert-form') {
      const { output } = await request('/api/convert', {
        method: 'POST',
        body: Object.fromEntries(new FormData(form)),
      });
      showText(editor, '转换结果', output);
    } else {
      const { kind, id } = form.dataset;
      const path = `/api/${endpoints[kind]}${id ? `/${id}` : ''}`;
      const body = serializeEditor(form);
      const saved = await request(path, { method: id ? 'PUT' : 'POST', body });
      if (kind === 'profile') selectProfile(saved.id);
      if (kind === 'source' && id && body.enabled)
        await request(`${path}/refresh`, { method: 'POST' });
      editor.close();
      notify(
        kind === 'source' && body.enabled
          ? '订阅已保存，开始刷新'
          : kind === 'profile' && id
            ? '草稿已保存，可以校验并发布'
            : '已保存',
      );
      await load();
    }
  } catch (error) {
    if (form.isConnected && (!form.closest('dialog') || editor.open)) {
      message.textContent = error.message;
      message.hidden = false;
    } else {
      notify(error.message, 'error');
    }
  } finally {
    button.disabled = form.id === 'ippure-exit-form' && !form.elements.nodeIndex.value;
  }
});

editor.addEventListener('close', () => {
  selectedBackup = '';
});

window.addEventListener('hashchange', () => {
  if (!state) return;
  if (view() !== 'node-status') {
    stopNodeStatus?.();
    stopNodeStatus = undefined;
  }
  load()
    .then(() => document.querySelector('#main')?.focus({ preventScroll: true }))
    .catch((error) => notify(error.message, 'error'));
});

await boot();
