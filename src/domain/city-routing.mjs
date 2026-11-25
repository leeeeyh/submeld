import { routingRegion } from './exit-regions.mjs';
import { QX_SERVICES } from './qx-routing.mjs';

const MANUAL = '手动选择';
const AUTOMATIC = '自动选择';
const GLOBAL_ACCELERATION = '全球加速';
const COUNTRIES = [
  ['US', '美国'],
  ['SG', '新加坡'],
  ['JP', '日本'],
  ['TW', '台湾'],
  ['HK', '香港'],
  ['other', '其他地区'],
];
const AI_COUNTRIES = ['US', 'JP'];
const TARGET_NAMES = new Map([
  ['proxy', GLOBAL_ACCELERATION],
  ['select', MANUAL],
  ['auto', AUTOMATIC],
  ['direct', 'DIRECT'],
  ...COUNTRIES,
]);
export const CITY_TARGETS = [
  ['proxy', GLOBAL_ACCELERATION],
  ['select', MANUAL],
  ['auto', AUTOMATIC],
  ['direct', '直连'],
  ...COUNTRIES,
];

const sourceRules = new Map(QX_SERVICES.map((service) => [service.id, service]));
const streamingRules = ['youtube', 'netflix', 'disney', 'spotify', 'media'].map((id) =>
  sourceRules.get(id),
);
const { name: tiktok, domains: tiktokDomains, geosites: tiktokSites } = sourceRules.get('tiktok');
const { name: github, domains: githubDomains, geosites: githubSites } = sourceRules.get('github');

export const CITY_SERVICE_DEFINITIONS = [
  { id: 'global', name: GLOBAL_ACCELERATION, domains: [], geosites: [] },
  {
    id: 'ai',
    name: 'AI 服务',
    domains: [
      'openai.com',
      'chatgpt.com',
      'oaistatic.com',
      'oaiusercontent.com',
      'anthropic.com',
      'claude.ai',
      'gemini.google.com',
      'generativelanguage.googleapis.com',
      'aistudio.google.com',
      'ai.google.dev',
      'perplexity.ai',
    ],
    geosites: ['category-ai-!cn'],
  },
  { id: 'tiktok', name: tiktok, domains: tiktokDomains, geosites: tiktokSites },
  { id: 'github', name: github, domains: githubDomains, geosites: githubSites },
  {
    id: 'media',
    name: '流媒体',
    domains: [...new Set(streamingRules.flatMap(({ domains }) => domains))],
    geosites: [...new Set(streamingRules.flatMap(({ geosites }) => geosites))],
  },
  {
    id: 'nintendo',
    name: '任天堂',
    domains: [
      'nintendo.com',
      'nintendo.net',
      'nintendo.co.jp',
      'nintendo.com.hk',
      'nintendoswitch.com',
      'nintendoswitch.net',
    ],
    geosites: ['nintendo'],
  },
  { id: 'final', name: '漏网之鱼', domains: [], geosites: [] },
];
export const CITY_SERVICE_GROUPS = new Set(CITY_SERVICE_DEFINITIONS.map(({ name }) => name));
export const CITY_RESERVED_NAMES = [
  MANUAL,
  AUTOMATIC,
  ...COUNTRIES.map(([, name]) => name),
  ...CITY_SERVICE_GROUPS,
];

function select(name, proxies) {
  return { name, type: 'select', proxies: proxies.length ? proxies : ['REJECT'] };
}

function cityGroupName(country, city, occupied) {
  const preferred = `${country} · ${city}`;
  let name = preferred;
  let suffix = 2;
  while (occupied.has(name.toLowerCase())) name = `${preferred} (${suffix++})`;
  occupied.add(name.toLowerCase());
  return name;
}

export function buildCityGroups(nodes, routing = {}, locations = new Map(), testGroup) {
  const names = nodes.map(({ name }) => name);
  const countries = new Map(
    COUNTRIES.map(([code, name]) => [code, { name, countryOnly: [], cities: new Map() }]),
  );
  const occupied = new Set([...CITY_RESERVED_NAMES, ...names].map((name) => name.toLowerCase()));
  const now = Date.now();
  for (const name of names) {
    const location = locations.get(name);
    const { code, city, citySource } = routingRegion(
      location?.nodeName ?? name,
      location?.exitLocation,
      {
        now,
        useNameFallback: false,
      },
    );
    const country = countries.get(code);
    if (citySource === 'measured') {
      const key = city.toLowerCase();
      if (!country.cities.has(key)) country.cities.set(key, { city, nodes: [] });
      country.cities.get(key).nodes.push(name);
    } else {
      country.countryOnly.push(name);
    }
  }

  const cityGroups = [];
  const countryGroups = [];
  for (const [code, { name, countryOnly, cities }] of countries) {
    const children = [...cities.values()]
      .sort((left, right) => left.city.localeCompare(right.city, 'zh-CN'))
      .map(({ city, nodes: members }) => testGroup(cityGroupName(name, city, occupied), members));
    const candidates = [...children.map(({ name: cityName }) => cityName), ...countryOnly];
    cityGroups.push(...children);
    countryGroups.push({
      code,
      populated: candidates.length > 0,
      group:
        AI_COUNTRIES.includes(code) || !candidates.length
          ? select(name, candidates)
          : testGroup(name, candidates),
    });
  }

  const aiChoices = [
    ...cityGroups.map(({ name }) => name),
    ...AI_COUNTRIES.filter((code) =>
      countryGroups.some((country) => country.code === code && country.populated),
    ).map((code) => countries.get(code).name),
  ];
  const destination = (id) => TARGET_NAMES.get(id) ?? GLOBAL_ACCELERATION;
  const commonChoices = [AUTOMATIC, MANUAL, ...COUNTRIES.map(([, name]) => name)];
  const services = CITY_SERVICE_DEFINITIONS.map(({ id, name }) => {
    const suggested = id === 'ai' ? aiChoices : id === 'final' ? ['DIRECT'] : [];
    const override = routing.services?.[id];
    const choices = [
      ...suggested,
      ...(id === 'global' ? [] : [GLOBAL_ACCELERATION]),
      ...commonChoices,
    ];
    if (override) choices.unshift(destination(override));
    return select(name, [...new Set(choices)]);
  });

  return {
    groups: [
      select(MANUAL, names),
      testGroup(AUTOMATIC, names.length ? names : ['REJECT']),
      ...countryGroups.map(({ group }) => group),
      ...cityGroups,
      ...services,
    ],
    destination,
  };
}
