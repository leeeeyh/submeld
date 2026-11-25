import { escape, icon } from './views.js';

const NUMBER_UNITS = {
  maxMultiplier: [0, undefined, 'any', '例如 1.5'],
  minSuccessRate: [0, 100, 'any', '0–100%'],
  maxLatencyMs: [0, undefined, 'any', '毫秒'],
  maxIpRisk: [0, 100, 'any', '0–100'],
};
const TEXT_HINTS = { country: '例如 JP', city: '例如 东京' };

function filterOption(value, label, selected) {
  return `<option value="${escape(value)}"${String(value) === String(selected) ? ' selected' : ''}>${escape(label)}</option>`;
}

function valueInput(field, value = '') {
  if (field.type === 'select') {
    return `<select data-filter-value required><option value="">请选择</option>${field.options
      .map((option) => filterOption(option.value, option.label, value))
      .join('')}</select>`;
  }
  if (field.type === 'number') {
    const [min, max, step, placeholder] = NUMBER_UNITS[field.id] ?? [
      undefined,
      undefined,
      'any',
      '',
    ];
    return `<input data-filter-value type="number" step="${step}"${min == null ? '' : ` min="${min}"`}${max == null ? '' : ` max="${max}"`} placeholder="${escape(placeholder)}" value="${escape(value)}" required>`;
  }
  return `<input data-filter-value type="text" spellcheck="false" placeholder="${escape(TEXT_HINTS[field.id] || '')}" value="${escape(value)}" required>`;
}

function conditionMarkup(fields, condition = {}) {
  const field = fields.find(({ id }) => id === condition.kind) ?? fields[0];
  return `<div class="group-filter-condition" data-group-condition>
    <label>条件<select data-filter-kind>${fields.map(({ id, label }) => filterOption(id, label, field.id)).join('')}</select></label>
    <label><span data-filter-value-label>${escape(field.label)}</span><span data-filter-value-field>${valueInput(field, condition.value)}</span></label>
    <button type="button" class="icon-button" data-group-filter-edit="remove" aria-label="移除此条件">${icon('x')}</button>
  </div>`;
}

export function openGroupFilter(dialog, group, fields, save) {
  const conditions = group.filter?.conditions?.length ? group.filter.conditions : [{}];
  dialog.innerHTML = `<form id="group-filter-form">
    <div class="dialog-head"><h2 id="dialog-title">筛选策略组 · ${escape(group.name)}</h2>
      <button type="button" class="icon-button" data-action="close-editor" aria-label="关闭">${icon('x')}</button></div>
    <div class="dialog-body fields">
      <label>匹配方式<select name="match">${filterOption('all', '满足全部条件', group.filter?.match ?? 'all')}${filterOption('any', '满足任一条件', group.filter?.match)}</select></label>
      <div class="fields" data-group-conditions>${conditions.map((condition) => conditionMarkup(fields, condition)).join('')}</div>
      <div class="actions"><button type="button" class="button compact" data-group-filter-edit="add">${icon('plus')} 添加条件</button></div>
      ${
        group.groupSelection
          ? `<small>线路组内的每个可用节点都符合所选条件组合时，才保留该线路组。要筛选单个节点，请编辑对应地区组、「手动选择」或「自动选择」的筛选。</small>
      <small>没有匹配线路组时，此组拒绝连接。</small>`
          : '<small>筛选不到节点时，该组拒绝连接。</small>'
      }
      <small>使用「校验并发布」后，客户端才会收到新配置。</small>
      <small>IPPure 条件只匹配已有对应检测结果的节点。</small>
      <p class="form-error" hidden role="alert"></p>
    </div>
    <div class="dialog-foot">
      <button type="button" class="button quiet" data-group-filter-edit="clear"${group.filter ? '' : ' hidden'}>清除筛选</button>
      <div class="actions"><button type="button" class="button" data-action="close-editor">取消</button>
        <button type="submit" class="button primary">保存筛选</button></div>
    </div></form>`;
  const form = dialog.querySelector('form');
  const rows = form.querySelector('[data-group-conditions]');
  const add = form.querySelector('[data-group-filter-edit="add"]');
  const error = form.querySelector('.form-error');
  let saving = false;

  async function submit(filter) {
    if (saving) return;
    saving = true;
    error.hidden = true;
    const buttons = [...form.querySelectorAll('button')].filter((button) => !button.disabled);
    for (const button of buttons) button.disabled = true;
    try {
      await save(filter);
    } catch (failure) {
      error.textContent = failure.message;
      error.hidden = false;
    } finally {
      saving = false;
      for (const button of buttons) button.disabled = false;
    }
  }

  form.addEventListener('click', (event) => {
    const button = event.target.closest('[data-group-filter-edit]');
    if (!button || saving) return;
    if (button.dataset.groupFilterEdit === 'add') {
      rows.insertAdjacentHTML('beforeend', conditionMarkup(fields));
      rows.lastElementChild.querySelector('[data-filter-kind]').focus();
    } else if (button.dataset.groupFilterEdit === 'remove') {
      button.closest('[data-group-condition]').remove();
      add.focus();
    } else if (button.dataset.groupFilterEdit === 'clear') {
      void submit(null);
    }
  });
  form.addEventListener('change', ({ target }) => {
    if (!target.matches('[data-filter-kind]')) return;
    const row = target.closest('[data-group-condition]');
    const field = fields.find(({ id }) => id === target.value);
    row.querySelector('[data-filter-value-label]').textContent = field.label;
    row.querySelector('[data-filter-value-field]').innerHTML = valueInput(field);
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const conditions = [...rows.children].map((row) => {
      const input = row.querySelector('[data-filter-value]');
      return {
        kind: row.querySelector('[data-filter-kind]').value,
        value: input.type === 'number' ? input.valueAsNumber : input.value.trim(),
      };
    });
    if (!conditions.length || conditions.some(({ value }) => value === '' || Number.isNaN(value))) {
      error.textContent = '请填写至少一项完整条件，或清除已有筛选。';
      error.hidden = false;
      return;
    }
    void submit({ match: form.elements.match.value, conditions });
  });

  dialog.showModal();
  form.elements.match.focus();
}
