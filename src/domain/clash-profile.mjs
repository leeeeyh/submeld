import { stringify } from 'yaml';
import { AppError } from './errors.mjs';
import { canonicalValue } from './node-identity.mjs';
import { MEDIA_SERVICES } from './node-media.mjs';
import { QX_INTERNATIONAL_SITE, QX_SERVICES } from './qx-routing.mjs';
import { REGIONS, regionOf } from './regions.mjs';

export const PRESETS = [
  {
    id: 'smart',
    label: '智能分流',
    description: '国内直连，海外代理。AI、Telegram 和流媒体可单独选节点。',
  },
  {
    id: 'qx',
    label: 'QX 风格分流',
    description:
      '按服务分组，Apple、Microsoft 与测速默认直连。已识别的国际流量走代理，未匹配流量默认直连。',
  },
  { id: 'proxy', label: '代理优先', description: '局域网直连，其余流量统一交给代理组。' },
];

const AUTO = '自动测速';
const SELECT = '节点选择';
const OVERSEAS = '海外代理';
const FAILOVER = '故障切换';
export const ROUTING_TARGETS = [
  ['proxy', OVERSEAS],
  ['select', SELECT],
  ['auto', AUTO],
  ['failover', FAILOVER],
  ['direct', '直连'],
  ...REGIONS.map(({ code, name }) => [code, name]),
];
const SMART_SERVICES = [
  {
    id: 'ai',
    name: 'AI 服务',
    defaultTarget: 'proxy',
    domains: [
      'openai.com',
      'chatgpt.com',
      'oaistatic.com',
      'oaiusercontent.com',
      'anthropic.com',
      'claude.ai',
      'gemini.google.com',
      'generativelanguage.googleapis.com',
    ],
  },
  {
    id: 'telegram',
    name: 'Telegram',
    defaultTarget: 'proxy',
    domains: [
      'telegram.org',
      'telegram.me',
      't.me',
      'telegra.ph',
      'tdesktop.com',
      'telegram-cdn.org',
    ],
  },
  {
    id: 'media',
    name: '流媒体',
    defaultTarget: 'proxy',
    domains: [
      'youtube.com',
      'youtu.be',
      'googlevideo.com',
      'ytimg.com',
      'netflix.com',
      'nflxvideo.net',
      'nflximg.net',
      'disneyplus.com',
      'bamgrid.com',
      'spotify.com',
      'scdn.co',
      'twitch.tv',
    ],
  },
];
const PRESET_SERVICES = {
  smart: SMART_SERVICES,
  proxy: [],
  qx: [
    { ...SMART_SERVICES[0], geosites: ['category-ai-!cn'] },
    { ...SMART_SERVICES[1], geosites: ['telegram'] },
    ...QX_SERVICES,
  ],
};
export const ROUTING_SERVICES_BY_PRESET = Object.fromEntries(
  Object.entries(PRESET_SERVICES).map(([preset, services]) => [
    preset,
    services.map(({ id, name }) => [id, name]),
  ]),
);
export const ROUTING_SERVICES = ROUTING_SERVICES_BY_PRESET.smart;
const STREAMING_GROUPS = new Set(['youtube', 'netflix', 'disney', 'tiktok', 'spotify', 'media']);
const RESERVED = new Set([
  'DIRECT',
  'REJECT',
  'REJECT-DROP',
  'PASS',
  'GLOBAL',
  'COMPATIBLE',
  'DNS',
  AUTO,
  SELECT,
  OVERSEAS,
  FAILOVER,
  ...SMART_SERVICES.map(({ name }) => name),
]);

function reservedForPreset(preset) {
  return new Set([...RESERVED, ...(PRESET_SERVICES[preset] ?? []).map(({ name }) => name)]);
}
const PRIVATE_RULES = [
  'DOMAIN-SUFFIX,localhost,DIRECT',
  'DOMAIN-SUFFIX,local,DIRECT',
  'DOMAIN-SUFFIX,lan,DIRECT',
  'IP-CIDR,10.0.0.0/8,DIRECT,no-resolve',
  'IP-CIDR,172.16.0.0/12,DIRECT,no-resolve',
  'IP-CIDR,192.168.0.0/16,DIRECT,no-resolve',
  'IP-CIDR,127.0.0.0/8,DIRECT,no-resolve',
  'IP-CIDR,169.254.0.0/16,DIRECT,no-resolve',
  'IP-CIDR,100.64.0.0/10,DIRECT,no-resolve',
  'IP-CIDR6,::1/128,DIRECT,no-resolve',
  'IP-CIDR6,fc00::/7,DIRECT,no-resolve',
  'IP-CIDR6,fe80::/10,DIRECT,no-resolve',
];
const TELEGRAM_RANGES = [
  'IP-CIDR,91.108.4.0/22,Telegram,no-resolve',
  'IP-CIDR,91.108.8.0/22,Telegram,no-resolve',
  'IP-CIDR,91.108.12.0/22,Telegram,no-resolve',
  'IP-CIDR,91.108.16.0/22,Telegram,no-resolve',
  'IP-CIDR,91.108.20.0/22,Telegram,no-resolve',
  'IP-CIDR,91.108.56.0/22,Telegram,no-resolve',
  'IP-CIDR,149.154.160.0/20,Telegram,no-resolve',
  'IP-CIDR6,2001:b28:f23d::/48,Telegram,no-resolve',
];
const DOMAIN_NAMES = [
  'baidu.com',
  'qq.com',
  'wechat.com',
  'weixin.com',
  'taobao.com',
  'tmall.com',
  'jd.com',
  'alipay.com',
  'alicdn.com',
  'aliyun.com',
  'bilibili.com',
  'hdslb.com',
  'douyin.com',
  'douban.com',
  'xiaohongshu.com',
  'zhihu.com',
  '163.com',
  'sina.com',
  'weibo.com',
  'mi.com',
  'xiaomi.com',
  'huawei.com',
  'meituan.com',
  'dianping.com',
  'pinduoduo.com',
  'iqiyi.com',
  'youku.com',
  'amap.com',
  'dingtalk.com',
  'bytedance.com',
];

function resolveDialers(nodes, aliases, earlier) {
  const next = new Map();
  for (const node of nodes) {
    const dialer = node['dialer-proxy'];
    next.set(node.name, dialer && dialer !== 'DIRECT' ? aliases.get(dialer) || '' : null);
  }

  const resolved = new Map();
  for (const node of nodes) {
    const visited = new Set();
    let name = node.name;
    let valid;
    while (!visited.has(name)) {
      if (resolved.has(name)) {
        valid = resolved.get(name);
        break;
      }
      if (!next.has(name)) {
        valid = earlier.has(name);
        break;
      }
      visited.add(name);
      const target = next.get(name);
      if (target === null) {
        valid = true;
        break;
      }
      name = target;
    }
    for (const visitedName of visited) resolved.set(visitedName, Boolean(valid));
  }

  return nodes
    .filter(({ name }) => resolved.get(name))
    .map((node) => {
      const target = next.get(node.name);
      return target ? { ...node, 'dialer-proxy': target } : node;
    });
}

export function mergeNodes(batches, preset) {
  const used = reservedForPreset(preset);
  const identity = new Map();
  const available = new Set();
  const merged = [];
  for (const { name: sourceName, nodes } of batches) {
    const aliases = new Map();
    const scoped = [];
    for (const { name, ...data } of nodes) {
      const fingerprint = data['dialer-proxy'] ? null : JSON.stringify(canonicalValue(data));
      if (fingerprint && identity.has(fingerprint)) {
        aliases.set(name, identity.get(fingerprint));
        continue;
      }
      const preferred = name.trim() || '未命名节点';
      const suffixed = `${preferred} · ${sourceName}`;
      let label = preferred;
      let suffix = 2;
      if (used.has(label)) label = suffixed;
      while (used.has(label)) label = `${suffixed} ${suffix++}`;
      used.add(label);
      aliases.set(name, label);
      if (fingerprint) identity.set(fingerprint, label);
      scoped.push({ name: label, ...data });
    }
    for (const node of resolveDialers(scoped, aliases, available)) {
      merged.push(node);
      available.add(node.name);
    }
  }
  return merged;
}

function testGroup(name, proxies) {
  return {
    name,
    type: 'url-test',
    proxies,
    url: 'https://www.gstatic.com/generate_204',
    interval: 300,
    tolerance: 50,
    lazy: true,
  };
}

export function normalizeDomain(input) {
  if (typeof input !== 'string' || input.length > 253) throw new AppError('请填写有效的域名');
  try {
    const url = new URL(`https://${input.trim().replace(/\.$/, '')}`);
    if (
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      url.port ||
      url.username ||
      url.password ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(
        url.hostname,
      )
    ) {
      throw new Error('invalid domain');
    }
    return url.hostname;
  } catch {
    throw new AppError('请填写有效的域名');
  }
}

function validateTagGroup(value, preset) {
  if (value == null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError('标签策略组配置无效');
  }
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  if (!name || name.length > 80 || /[,\x00-\x1f\x7f]/u.test(name)) {
    throw new AppError('策略组名称应为 1 至 80 个字符，不能包含逗号或控制字符');
  }
  const reserved = [
    ...reservedForPreset(preset),
    ...REGIONS.map(({ flag, name }) => `${flag} ${name}测速`),
  ];
  if (reserved.some((item) => item.toLowerCase() === name.toLowerCase())) {
    throw new AppError('标签策略组名称与现有策略组重名');
  }

  const rawMultiplier = value.maxMultiplier;
  const maxMultiplier =
    rawMultiplier == null || (typeof rawMultiplier === 'string' && !rawMultiplier.trim())
      ? null
      : typeof rawMultiplier === 'string' || typeof rawMultiplier === 'number'
        ? Number(rawMultiplier)
        : NaN;
  if (maxMultiplier !== null && (!Number.isFinite(maxMultiplier) || maxMultiplier < 0)) {
    throw new AppError('最高倍率应为 0 或更大的数字');
  }
  const countryCode = value.countryCode ?? '';
  if (
    typeof countryCode !== 'string' ||
    (countryCode.trim() && !/^[A-Z]{2}$/i.test(countryCode.trim()))
  ) {
    throw new AppError('请输入两位地区代码，例如 JP、HK 或 US');
  }
  const service = value.service ?? '';
  if (service !== '' && !MEDIA_SERVICES.includes(service)) {
    throw new AppError('请选择可验证播放状态的服务');
  }
  const tag = value.tag ?? '';
  if (typeof tag !== 'string' || tag.length > 40 || /[\x00-\x1f\x7f]/u.test(tag)) {
    throw new AppError('手动标签应为 40 个字符以内');
  }
  if (maxMultiplier == null && !countryCode.trim() && !service && !tag.trim()) {
    throw new AppError('请为标签策略组填写至少一个筛选条件');
  }
  return {
    name,
    maxMultiplier,
    countryCode: countryCode.trim().toUpperCase(),
    service,
    tag: tag.trim().normalize('NFC'),
    useForMedia: value.useForMedia === true,
  };
}

export function matchesTagGroup(group, attributes) {
  if (!attributes) return false;
  if (
    group.maxMultiplier != null &&
    (!Number.isFinite(attributes.multiplier) ||
      attributes.multiplier < 0 ||
      attributes.multiplier > group.maxMultiplier)
  )
    return false;
  if (group.countryCode && attributes.countryCode?.toUpperCase() !== group.countryCode)
    return false;
  if (group.service) {
    const confirmation = attributes.media?.[group.service]?.confirmation;
    if (!confirmation?.checkedAt || confirmation.stale) return false;
  }
  return (
    !group.tag ||
    Boolean(attributes.tags?.some((tag) => tag.toLowerCase() === group.tag.toLowerCase()))
  );
}

export function validateRouting(input = {}, preset = 'smart') {
  const {
    services = {},
    regions = null,
    failover = false,
    exceptions = [],
    tagGroup: inputGroup,
  } = input ?? {};
  const tagGroup = validateTagGroup(inputGroup, preset);
  const validTarget = (target) => ROUTING_TARGETS.some(([value]) => value === target);
  if (
    regions !== null &&
    (!Array.isArray(regions) ||
      regions.some((region) => !REGIONS.some(({ code }) => code === region)))
  ) {
    throw new AppError('地区测速选项无效');
  }
  if (!Array.isArray(exceptions) || exceptions.length > 100)
    throw new AppError('最多可以设置 100 条域名例外');
  const overrides = Object.fromEntries(
    (PRESET_SERVICES[preset] ?? []).flatMap(({ id }) => {
      const target = services?.[id];
      if (target == null || target === '') return [];
      if (!validTarget(target)) throw new AppError('服务默认线路无效');
      return [[id, target]];
    }),
  );
  return {
    services: overrides,
    regions: regions && [...new Set(regions)],
    failover: Boolean(failover),
    ...(tagGroup && { tagGroup }),
    exceptions: exceptions.map((item) => {
      if (!validTarget(item?.target) || !['exact', 'suffix'].includes(item.match)) {
        throw new AppError('域名例外的匹配方式或线路无效');
      }
      return { domain: normalizeDomain(item.domain), match: item.match, target: item.target };
    }),
  };
}

export function explainDomain(rules, input) {
  const hostname = normalizeDomain(input);
  const unresolved = [];
  for (const rule of rules) {
    const [type, value, target] = rule.split(',');
    if (type === 'GEOSITE' || type === 'GEOIP') unresolved.push(type);
    if (
      (type === 'DOMAIN' && value === hostname) ||
      (type === 'DOMAIN-SUFFIX' && (value === hostname || hostname.endsWith(`.${value}`))) ||
      (type === 'DOMAIN-KEYWORD' && hostname.includes(value))
    ) {
      return { hostname, rule, target, unresolved };
    }
    if (type === 'MATCH') return { hostname, rule, target: value, unresolved };
  }
  return { hostname, rule: null, target: null, unresolved };
}

export function buildClash(nodes, preset, { regions = true, routing = {}, taggedNodes = [] } = {}) {
  const targets = nodes.map(({ name }) => name);
  const regional = new Map();
  const reserved = reservedForPreset(preset);
  const occupied = new Set([...targets, ...reserved]);
  if (regions) {
    for (const node of nodes) {
      const region = regionOf(node.name);
      if (!region || (routing.regions && !routing.regions.includes(region.code))) continue;
      const label = `${region.flag} ${region.name}测速`;
      if (!occupied.has(label)) {
        if (!regional.has(label)) regional.set(label, []);
        regional.get(label).push(node.name);
      }
    }
  }
  const group = routing.tagGroup;
  if (group && occupied.has(group.name)) throw new AppError('标签策略组名称与现有节点重名');
  const matches = new Set(taggedNodes);
  const tagMembers = group ? targets.filter((name) => matches.has(name)) : [];
  const tagGroup = tagMembers.length
    ? { name: group.name, type: 'select', proxies: tagMembers }
    : null;
  const selectors = [
    AUTO,
    ...(routing.failover ? [FAILOVER] : []),
    ...regional.keys(),
    ...(tagGroup ? [tagGroup.name] : []),
    ...targets,
  ];
  const destination = (id) => {
    const builtIn = {
      proxy: OVERSEAS,
      select: SELECT,
      auto: AUTO,
      direct: 'DIRECT',
      failover: routing.failover ? FAILOVER : AUTO,
    };
    if (Object.hasOwn(builtIn, id)) return builtIn[id];
    const region = REGIONS.find(({ code }) => code === id);
    const name = region && `${region.flag} ${region.name}测速`;
    return regional.has(name) ? name : OVERSEAS;
  };
  const services = PRESET_SERVICES[preset] ?? [];
  const defaultFor = ({ id, defaultTarget }) => {
    const useTag =
      tagGroup &&
      group.useForMedia &&
      (preset === 'qx'
        ? STREAMING_GROUPS.has(id) && (!group.service || group.service === id)
        : id === 'media');
    return useTag ? tagGroup.name : destination(routing.services?.[id] ?? defaultTarget);
  };
  const groups = [
    { name: SELECT, type: 'select', proxies: selectors },
    testGroup(AUTO, targets),
    ...(routing.failover
      ? [{ ...testGroup(FAILOVER, targets), type: 'fallback', tolerance: undefined }]
      : []),
    ...Array.from(regional, ([region, proxies]) => testGroup(region, proxies)),
    ...(tagGroup ? [tagGroup] : []),
    { name: OVERSEAS, type: 'select', proxies: [SELECT, ...selectors] },
    ...services.map((service) => ({
      name: service.name,
      type: 'select',
      proxies: [...new Set([defaultFor(service), OVERSEAS, SELECT, ...selectors, 'DIRECT'])],
    })),
  ];
  const final = services.find(({ id }) => id === 'final')?.name ?? OVERSEAS;
  const rules = [
    ...PRIVATE_RULES,
    ...(routing.exceptions ?? []).map(
      ({ match, domain, target }) =>
        `${match === 'exact' ? 'DOMAIN' : 'DOMAIN-SUFFIX'},${domain},${destination(target)}`,
    ),
    ...(services.length
      ? [
          ...services.flatMap(({ name, domains, geosites = [] }) => [
            ...domains.map((domain) => `DOMAIN-SUFFIX,${domain},${name}`),
            ...geosites.map((category) => `GEOSITE,${category},${name}`),
          ]),
          ...TELEGRAM_RANGES,
          'DOMAIN-SUFFIX,cn,DIRECT',
          ...DOMAIN_NAMES.map((name) => `DOMAIN-SUFFIX,${name},DIRECT`),
          'GEOSITE,cn,DIRECT',
          ...(preset === 'qx' ? [`GEOSITE,${QX_INTERNATIONAL_SITE},${OVERSEAS}`] : []),
          'GEOIP,CN,DIRECT',
        ]
      : []),
    `MATCH,${final}`,
  ];

  return {
    'mixed-port': 7890,
    'allow-lan': false,
    mode: 'rule',
    'log-level': 'warning',
    ipv6: true,
    profile: { 'store-selected': true },
    proxies: nodes,
    'proxy-groups': groups,
    rules,
  };
}

export function yamlText(value) {
  return stringify(value, { lineWidth: 0, aliasDuplicateObjects: false });
}
