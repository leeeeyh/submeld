import assert from 'node:assert/strict';
import test from 'node:test';
import { buildClash, explainDomain, validateRouting } from '../src/domain/clash-profile.mjs';
import {
  buildCityGroups,
  CITY_RESERVED_NAMES,
  CITY_SERVICE_DEFINITIONS,
  CITY_SERVICE_GROUPS,
  CITY_TARGETS,
} from '../src/domain/city-routing.mjs';

const testGroup = (name, proxies) => ({ name, type: 'url-test', proxies });

function fixture(names, routing = {}, locations = new Map()) {
  const { groups, destination } = buildCityGroups(
    names.map((name) => ({ name })),
    routing,
    locations,
    testGroup,
  );
  return { groups: new Map(groups.map((group) => [group.name, group])), destination };
}

test('city preset creates fixed groups, with an explicit reject when a region is empty', () => {
  const { groups, destination } = fixture(['SG backup', 'Unlabeled', 'HK main']);
  assert.deepEqual([...groups.keys()].sort(), [...CITY_RESERVED_NAMES].sort());
  const available = ['SG backup', 'Unlabeled', 'HK main'];
  assert.deepEqual(groups.get('手动选择'), {
    name: '手动选择',
    type: 'select',
    proxies: available,
  });
  assert.deepEqual(groups.get('自动选择'), testGroup('自动选择', available));
  assert.deepEqual(groups.get('其他地区'), testGroup('其他地区', available));
  for (const name of ['美国', '新加坡', '日本', '台湾', '香港']) {
    assert.deepEqual(groups.get(name), { name, type: 'select', proxies: ['REJECT'] });
  }
  const routes = ['自动选择', '手动选择', '美国', '新加坡', '日本', '台湾', '香港', '其他地区'];
  for (const name of CITY_SERVICE_GROUPS) {
    assert.deepEqual(
      groups.get(name).proxies,
      name === '全球加速'
        ? routes
        : [...(name === '漏网之鱼' ? ['DIRECT'] : []), '全球加速', ...routes],
    );
  }
  assert.deepEqual([...groups.keys()].slice(0, routes.length).sort(), [...routes].sort());
  assert.deepEqual(
    CITY_TARGETS.map(([id]) => id),
    ['proxy', 'select', 'auto', 'direct', 'US', 'SG', 'JP', 'TW', 'HK', 'other'],
  );
  assert.equal(destination('select'), '手动选择');
  assert.equal(destination('direct'), 'DIRECT');
  assert.equal(destination('US'), '美国');
});

test('country and city groups use observed exits and put unmeasured labels in other regions', () => {
  const checkedAt = new Date().toISOString();
  const locations = new Map([
    [
      '中转 01',
      { nodeName: 'HK route', exitLocation: { countryCode: 'US', city: 'San Jose', checkedAt } },
    ],
    [
      '中转 02',
      { nodeName: 'US transit', exitLocation: { countryCode: 'US', city: '圣何塞', checkedAt } },
    ],
    [
      '中转 03',
      { nodeName: 'US relay', exitLocation: { countryCode: 'JP', city: 'Tokyo', checkedAt } },
    ],
    ['中转 04', { nodeName: 'US Seattle', exitLocation: null }],
    ['中转 05', { nodeName: 'JP Osaka', exitLocation: { countryCode: 'JP', city: 'Osaka' } }],
    ['美国 · 圣何塞', { nodeName: 'SG other', exitLocation: null }],
  ]);
  const { groups } = fixture([...locations.keys()], {}, locations);
  const sanJose = '美国 · 圣何塞 (2)';
  const tokyo = '日本 · 东京';
  assert.deepEqual(groups.get(sanJose), testGroup(sanJose, ['中转 01', '中转 02']));
  assert.deepEqual(groups.get(tokyo), testGroup(tokyo, ['中转 03']));
  assert.equal(groups.has('美国 · 西雅图'), false);
  assert.equal(groups.has('日本 · 大阪'), false);
  assert.deepEqual(groups.get('新加坡').proxies, ['REJECT']);
  assert.deepEqual(groups.get('其他地区').proxies, ['中转 04', '美国 · 圣何塞']);
  assert.deepEqual(groups.get('美国').proxies, [sanJose]);
  assert.deepEqual(groups.get('日本').proxies, [tokyo, '中转 05']);
  assert.deepEqual(groups.get('AI 服务').proxies.slice(0, 5), [
    sanJose,
    tokyo,
    '美国',
    '日本',
    '全球加速',
  ]);
});

test('service overrides come first and the default AI route falls back to a populated country', () => {
  const names = ['US Seattle', 'JP Tokyo', 'TW secondary'];
  const locations = new Map(
    names.map((name, index) => [
      name,
      { nodeName: name, exitLocation: { countryCode: ['US', 'JP', 'TW'][index] } },
    ]),
  );
  const basic = fixture(names, {}, locations).groups;
  assert.deepEqual(basic.get('AI 服务').proxies.slice(0, 3), ['美国', '日本', '全球加速']);
  assert.equal(fixture(names.slice(1), {}, locations).groups.get('AI 服务').proxies[0], '日本');

  const { groups } = fixture(
    names,
    {
      services: { ai: 'TW', media: 'select', tiktok: 'HK', github: 'direct', final: 'auto' },
    },
    locations,
  );
  assert.equal(groups.get('AI 服务').proxies[0], '台湾');
  assert.equal(groups.get('流媒体').proxies[0], '手动选择');
  assert.equal(groups.get('TikTok').proxies[0], '香港');
  assert.equal(groups.get('GitHub').proxies[0], 'DIRECT');
  assert.equal(groups.get('漏网之鱼').proxies[0], '自动选择');
  assert.deepEqual(groups.get('香港').proxies, ['REJECT']);
  for (const { proxies } of groups.values()) assert.equal(new Set(proxies).size, proxies.length);
});

test('dedicated services precede the aggregated streaming rule definitions', () => {
  const ids = CITY_SERVICE_DEFINITIONS.map(({ id }) => id);
  assert.deepEqual(ids, ['global', 'ai', 'tiktok', 'github', 'media', 'nintendo', 'final']);
  const media = CITY_SERVICE_DEFINITIONS.find(({ id }) => id === 'media');
  for (const domain of [
    'youtube.com',
    'netflix.com',
    'disneyplus.com',
    'spotify.com',
    'twitch.tv',
  ]) {
    assert.ok(media.domains.includes(domain), domain);
  }
  for (const site of ['youtube', 'netflix', 'disney', 'spotify', 'twitch']) {
    assert.ok(media.geosites.includes(site), site);
  }
  assert.equal(media.domains.includes('tiktok.com'), false);
});

test('global routing follows dedicated policies and leaves unmatched traffic to the final selector', () => {
  const clash = buildClash([{ name: 'Unknown exit' }], 'qx-regions');
  const groups = new Map(clash['proxy-groups'].map((group) => [group.name, group]));
  assert.equal(groups.get('全球加速').proxies[0], '自动选择');
  assert.equal(groups.get('全球加速').proxies.includes('全球加速'), false);
  const globalIndex = clash.rules.indexOf('RULE-SET,global,全球加速');
  const broadIndex = clash.rules.indexOf('GEOSITE,geolocation-!cn,全球加速');
  const chinaIndex = clash.rules.indexOf('GEOIP,CN,DIRECT');
  assert.ok(globalIndex > 0 && broadIndex > globalIndex && chinaIndex > broadIndex);
  for (const [domain, target] of [
    ['chatgpt.com', 'AI 服务'],
    ['github.com', 'GitHub'],
    ['netflix.com', '流媒体'],
    ['tiktok.com', 'TikTok'],
    ['accounts.nintendo.com', '任天堂'],
    ['telegram.org', '全球加速'],
  ]) {
    const match = explainDomain(clash.rules, domain);
    assert.equal(match.target, target, domain);
    assert.ok(clash.rules.indexOf(match.rule) < globalIndex);
  }
  const unknown = explainDomain(clash.rules, 'unclassified.example');
  assert.equal(unknown.target, '漏网之鱼');
  assert.ok(unknown.unresolved.includes('RULE-SET'));
  assert.equal(explainDomain(clash.rules, 'qq.com').target, 'DIRECT');
  assert.equal(clash.rules.at(-1), 'MATCH,漏网之鱼');
  assert.equal(clash['rule-providers'].global.behavior, 'classical');
  assert.equal(clash['rule-providers'].global.format, 'text');
  assert.throws(
    () => validateRouting({ services: { global: 'proxy' } }, 'qx-regions'),
    /全球加速需要选择/,
  );
});

test('Nintendo account and Switch network rules select their policy ahead of broad routing', () => {
  const routing = validateRouting({ services: { nintendo: 'JP' } }, 'qx-regions');
  const clash = buildClash([{ name: 'JP route' }], 'qx-regions', { routing });
  const nintendo = clash['proxy-groups'].find(({ name }) => name === '任天堂');
  assert.equal(nintendo.proxies[0], '日本');
  assert.ok(
    nintendo.proxies.every((name) => clash['proxy-groups'].some((group) => group.name === name)),
  );
  for (const domain of ['accounts.nintendo.com', 'eshop.nintendo.net', 'www.nintendo.co.jp']) {
    assert.equal(explainDomain(clash.rules, domain).target, '任天堂');
  }
  assert.ok(
    clash.rules.indexOf('GEOSITE,nintendo,任天堂') < clash.rules.indexOf('GEOSITE,cn,DIRECT'),
  );
});
