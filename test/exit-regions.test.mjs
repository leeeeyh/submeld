import assert from 'node:assert/strict';
import test from 'node:test';
import { routingRegion } from '../src/domain/exit-regions.mjs';

const now = Date.parse('2026-11-25T08:00:00.000Z');
const location = (countryCode, city, fields) => ({
  ip: '192.0.2.4',
  checkedAt: '2026-11-25T07:59:00.000Z',
  countryCode,
  city,
  ...fields,
});
const classify = (name, exit) => routingRegion(name, exit, { now });

test('an observed country routes the node even when the subscription label disagrees', () => {
  for (const country of ['US', 'SG', 'JP', 'TW', 'HK']) {
    assert.deepEqual(classify('KR Seoul', location(country.toLowerCase())), {
      code: country,
      city: null,
      citySource: null,
    });
  }
  assert.deepEqual(classify('日本 东京', location('DE', 'Frankfurt')), {
    code: 'other',
    city: null,
    citySource: null,
  });
  for (const unknown of ['?', 'zz', 'QQ', '']) {
    assert.equal(classify('🇸🇬 新加坡', location(unknown)).code, 'SG');
  }
});

test('fresh measured cities beat labels and aliases share canonical names', () => {
  for (const [country, reported, canonical] of [
    ['US', 'San José', '圣何塞'],
    ['US', '洛杉磯', '洛杉矶'],
    ['US', 'Phoenix (Southbank)', '凤凰城'],
    ['US', 'Syracuse (Eastside)', '锡拉丘兹'],
    ['JP', '東京', '东京'],
    ['JP', 'Shibuya City', '东京'],
    ['JP', 'Osaka', '大阪'],
    ['JP', 'Hiroshima', 'Hiroshima'],
    ['US', 'Coeur  d’Alene', 'Coeur d’Alene'],
  ]) {
    assert.deepEqual(classify('香港 01', location(country, reported)), {
      code: country,
      city: canonical,
      citySource: 'measured',
    });
  }
});

test('a city group uses the last valid measurement, including after a day without checking', () => {
  for (const checkedAt of [null, 'wrong', '2026-11-25T09:00:00.000Z']) {
    const exit = location('US', 'San Jose', { checkedAt });
    assert.deepEqual(classify('🇺🇸 美国 4', exit), { code: 'US', city: null, citySource: null });
  }
  assert.deepEqual(
    classify('US Edge', location('US', 'San Jose', { checkedAt: '2026-11-20T08:00:00.000Z' })),
    {
      code: 'US',
      city: '圣何塞',
      citySource: 'measured',
    },
  );
  assert.deepEqual(classify('US Los Angeles', location('US', null)), {
    code: 'US',
    city: '洛杉矶',
    citySource: 'name',
  });
});

test('invalid or contradictory measured cities preserve the country route only', () => {
  for (const city of [
    '东京',
    'US',
    'United States',
    '日本',
    'Unknown',
    'Tokyo,JP',
    'HTML<tag>',
    'new\nline',
    'a'.repeat(49),
  ]) {
    assert.deepEqual(classify('Edge', location('US', city)), {
      code: 'US',
      city: null,
      citySource: null,
    });
  }
  assert.equal(classify('Edge', location('US', 'Hiroshima', { country: 'Japan' })).city, null);
});

test('explicit upstream city labels are traceable and ambiguous ones never create a city route', () => {
  assert.deepEqual(classify('Tokyo-01'), { code: 'JP', city: '东京', citySource: 'name' });
  assert.deepEqual(classify('東京都-01'), { code: 'JP', city: '东京', citySource: 'name' });
  assert.deepEqual(classify('San_José-02'), { code: 'US', city: '圣何塞', citySource: 'name' });
  assert.deepEqual(classify('美国 西雅图06'), { code: 'US', city: '西雅图', citySource: 'name' });
  assert.deepEqual(classify('US-LA 1'), { code: 'US', city: null, citySource: null });
  assert.deepEqual(classify('日本 Tokyo / Osaka'), { code: 'JP', city: null, citySource: null });
  assert.deepEqual(classify('東京都・京都市'), { code: 'JP', city: null, citySource: null });
  assert.deepEqual(classify('JP–Los Angeles'), { code: 'JP', city: null, citySource: null });
  assert.deepEqual(classify('JP Tokyo', location('US')), {
    code: 'US',
    city: null,
    citySource: null,
  });
  assert.deepEqual(classify('Edge'), { code: 'other', city: null, citySource: null });
});
