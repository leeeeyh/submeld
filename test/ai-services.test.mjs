import assert from 'node:assert/strict';
import test from 'node:test';
import { aiCandidates } from '../src/domain/node-ai.mjs';
import { buildClash, explainDomain } from '../src/domain/clash-profile.mjs';
import { classifyAiResponse } from '../src/services/ai-probe.mjs';
import { nodeAttributesService } from '../src/services/node-attributes.mjs';
import { openStore } from '../src/storage/store.mjs';

const node = {
  name: 'fixture',
  type: 'ss',
  server: 'edge.example.com',
  port: 443,
  cipher: 'aes-128-gcm',
  password: 'fixture',
};
const evidence = (name, samples = 3) => ({
  name,
  status: 'success',
  tags: [],
  media: { openai: { probe: { status: 'reachable', stale: false, samples, successRate: 100 } } },
  stability: { medianMs: 20 },
});

test('AI HTTP distinguishes expected authentication responses from restrictions and challenges', () => {
  assert.equal(
    classifyAiResponse(401, 'application/json', '{"error":{"message":"authentication required"}}'),
    'reachable',
  );
  assert.equal(
    classifyAiResponse(
      403,
      'application/json',
      '{"error":{"message":"Method does not allow unregistered callers"}}',
    ),
    'reachable',
  );
  assert.equal(
    classifyAiResponse(403, 'application/json', '{"error":{"message":"unsupported country"}}'),
    'restricted',
  );
  assert.equal(classifyAiResponse(200, 'text/html', '<html>challenge</html>'), 'unknown');
  assert.equal(classifyAiResponse(429, 'application/json', '{"error":{}}'), 'unknown');
});

test('AI candidates exclude stale/failed evidence and honor explicit primary tags', () => {
  const a = evidence('a');
  const b = { ...evidence('b', 1), tags: ['openai-primary'] };
  const stale = evidence('stale');
  stale.media.openai.probe.stale = true;
  assert.deepEqual(
    aiCandidates([a, stale, b, { ...evidence('failed'), status: 'failed' }], 'openai').map(
      ({ name }) => name,
    ),
    ['b', 'a'],
  );
});

test('AI evidence persists, expires and invalidates when exit changes', (t) => {
  const store = openStore(':memory:');
  t.after(() => store.close());
  let time = Date.now();
  const attributes = nodeAttributesService({ store, now: () => time });
  attributes.recordSample('source', node, { ok: true, exitIp: '203.0.113.1', latencyMs: 20 });
  attributes.recordMedia('source', node, { openai: { status: 'reachable' } });
  attributes.recordMedia('source', node, { openai: { status: 'failed' } });
  let probe = attributes.describe('source', node).media.openai.probe;
  assert.equal(probe.samples, 2);
  assert.equal(probe.successRate, 50);
  attributes.recordSample('source', node, { ok: true, exitIp: '203.0.113.2' });
  assert.equal(attributes.describe('source', node).media.openai.probe.stale, true);
  attributes.recordMedia('source', node, { openai: { status: 'reachable' } });
  assert.equal(attributes.describe('source', node).media.openai.probe.samples, 1);
  time += 86400001;
  assert.equal(attributes.describe('source', node).media.openai.probe.stale, true);
});

test('AI preset exports separate ordered fallback groups and rejects empty candidates', () => {
  const details = new Map([['fixture', evidence('fixture')]]);
  const profile = buildClash([node], 'ai-stable', { details });
  const groups = profile['proxy-groups'];
  assert.equal(groups.find(({ name }) => name === 'OpenAI').type, 'fallback');
  assert.deepEqual(groups.find(({ name }) => name === 'OpenAI').proxies, ['fixture']);
  assert.deepEqual(groups.find(({ name }) => name === 'Claude').proxies, ['REJECT']);
  assert.equal(explainDomain(profile.rules, 'api.openai.com').target, 'OpenAI');
  assert.equal(explainDomain(profile.rules, 'api.anthropic.com').target, 'Claude');
  assert.equal(explainDomain(profile.rules, 'generativelanguage.googleapis.com').target, 'Gemini');
});

test('AI preferences move atomically between nodes and can return to automatic order', (t) => {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const attributes = nodeAttributesService({ store });
  const first = { sourceId: 'source', node };
  const second = {
    sourceId: 'source',
    node: { ...node, name: 'second', server: 'second.example.com' },
  };
  const entries = [first, second];
  attributes.preferAi(entries, first, 'openai', 'primary');
  attributes.preferAi(entries, second, 'openai', 'primary');
  assert.deepEqual(attributes.describe(first.sourceId, first.node).tags, []);
  assert.deepEqual(attributes.describe(second.sourceId, second.node).tags, ['openai-primary']);
  attributes.preferAi(entries, second, 'openai', 'backup');
  assert.deepEqual(attributes.describe(second.sourceId, second.node).tags, ['openai-backup']);
  attributes.preferAi(entries, second, 'openai', 'auto');
  assert.deepEqual(attributes.describe(second.sourceId, second.node).tags, []);
  assert.throws(() => attributes.preferAi(entries, first, 'invalid', 'primary'));
});

test('AI preset publishes from stored evidence through the normal profile entry point', async (t) => {
  const { profileService } = await import('../src/services/profiles.mjs');
  const { parse } = await import('yaml');
  const store = openStore(':memory:');
  t.after(() => store.close());
  const attributes = nodeAttributesService({ store });
  const source = store.create('source', { name: 'Fixture', enabled: true });
  store.saveSnapshot('source', source, { nodes: [node] });
  attributes.recordSample(source.id, node, { ok: true, exitIp: '203.0.113.1', latencyMs: 20 });
  attributes.recordMedia(source.id, node, { openai: { status: 'reachable' } });
  const profiles = profileService({ store, nodeAttributes: attributes });
  const profile = profiles.create({
    name: 'AI fixture',
    target: 'mihomo',
    preset: 'ai-stable',
    sources: null,
  });
  await profiles.publish(profile.id);
  const artifact = await profiles.render(profiles.get(profile.id));
  const exported = parse(artifact.text);
  assert.deepEqual(exported['proxy-groups'].find(({ name }) => name === 'OpenAI').proxies, [
    'fixture',
  ]);
  assert.doesNotMatch(artifact.text, /samples:|checkedAt:|successRate:/);
});

test('an explicit backup follows the best primary after clearing the primary preference', () => {
  const backup = { ...evidence('a'), tags: ['openai-backup'] };
  const automatic = evidence('b');
  const alternate = evidence('c');
  assert.deepEqual(aiCandidates([backup, alternate, automatic], 'openai'), [
    automatic,
    backup,
    alternate,
  ]);
  assert.deepEqual(aiCandidates([backup], 'openai'), [backup]);
});
