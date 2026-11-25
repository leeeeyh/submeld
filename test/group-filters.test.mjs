import assert from 'node:assert/strict';
import test from 'node:test';
import {
  filterProxyGroups,
  GROUP_FILTER_FIELDS,
  summarizeGroupMembers,
  validateGroupFilters,
} from '../src/domain/group-filters.mjs';

const filter = (match, entries) => ({
  match,
  conditions: entries.map(([kind, value]) => ({ kind, value })),
});
const select = (name, proxies) => ({ name, proxies, type: 'select' });
const measured = {
  sourceName: '家宽提供商',
  countryCode: 'JP',
  city: 'Tōkyō',
  protocol: 'ss',
  tags: ['Stable'],
  multiplier: 0.5,
  status: 'success',
  stability: { successRate: 98.2, medianMs: 23 },
  media: { netflix: { confirmation: { checkedAt: '2026-11-25T08:00:00Z', stale: false } } },
  quality: { fraudScore: 0, isResidential: false },
};

test('validates the public field catalog and normalizes values while rejecting malformed filters', () => {
  assert.deepEqual(validateGroupFilters(), {});
  assert.deepEqual(
    GROUP_FILTER_FIELDS.find(({ id }) => id === 'media').options.map(({ value }) => value),
    ['netflix', 'disney'],
  );
  const filters = validateGroupFilters({
    策略: filter('all', [
      ['country', ' jp '],
      ['protocol', ' VLESS '],
      ['source', ' 提供商 '],
      ['maxMultiplier', '0.5'],
      ['minSuccessRate', '100'],
      ['maxIpRisk', 0],
      ['residential', 'no'],
    ]),
  });
  assert.deepEqual(
    filters.策略,
    filter('all', [
      ['country', 'JP'],
      ['protocol', 'vless'],
      ['source', '提供商'],
      ['maxMultiplier', 0.5],
      ['minSuccessRate', 100],
      ['maxIpRisk', 0],
      ['residential', 'no'],
    ]),
  );
  for (const entry of [
    ['country', '日本'],
    ['protocol', 'bad protocol'],
    ['source', ''],
    ['city', '\nTokyo'],
    ['tag', '\u0000'],
    ['minSuccessRate', 101],
    ['maxIpRisk', -1],
    ['maxLatencyMs', 'NaN'],
    ['maxMultiplier', true],
    ['maxMultiplier', ''],
    ['maxMultiplier', '0x2'],
    ['residential', 'unknown'],
    ['connectivity', 'running'],
    ['media', 'youtube'],
    ['type', 'ss'],
  ]) {
    assert.throws(() => validateGroupFilters({ 策略: filter('all', [entry]) }), { status: 400 });
  }
  assert.throws(() => validateGroupFilters({ 策略: filter('any', []) }), { status: 400 });
  assert.throws(() => validateGroupFilters({ 策略: filter('none', [['tag', 'a']]) }), {
    status: 400,
  });
  assert.throws(() => validateGroupFilters({ 策略: null }), { status: 400 });
  assert.throws(() => validateGroupFilters(['策略']), { status: 400 });
});

test('expands nested candidates in order and suppresses cycles, duplicate leaves and built-ins', () => {
  const groups = [
    select('一', ['DIRECT', '二', '节点 C', '不存在']),
    select('二', ['三', '节点 B', '节点 A', 'GLOBAL']),
    select('三', ['一', '节点 A', 'REJECT', 'PASS']),
  ];
  const known = new Set(['节点 A', '节点 B', '节点 C', 'DIRECT', 'PASS']);
  assert.deepEqual(
    [...summarizeGroupMembers(groups, known)],
    [
      ['一', ['节点 A', '节点 B', '节点 C']],
      ['二', ['节点 C', '节点 A', '节点 B']],
      ['三', ['节点 B', '节点 A', '节点 C']],
    ],
  );
  assert.deepEqual(summarizeGroupMembers(groups).get('一'), [
    '节点 A',
    '节点 B',
    '节点 C',
    '不存在',
  ]);
});

test('ALL and ANY use only current metadata with exact text, thresholds and playback evidence', () => {
  const metadata = new Map([
    ['A', measured],
    [
      'B',
      {
        ...measured,
        city: 'Osaka',
        status: 'failed',
        media: { netflix: { confirmation: { checkedAt: '2026-11-25T08:00:00Z', stale: true } } },
        quality: { fraudScore: 3, isResidential: true },
      },
    ],
    [
      'C',
      {
        media: { netflix: { probe: { status: 'reachable' } } },
        stability: { successRate: null, medianMs: null },
        quality: { fraudScore: null, isResidential: null },
        status: 'unchecked',
      },
    ],
  ]);
  const exact = filter('all', [
    ['source', '家宽提供商'],
    ['country', 'jp'],
    ['city', '东京'],
    ['protocol', 'SS'],
    ['tag', 'stable'],
    ['maxMultiplier', '0.5'],
    ['minSuccessRate', 98],
    ['maxLatencyMs', 23],
    ['media', 'netflix'],
    ['maxIpRisk', 0],
    ['residential', 'no'],
    ['connectivity', 'success'],
  ]);
  const filters = validateGroupFilters({
    全部: exact,
    任意: filter('any', [
      ['media', 'netflix'],
      ['connectivity', 'failed'],
    ]),
    缺失: filter('all', [['minSuccessRate', 0]]),
    空: filter('any', [
      ['source', '提供商'],
      ['city', 'Yokohama'],
    ]),
  });
  const groups = [
    select('全部', ['DIRECT', 'C', 'B', 'A']),
    select('任意', ['A', 'C', 'B']),
    select('缺失', ['C']),
    select('空', ['A', 'DIRECT']),
  ];
  assert.deepEqual(
    filterProxyGroups(groups, filters, metadata).map(({ proxies }) => proxies),
    [['DIRECT', 'A'], ['A', 'B'], ['REJECT'], ['REJECT']],
  );
});

test('preserves qualifying city choices and filters partial or changed child memberships', () => {
  const groups = [
    select('城市路由', ['东京', '大阪', '来源策略', 'DIRECT']),
    { name: '东京', type: 'url-test', proxies: ['A', 'B'] },
    { name: '大阪', type: 'url-test', proxies: ['C', 'D'] },
    select('来源策略', ['E', 'F']),
    select('继承', ['城市路由']),
    { name: '测速', type: 'url-test', proxies: ['A', 'DIRECT'] },
  ];
  const metadata = new Map([
    ['A', measured],
    ['B', measured],
    ['C', measured],
    ['D', { ...measured, sourceName: 'Backup' }],
    ['E', measured],
    ['F', { ...measured, sourceName: 'Backup' }],
  ]);
  const country = filter('all', [['source', '家宽提供商']]);
  const filters = validateGroupFilters({
    城市路由: country,
    来源策略: filter('all', [['source', 'backup']]),
    测速: country,
  });
  const filtered = filterProxyGroups(groups, filters, metadata);
  assert.deepEqual(filtered[0].proxies, ['东京', 'C', 'E', 'DIRECT']);
  assert.deepEqual(filtered[3].proxies, ['F']);
  assert.equal(filtered[4], groups[4]);
  assert.deepEqual(filtered[5].proxies, ['A']);
  assert.deepEqual(summarizeGroupMembers(filtered, metadata).get('继承'), ['A', 'B', 'C', 'E']);
  assert.deepEqual(groups[0].proxies, ['东京', '大阪', '来源策略', 'DIRECT']);
});

test('service filters only retain existing fully matching selection groups after base filters', () => {
  const groups = [
    select('手动选择', ['A', 'B', 'C']),
    { name: '自动选择', type: 'url-test', proxies: ['A', 'B', 'C'] },
    select('美国', ['洛杉矶', 'C']),
    select('洛杉矶', ['A', 'B']),
    select('新加坡', ['B', 'C']),
    select('任天堂', ['自动选择', '手动选择', '美国', '洛杉矶', '新加坡', 'DIRECT']),
    select('GitHub', ['手动选择', '新加坡']),
  ];
  const metadata = new Map([
    ['A', { protocol: 'ss', tags: ['stable'] }],
    ['B', { protocol: 'ss', tags: ['fast'] }],
    ['C', { protocol: 'trojan', tags: [] }],
  ]);
  const filters = validateGroupFilters({
    美国: filter('all', [['protocol', 'ss']]),
    任天堂: filter('any', [
      ['tag', 'stable'],
      ['tag', 'fast'],
    ]),
    GitHub: filter('all', [['tag', 'fast']]),
  });
  const serviceGroups = new Set(['任天堂', 'GitHub']);
  const filtered = filterProxyGroups(groups, filters, metadata, serviceGroups);
  assert.deepEqual(filtered[2].proxies, ['洛杉矶']);
  assert.deepEqual(filtered[5].proxies, ['美国', '洛杉矶', 'DIRECT']);
  assert.deepEqual(filtered[6].proxies, ['REJECT']);
  assert.deepEqual(summarizeGroupMembers(filtered, metadata).get('任天堂'), ['A', 'B']);
});

test('service filters use the effective membership of the upstream global selector', () => {
  const groups = [
    select('手动选择', ['A', 'B']),
    select('日本', ['A']),
    select('全球加速', ['手动选择', '日本']),
    select('GitHub', ['全球加速']),
  ];
  const metadata = new Map([
    ['A', { countryCode: 'JP' }],
    ['B', { countryCode: 'US' }],
  ]);
  const filters = validateGroupFilters({
    全球加速: filter('all', [['country', 'JP']]),
    GitHub: filter('all', [['country', 'JP']]),
  });
  const result = filterProxyGroups(groups, filters, metadata, new Set(['全球加速', 'GitHub']));
  assert.deepEqual(result[2].proxies, ['日本']);
  assert.deepEqual(result[3].proxies, ['全球加速']);
  assert.deepEqual(summarizeGroupMembers(result, metadata).get('GitHub'), ['A']);
});
