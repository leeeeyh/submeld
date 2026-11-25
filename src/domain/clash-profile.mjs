import { stringify } from 'yaml';
import { AppError } from './errors.mjs';
import { REGIONS, regionOf } from './regions.mjs';

export const PRESETS = [
  {
    id: 'smart',
    label: '智能分流',
    description: '国内直连，海外代理。AI、Telegram 和流媒体可单独选节点。',
  },
  { id: 'proxy', label: '代理优先', description: '局域网直连，其余流量统一交给代理组。' },
];

const AUTO = '自动测速';
const SELECT = '节点选择';
const OVERSEAS = '海外代理';
const FAILOVER = '故障切换';
export const ROUTING_SERVICES = [
  ['ai', 'AI 服务'],
  ['telegram', 'Telegram'],
  ['media', '流媒体'],
];
export const ROUTING_TARGETS = [
  ['proxy', OVERSEAS],
  ['select', SELECT],
  ['auto', AUTO],
  ['failover', FAILOVER],
  ['direct', '直连'],
  ...REGIONS.map(({ code, name }) => [code, name]),
];
const SERVICE_RULES = [
  [
    'AI 服务',
    [
      'openai.com',
      'chatgpt.com',
      'oaistatic.com',
      'oaiusercontent.com',
      'anthropic.com',
      'claude.ai',
      'gemini.google.com',
      'generativelanguage.googleapis.com',
    ],
  ],
  [
    'Telegram',
    ['telegram.org', 'telegram.me', 't.me', 'telegra.ph', 'tdesktop.com', 'telegram-cdn.org'],
  ],
  [
    '流媒体',
    [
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
  ],
];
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
  ...SERVICE_RULES.map(([name]) => name),
]);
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

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical(value[key])]),
  );
}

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

export function mergeNodes(batches) {
  const used = new Set(RESERVED);
  const identity = new Map();
  const available = new Set();
  const merged = [];
  for (const { name: sourceName, nodes } of batches) {
    const aliases = new Map();
    const scoped = [];
    for (const { name, ...data } of nodes) {
      const fingerprint = data['dialer-proxy'] ? null : JSON.stringify(canonical(data));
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

export function validateRouting(input = {}) {
  const { services = {}, regions = null, failover = false, exceptions = [] } = input ?? {};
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
  const defaults = Object.fromEntries(
    ROUTING_SERVICES.map(([id]) => {
      const target = services?.[id] ?? 'proxy';
      if (!validTarget(target)) throw new AppError('服务默认线路无效');
      return [id, target];
    }),
  );
  return {
    services: defaults,
    regions: regions && [...new Set(regions)],
    failover: Boolean(failover),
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

export function buildClash(nodes, preset, { regions = true, routing = {} } = {}) {
  const targets = nodes.map(({ name }) => name);
  const regional = new Map();
  const occupied = new Set([...targets, ...RESERVED]);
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
  const selectors = [AUTO, ...(routing.failover ? [FAILOVER] : []), ...regional.keys(), ...targets];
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
  const smart = preset === 'smart';
  const groups = [
    { name: SELECT, type: 'select', proxies: selectors },
    testGroup(AUTO, targets),
    ...(routing.failover
      ? [{ ...testGroup(FAILOVER, targets), type: 'fallback', tolerance: undefined }]
      : []),
    ...Array.from(regional, ([region, proxies]) => testGroup(region, proxies)),
    { name: OVERSEAS, type: 'select', proxies: [SELECT, ...selectors] },
    ...(smart
      ? SERVICE_RULES.map(([name], index) => ({
          name,
          type: 'select',
          proxies: [
            ...new Set([
              destination(routing.services?.[ROUTING_SERVICES[index][0]]),
              OVERSEAS,
              SELECT,
              ...selectors,
              'DIRECT',
            ]),
          ],
        }))
      : []),
  ];
  const rules = [
    ...PRIVATE_RULES,
    ...(routing.exceptions ?? []).map(
      ({ match, domain, target }) =>
        `${match === 'exact' ? 'DOMAIN' : 'DOMAIN-SUFFIX'},${domain},${destination(target)}`,
    ),
    ...(smart
      ? [
          ...SERVICE_RULES.flatMap(([group, domains]) =>
            domains.map((domain) => `DOMAIN-SUFFIX,${domain},${group}`),
          ),
          ...TELEGRAM_RANGES,
          'DOMAIN-SUFFIX,cn,DIRECT',
          ...DOMAIN_NAMES.map((name) => `DOMAIN-SUFFIX,${name},DIRECT`),
          'GEOSITE,cn,DIRECT',
          'GEOIP,CN,DIRECT',
        ]
      : []),
    `MATCH,${OVERSEAS}`,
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
