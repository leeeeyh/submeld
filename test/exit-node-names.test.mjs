import assert from 'node:assert/strict';
import test from 'node:test';
import { nameExitNodes } from '../src/domain/exit-node-names.mjs';

function entry(name, exitLocation, server = name) {
  return {
    sourceName: '订阅',
    node: { name, type: 'ss', server, port: 443 },
    exitLocation: exitLocation && { ip: '192.0.2.1', ...exitLocation },
  };
}

test('exit names preserve measured location levels, including areas within a city', () => {
  const { nodes } = nameExitNodes([
    entry('one', { countryCode: 'JP', region: 'Tokyo', city: 'Shibuya City' }),
    entry('two', { countryCode: 'JP', region: 'Tokyo', city: 'Setagaya City (Kitazawa)' }),
    entry('three', { countryCode: 'US', region: 'Arizona', city: 'Phoenix (Southbank)' }),
    entry('four', { countryCode: 'SG', city: 'Singapore (Queenstown Estate)' }),
  ]);
  assert.deepEqual(
    nodes.map(({ name }) => name),
    [
      '订阅-日本-东京-涩谷',
      '订阅-日本-东京-世田谷-北泽',
      '订阅-美国-亚利桑那州-凤凰城-南岸',
      '订阅-新加坡-女皇镇',
    ],
  );
});

test('exit names remove repeated places, preserve unfamiliar labels and require an observed exit', () => {
  const { nodes } = nameExitNodes([
    entry('HK advertised', { countryCode: 'HK', region: 'Kowloon', city: 'Hong Kong' }),
    entry('TW', { countryCode: 'TW', region: 'Taiwan', city: 'Taipei' }),
    entry('EU', { countryCode: 'FR', region: 'New Aquitaine', city: 'Bruges' }),
    entry('US Los Angeles', null),
  ]);
  assert.deepEqual(
    nodes.map(({ name }) => name),
    ['订阅-香港-九龙', '订阅-台湾-台北', '订阅-法国-New Aquitaine-Bruges', '订阅-出口地区未确认'],
  );
});

test('location suffixes remain deterministic for duplicates and keep dialer references valid', () => {
  const observed = { countryCode: 'JP', region: 'Tokyo', city: 'Shibuya City' };
  const a = entry('a', observed);
  const b = entry('b', observed);
  const dialer = entry('c', { countryCode: 'JP' });
  dialer.node['dialer-proxy'] = 'a';
  const first = nameExitNodes([a, b, dialer]).nodes;
  const reordered = nameExitNodes([b, a, dialer]).nodes;
  assert.deepEqual(
    new Map(first.map(({ server, name }) => [server, name])),
    new Map(reordered.map(({ server, name }) => [server, name])),
  );
  assert.match(first[0].name, /^订阅-日本-东京-涩谷-\d{2}$/);
  assert.equal(first[2]['dialer-proxy'], first[0].name);
});
