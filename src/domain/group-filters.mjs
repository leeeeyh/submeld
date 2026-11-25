import { AppError } from './errors.mjs';
import { normalizeExitCityLabel } from './exit-regions.mjs';
import { MEDIA_CHECK_SERVICES } from './node-media.mjs';

const MEDIA_LABELS = { netflix: 'Netflix', disney: 'Disney+' };
const BUILT_IN = new Set([
  'DIRECT',
  'REJECT',
  'REJECT-DROP',
  'PASS',
  'GLOBAL',
  'COMPATIBLE',
  'DNS',
]);
const CONTROLS = /[\u0000-\u001f\u007f]/u;

export const GROUP_FILTER_FIELDS = [
  { id: 'source', label: '订阅来源名称', type: 'text' },
  { id: 'country', label: '出口国家或地区代码', type: 'text' },
  { id: 'city', label: '出口城市', type: 'text' },
  { id: 'protocol', label: '节点协议', type: 'text' },
  { id: 'tag', label: '节点标签', type: 'text' },
  { id: 'maxMultiplier', label: '最高倍率', type: 'number' },
  { id: 'minSuccessRate', label: '最低成功率 (%)', type: 'number' },
  { id: 'maxLatencyMs', label: '最高延迟中位数 (ms)', type: 'number' },
  { id: 'maxIpRisk', label: '最高 IPPure 风险分', type: 'number' },
  {
    id: 'residential',
    label: 'IPPure 家宽判定',
    type: 'select',
    options: [
      { value: 'yes', label: '家宽' },
      { value: 'no', label: '非家宽' },
    ],
  },
  {
    id: 'connectivity',
    label: '最近一次连通检测',
    type: 'select',
    options: [
      { value: 'success', label: '成功' },
      { value: 'failed', label: '失败' },
    ],
  },
  {
    id: 'media',
    label: '已确认可播放的服务',
    type: 'select',
    options: MEDIA_CHECK_SERVICES.map((value) => ({ value, label: MEDIA_LABELS[value] })),
  },
];

const fields = new Map(GROUP_FILTER_FIELDS.map((field) => [field.id, field]));

function record(value) {
  if (!value || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function text(value) {
  if (typeof value !== 'string' || CONTROLS.test(value)) return '';
  return value.normalize('NFC').trim();
}

function filterValue(field, value) {
  const fail = () => new AppError(`请填写有效的${field.label}`);
  if (field.type === 'select') {
    if (!field.options.some((option) => option.value === value)) throw fail();
    return value;
  }
  if (field.type === 'number') {
    const number =
      typeof value === 'string' && /^(?:\d+(?:\.\d*)?|\.\d+)$/u.test(value.trim())
        ? Number(value)
        : value;
    const max = ['minSuccessRate', 'maxIpRisk'].includes(field.id) ? 100 : Infinity;
    if (!Number.isFinite(number) || number < 0 || number > max) throw fail();
    return number;
  }

  const input = text(value);
  if (!input) throw fail();
  if (field.id === 'country') {
    if (!/^[A-Z]{2}$/iu.test(input)) throw fail();
    return input.toUpperCase();
  }
  if (field.id === 'protocol') {
    if (!/^[a-z0-9][a-z0-9+_-]*$/iu.test(input)) throw fail();
    return input.toLowerCase();
  }
  return input;
}

export function validateGroupFilters(input = {}) {
  if (!record(input)) throw new AppError('策略组筛选配置无效');
  return Object.fromEntries(
    Object.entries(input).map(([name, filter]) => {
      if (!text(name) || name.includes(',')) throw new AppError('策略组名称无效');
      if (
        !record(filter) ||
        !['all', 'any'].includes(filter.match) ||
        !Array.isArray(filter.conditions) ||
        !filter.conditions.length
      ) {
        throw new AppError('请选择条件的组合方式，并填写至少一条筛选条件');
      }
      const conditions = filter.conditions.map((condition) => {
        const field = fields.get(condition?.kind);
        if (!record(condition) || !field) throw new AppError('筛选条件无效');
        return { kind: field.id, value: filterValue(field, condition.value) };
      });
      return [name, { match: filter.match, conditions }];
    }),
  );
}

function sameText(actual, expected) {
  return text(actual).toLowerCase() === expected.toLowerCase();
}

function atMost(actual, maximum) {
  return Number.isFinite(actual) && actual >= 0 && actual <= maximum;
}

const predicates = {
  source: (node, value) => sameText(node.sourceName, value),
  country: (node, value) => sameText(node.countryCode, value),
  city: (node, value) =>
    sameText(
      normalizeExitCityLabel(node.countryCode, node.city),
      normalizeExitCityLabel(node.countryCode, value),
    ),
  protocol: (node, value) => sameText(node.protocol, value),
  tag: (node, value) => Array.isArray(node.tags) && node.tags.some((tag) => sameText(tag, value)),
  maxMultiplier: (node, value) => atMost(node.multiplier, value),
  minSuccessRate: (node, value) => {
    const rate = node.stability?.successRate;
    return Number.isFinite(rate) && rate <= 100 && rate >= value;
  },
  maxLatencyMs: (node, value) => atMost(node.stability?.medianMs, value),
  maxIpRisk: (node, value) => atMost(node.quality?.fraudScore, value),
  residential: (node, value) => node.quality?.isResidential === (value === 'yes'),
  connectivity: (node, value) => node.status === value,
  media: (node, value) => {
    const confirmation = node.media?.[value]?.confirmation;
    return Boolean(confirmation?.checkedAt) && !confirmation.stale;
  },
};

function groupGraph(groups, knownNames) {
  const choices = new Map(groups.map(({ name, proxies }) => [name, proxies ?? []]));
  const isNode = (name) =>
    typeof name === 'string' &&
    !BUILT_IN.has(name) &&
    !choices.has(name) &&
    (!knownNames || knownNames.has(name));

  function expand(names, from) {
    const visited = new Set([from]);
    const found = new Set();
    const pending = [...names].reverse();
    while (pending.length) {
      const name = pending.pop();
      if (isNode(name)) {
        found.add(name);
      } else if (!BUILT_IN.has(name) && choices.has(name) && !visited.has(name)) {
        visited.add(name);
        const children = choices.get(name);
        for (let index = children.length - 1; index >= 0; index -= 1) pending.push(children[index]);
      }
    }
    return [...found];
  }

  return { choices, expand, isNode };
}

export function summarizeGroupMembers(groups, knownNames) {
  const { expand } = groupGraph(groups, knownNames);
  return new Map(groups.map(({ name, proxies }) => [name, expand(proxies ?? [], name)]));
}

function matchesNode({ match, conditions }, metadata, name) {
  const node = metadata.get(name);
  if (!node) return false;
  const eligible = ({ kind, value }) => predicates[kind](node, value);
  return match === 'all' ? conditions.every(eligible) : conditions.some(eligible);
}

export function filterProxyGroups(groups, filters, metadata = new Map(), groupSelection) {
  if (!filters || !Object.keys(filters).length) return groups;
  const { choices, expand, isNode } = groupGraph(groups, metadata);
  const configured = (name) => Object.hasOwn(filters, name);
  const filtered = groups.map((group) => {
    if (!configured(group.name) || groupSelection?.has(group.name)) return group;
    const matches = (name) => matchesNode(filters[group.name], metadata, name);
    const proxies = [];
    const represented = new Set();
    for (const name of group.proxies ?? []) {
      if (name === 'DIRECT' && group.type === 'select' && !proxies.includes(name)) {
        proxies.push(name);
        continue;
      }
      const candidates = isNode(name) ? [name] : expand([name], group.name);
      const additional = candidates.filter((node) => !represented.has(node) && matches(node));
      if (!additional.length) continue;
      const children = choices.get(name);
      const preserve =
        children &&
        !configured(name) &&
        additional.length === children.length &&
        children.every(isNode);
      if (preserve) proxies.push(name);
      for (const node of additional) {
        if (!preserve) proxies.push(node);
        represented.add(node);
      }
    }
    return { ...group, proxies: represented.size ? proxies : ['REJECT'] };
  });
  if (!groupSelection?.size) return filtered;

  for (const [index, group] of filtered.entries()) {
    if (!groupSelection.has(group.name) || !configured(group.name)) continue;
    const members = summarizeGroupMembers(filtered, metadata);
    const eligible = (name) => {
      if (name === group.name) return false;
      const nodes = members.get(name);
      return (
        nodes?.length && nodes.every((node) => matchesNode(filters[group.name], metadata, node))
      );
    };
    const selected = group.proxies.filter(eligible);
    // Keep the existing direct option in its original position when there is an eligible route.
    const proxies = selected.length
      ? group.proxies.filter((name) => name === 'DIRECT' || selected.includes(name))
      : ['REJECT'];
    filtered[index] = { ...group, proxies };
  }
  return filtered;
}
