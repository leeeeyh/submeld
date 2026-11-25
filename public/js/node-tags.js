import { request } from './api.js';
import { escape, timestamp } from './views.js';

export const STREAMING_SERVICES = {
  netflix: 'Netflix',
  disney: 'Disney+',
  youtube: 'YouTube',
};

const PROBE_STATES = {
  reachable: ['TLS 可达', 'positive'],
  catalog: ['目录线索', 'positive'],
  restricted: ['受限', 'warning'],
  unknown: ['未判定', 'neutral'],
  failed: ['请求失败', 'warning'],
};
const percentage = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 });
const names = new Intl.DisplayNames(['zh-CN'], { type: 'region' });

function streamingMarkup(row, service, label) {
  const { probe, confirmation } = row.attributes?.media?.[service] || {};
  const [state, style] = PROBE_STATES[probe?.status] || ['未测', 'neutral'];
  const tested = probe?.stale ? `${state}（旧）` : state;
  const played = confirmation ? ` · ${confirmation.stale ? '曾确认' : '已确认播放'}` : '';
  return `<button type="button" class="node-tag ${probe?.stale ? 'neutral' : style}" data-node-action="playback"
    data-node-id="${escape(row.id)}" data-service="${service}" aria-haspopup="dialog">${label} ${tested}${played}</button>`;
}

export function nodeTagsMarkup(row) {
  const { multiplier, tags = [], stability } = row.attributes || {};
  const samples = stability?.samples || 0;
  const stabilityLabel = Number.isFinite(stability?.successRate)
    ? `稳定性 ${percentage.format(stability.successRate / 100)} · ${samples} 次`
    : '稳定性待测';
  return `<div class="node-tag-list">
    <span class="node-tag neutral" title="从节点名称识别">${Number.isFinite(multiplier) ? `倍率 ${escape(multiplier)}×` : '倍率未识别'}</span>
    ${Object.entries(STREAMING_SERVICES).map(([service, label]) => streamingMarkup(row, service, label)).join('')}
    ${row.mediaState === 'queued' || row.mediaState === 'running'
      ? `<span class="node-tag neutral">${row.mediaState === 'queued' ? '流媒体检测排队中' : '流媒体检测中'}</span>` : ''}
    <span class="node-tag neutral" title="最近 24 小时的出口检测">${escape(stabilityLabel)}${Number.isFinite(stability?.medianMs) ? ` · 中位 ${escape(stability.medianMs)} ms` : ''}</span>
    ${tags.map((tag) => `<span class="node-tag manual">${escape(tag)}</span>`).join('')}
    <button type="button" class="node-tag node-tag-edit" data-node-action="edit-tags" data-node-id="${escape(row.id)}"
      aria-label="编辑 ${escape(row.name)} 的手动标签" aria-haspopup="dialog">${tags.length ? '编辑标签' : '添加标签'}</button>
  </div>`;
}

export function countryKey(row) {
  if (row.attributes?.countryCode) return `code:${row.attributes.countryCode}`;
  return row.country ? `name:${row.country}` : '';
}

export function countryLabel(row) {
  const code = row.attributes?.countryCode;
  if (code && /^[A-Z]{2}$/.test(code)) return names.of(code);
  return row.country || code;
}

export function hasPlayback(row, filter) {
  const services = filter === 'any' ? Object.keys(STREAMING_SERVICES) : [filter];
  return services.some((service) => {
    const confirmation = row.attributes?.media?.[service]?.confirmation;
    return Boolean(confirmation && !confirmation.stale);
  });
}

export function nodeTagDialogMarkup() {
  return `<dialog class="node-tag-dialog" data-node-tag-dialog aria-labelledby="node-tag-dialog-title">
    <form>
      <header class="dialog-head"><h2 id="node-tag-dialog-title"></h2></header>
      <div class="dialog-body fields" data-node-tag-dialog-body></div>
      <footer class="dialog-foot">
        <p class="form-error" data-node-tag-dialog-error role="alert" hidden></p>
        <div class="actions">
          <button class="button" type="button" data-node-tag-dialog-close>关闭</button>
          <button class="button primary" type="submit">保存</button>
        </div>
      </footer>
    </form>
  </dialog>`;
}

function timeMarkup(value) {
  return value ? `<time datetime="${escape(value)}">${escape(timestamp(value))}</time>` : '—';
}

function playbackMarkup(row, service) {
  const { probe, confirmation } = row.attributes?.media?.[service] || {};
  const [state] = PROBE_STATES[probe?.status] || ['未检测'];
  return `<p><strong>${escape(row.name)}</strong></p>
    <dl class="node-tag-evidence">
      <dt>自动探测</dt><dd>${state}${probe?.stale ? '（结果已过期）' : ''}</dd>
      ${probe ? `<dt>检测时间</dt><dd>${timeMarkup(probe.checkedAt)}</dd>` : ''}
      ${probe?.detail ? `<dt>检测详情</dt><dd>${escape(probe.detail)}</dd>` : ''}
      <dt>手动确认</dt><dd>${confirmation ? `已记录${confirmation.stale ? '（需重新确认）' : ''} · ${timeMarkup(confirmation.checkedAt)}` : '未记录'}</dd>
    </dl>
    <small>自动检测只验证到服务的 TLS 连通性。请先在代理客户端切换到此节点，打开对应服务播放视频，再在这里记录结果。</small>
    <label class="node-tag-check"><input type="checkbox" name="confirmed"${confirmation ? ' checked' : ''}>我已用此节点成功播放</label>
    <label>播放地区（可选）<input name="region" value="${escape(confirmation?.region || '')}"
      maxlength="50" placeholder="例如 日本或 JP"></label>`;
}

function editTagsMarkup(rows) {
  const tags = rows.length === 1 ? rows[0].attributes?.tags || [] : [];
  const extra = rows.length === 1
    ? `<p><strong>${escape(rows[0].name)}</strong></p>`
    : `<p>应用到选中的 ${rows.length} 个节点。</p>
      <label>操作<select name="operation"><option value="add">添加标签</option><option value="remove">移除标签</option></select></label>`;
  return `${extra}<label>手动标签<textarea name="tags" rows="4" placeholder="日常&#10;备用&#10;家宽">${escape(tags.join('\n'))}</textarea></label>
    <small>每行一个标签。${rows.length === 1 ? '清空后保存会移除此节点的所有手动标签。' : ''}</small>`;
}

function mediaMarkup(rows) {
  return `<p>为选中的 ${rows.length} 个节点检测到这些服务的 TLS 连通性。</p>
    <fieldset class="node-tag-streaming-choices"><legend>选择服务</legend>
      ${Object.entries(STREAMING_SERVICES).map(([service, name]) => `<label class="node-tag-check"><input type="checkbox" name="services" value="${service}" checked>${name}</label>`).join('')}
    </fieldset>
    <small>服务可看到探测连接的出口地址。实际播放请在对应服务的标签中手动记录。</small>`;
}

export function mountNodeTagDialog(dialog, { onSaved, onClose }) {
  const form = dialog.querySelector('form');
  const title = dialog.querySelector('h2');
  const body = dialog.querySelector('[data-node-tag-dialog-body]');
  const error = dialog.querySelector('[data-node-tag-dialog-error]');
  const close = dialog.querySelector('[data-node-tag-dialog-close]');
  const save = dialog.querySelector('[type="submit"]');
  let current;
  let submitting = false;

  function showError(message = '') {
    error.textContent = message;
    error.hidden = !message;
  }

  function open({ mode, rows, service, trigger }) {
    if (!rows.length || dialog.open || submitting) return;
    current = { mode, rows, service, trigger };
    if (mode === 'playback') {
      title.textContent = `${STREAMING_SERVICES[service]} · 播放记录`;
      body.innerHTML = playbackMarkup(rows[0], service);
    } else if (mode === 'media') {
      title.textContent = '检测流媒体连通性';
      body.innerHTML = mediaMarkup(rows);
    } else {
      title.textContent = '编辑手动标签';
      body.innerHTML = editTagsMarkup(rows);
    }
    showError();
    save.textContent = mode === 'media' ? '开始检测' : '保存';
    dialog.showModal();
  }

  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', (event) => {
    if (submitting) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    onClose(current?.trigger);
    current = undefined;
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitting || !current) return;
    const { mode, rows, service } = current;
    const values = new FormData(form);
    const payload = { nodeIds: rows.map(({ id }) => id) };
    if (mode === 'playback') {
      const confirmed = values.has('confirmed');
      const region = String(values.get('region') || '').trim();
      payload.playback = { service, confirmed, ...(confirmed && region && { region }) };
    } else if (mode === 'media') {
      payload.services = values.getAll('services');
      if (!payload.services.length) return showError('请选择至少一项流媒体服务。');
    } else {
      const tags = String(values.get('tags') || '').split('\n').map((tag) => tag.trim()).filter(Boolean);
      payload.tags = [...new Set(tags)];
      payload.operation = values.get('operation') || 'replace';
      if (!payload.tags.length && payload.operation !== 'replace') return showError('请填写要添加或移除的标签。');
    }
    showError();
    submitting = true;
    close.disabled = true;
    save.disabled = true;
    try {
      const result = await request(`/api/advanced/node-status/${mode === 'media' ? 'media' : 'tags'}`, {
        method: 'POST',
        body: payload,
      });
      if (dialog.isConnected) {
        dialog.close();
        void onSaved(mode, result);
      }
    } catch (failure) {
      showError(failure.message);
    } finally {
      submitting = false;
      close.disabled = false;
      save.disabled = false;
    }
  });
  return { open };
}
