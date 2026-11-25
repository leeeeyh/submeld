import assert from 'node:assert/strict';
import test from 'node:test';
import { parse } from 'yaml';
import { validateRouting } from '../src/domain/clash-profile.mjs';
import { profileService } from '../src/services/profiles.mjs';
import { openStore } from '../src/storage/store.mjs';

const group = {
  name: '低倍率日本流媒体',
  maxMultiplier: '0.5',
  countryCode: 'jp',
  service: 'netflix',
  tag: '专用标记',
  useForMedia: true,
};

const playback = { checkedAt: '2026-11-24T12:00:00.000Z', region: 'JP' };

function node(name, host) {
  return {
    name,
    type: 'ss',
    server: `${host}.example.com`,
    port: 443,
    cipher: 'aes-128-gcm',
    password: 'fixture-credential',
  };
}

function workspace(t, attributes) {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const described = [];
  const profiles = profileService({
    store,
    nodeAttributes: {
      describe(sourceId, original) {
        described.push({ sourceId, name: original.name });
        return attributes.get(`${sourceId}:${original.name}`);
      },
    },
  });
  function addSource(name, nodes) {
    const source = store.create('source', { name, enabled: true }, name);
    store.saveSnapshot('source', source, { nodes });
    return source;
  }
  return { profiles, described, addSource };
}

function sampleAttributes(overrides = {}) {
  return {
    multiplier: 0.5,
    countryCode: 'JP',
    tags: ['专用标记'],
    media: { netflix: { confirmation: playback } },
    ...overrides,
  };
}

function input(overrides = {}) {
  return {
    name: '测试配置',
    target: 'mihomo',
    sources: null,
    routing: { tagGroup: group },
    ...overrides,
  };
}

test('combines node tags after source selection and pipeline rename, and exports only eligible members', async (t) => {
  const attributes = new Map([
    ['A:Good', sampleAttributes()],
    ['A:Expensive', sampleAttributes({ multiplier: 0.6 })],
    ['A:Wrong exit', sampleAttributes({ countryCode: 'US' })],
    ['A:Reachable', sampleAttributes({ media: { netflix: { probe: { status: 'reachable' } } } })],
    [
      'A:Stale',
      sampleAttributes({ media: { netflix: { confirmation: { ...playback, stale: true } } } }),
    ],
    ['A:No tag', sampleAttributes({ tags: [] })],
    ['A:Unknown multiplier', sampleAttributes({ multiplier: null })],
    ['A:Filtered', sampleAttributes()],
    ['B:Outside source', sampleAttributes()],
  ]);
  const { profiles, described, addSource } = workspace(t, attributes);
  const source = addSource(
    'A',
    [...attributes.keys()]
      .filter((key) => key.startsWith('A:'))
      .map((key, index) => node(key.slice(2), `relay${index}`)),
  );
  addSource('B', [node('Outside source', 'outside')]);
  const draft = input({
    sources: [source.id],
    pipeline: [
      { type: 'drop', value: '^Filtered$' },
      { type: 'rename', value: '^Good$', replacement: 'Renamed' },
    ],
  });
  const preview = await profiles.diagnose(draft);
  assert.deepEqual(preview.tagGroup, { name: group.name, matches: 1 });
  assert.ok(described.some(({ sourceId, name }) => sourceId === 'A' && name === 'Good'));
  assert.ok(
    !described.some(
      ({ name }) => name === 'Renamed' || name === 'Filtered' || name === 'Outside source',
    ),
  );

  const { id } = profiles.create(draft);
  await profiles.publish(id);
  const artifact = await profiles.render(profiles.get(id));
  const exported = parse(artifact.text);
  const groups = new Map(exported['proxy-groups'].map(({ name, proxies }) => [name, proxies]));
  assert.deepEqual(groups.get(group.name), ['Renamed']);
  assert.equal(groups.get('流媒体')[0], group.name);
  assert.ok(groups.get('节点选择').includes(group.name));
  assert.ok(exported.proxies.some(({ name }) => name === 'Reachable'));
  assert.doesNotMatch(
    artifact.text,
    /专用标记|node origin|^\s*(?:checkedAt|multiplier|confirmation):/m,
  );

  attributes.delete('A:Good');
  assert.equal((await profiles.render(profiles.get(id))).text, artifact.text);
  assert.equal((await profiles.diagnose(draft, id)).tagGroup.matches, 0);
  await assert.rejects(profiles.publish(id), /没有匹配节点/);
  assert.equal((await profiles.render(profiles.get(id))).text, artifact.text);
});

test('settings changes invalidate earlier node evidence and cannot produce an empty tagged group', async (t) => {
  const { profiles, addSource } = workspace(t, new Map([['A:Good', sampleAttributes()]]));
  addSource('A', [node('Good', 'original')]);
  const preview = await profiles.diagnose(
    input({
      pipeline: [{ type: 'set', value: '{"server":"new.example.com"}' }],
    }),
  );
  assert.equal(preview.tagGroup.matches, 0);
  assert.ok(!preview.groups.some(({ name }) => name === group.name));
  assert.equal(preview.groups.find(({ name }) => name === '流媒体').default, '海外代理');
});

test('the default city profile names measured exits and applies group changes only when published', async (t) => {
  const checkedAt = new Date().toISOString();
  const observed = (countryCode, city, ip) => ({ countryCode, city, ip, checkedAt });
  const attributes = new Map([
    [
      'A:JP Imported Label',
      sampleAttributes({ exitLocation: observed('US', 'Phoenix', '192.0.2.1') }),
    ],
    [
      'A:Same Country',
      sampleAttributes({
        tags: [],
        exitLocation: observed('US', 'Phoenix (Southbank)', '192.0.2.2'),
      }),
    ],
    ['A:TW Claimed', sampleAttributes({ countryCode: null, exitLocation: null })],
  ]);
  const { profiles, addSource } = workspace(t, attributes);
  addSource('A', [
    node('JP Imported Label', 'one'),
    { ...node('Same Country', 'two'), 'dialer-proxy': 'JP Imported Label' },
    node('TW Claimed', 'three'),
  ]);
  const draft = input({ preset: 'qx-regions', routing: {} });
  profiles.edit('default', draft);
  await profiles.publish('default');
  const original = (await profiles.render(profiles.get('default'))).text;
  const published = await profiles.preview('default');
  const first = published.nodeDetails.find(({ tags }) => tags.includes('专用标记')).name;
  assert.match(first, /^A-美国-0[12]$/);
  assert.ok(published.nodeDetails.some(({ name }) => name === 'A-出口地区未确认'));
  assert.equal(published.groups.find(({ name }) => name === '美国 · 凤凰城').members.length, 2);
  assert.equal(published.rules.at(-1).kind, 'fallback');
  assert.equal(parse(original).proxies[1]['dialer-proxy'], first);

  const filter = {
    match: 'all',
    conditions: [
      { kind: 'country', value: 'us' },
      { kind: 'tag', value: '专用标记' },
    ],
  };
  await profiles.editGroupFilter('default', { name: '美国', filter });
  profiles.edit('default', draft);
  const updated = await profiles.preview('default', { draft: true });
  const country = updated.groups.find(({ name }) => name === '美国');
  assert.deepEqual(country.members, [first]);
  assert.deepEqual(country.proxies, [first]);
  assert.equal(country.filter.conditions[0].value, 'US');
  assert.ok(!JSON.stringify(updated.nodeDetails).includes('fixture-credential'));
  assert.equal((await profiles.render(profiles.get('default'))).text, original);
  await profiles.editGroupFilter('default', { name: '美国', filter: null });
  assert.equal(profiles.list().find(({ id }) => id === 'default').draft, false);
  await profiles.editGroupFilter('default', { name: '美国', filter });
  await profiles.publish('default');
  assert.deepEqual(
    (await profiles.preview('default')).groups.find(({ name }) => name === '美国').members,
    [first],
  );

  await profiles.editGroupFilter('default', { name: '美国', filter: null });
  const cleared = (await profiles.preview('default', { draft: true })).groups.find(
    ({ name }) => name === '美国',
  );
  assert.equal(cleared.members.length, 2);
  assert.equal(cleared.filter, null);
});

test('validates tag group conditions, built-in and node-name collisions, and output type', async (t) => {
  assert.throws(() => validateRouting({ tagGroup: { name: '低倍率' } }), /至少一个筛选条件/);
  assert.throws(() => validateRouting({ tagGroup: { ...group, name: 'DIRECT' } }), /重名/);
  assert.throws(() => validateRouting({ tagGroup: { ...group, name: '🇯🇵 日本测速' } }), /重名/);
  assert.throws(() => validateRouting({ tagGroup: { ...group, maxMultiplier: -1 } }), /最高倍率/);
  assert.throws(() => validateRouting({ tagGroup: { ...group, countryCode: '日本' } }), /地区代码/);
  const { profiles, addSource } = workspace(t, new Map());
  addSource('A', [node(group.name, 'same-name')]);
  await assert.rejects(profiles.diagnose(input()), /与现有节点重名/);
  assert.throws(() => profiles.create(input({ target: 'yaml' })), /适用于 Clash/);
});
