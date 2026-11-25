import { nodeConnectionKey } from './node-identity.mjs';

const countryNames = new Intl.DisplayNames(['zh-CN'], { type: 'region', fallback: 'none' });
const shortNames = new Map([
  ['HK', '香港'],
  ['TW', '台湾'],
  ['MO', '澳门'],
]);

function locationName(exitLocation) {
  const code = exitLocation?.countryCode;
  if (!exitLocation?.ip || !/^[A-Z]{2}$/.test(code ?? '') || code === 'ZZ') {
    return '出口地区未确认';
  }
  return shortNames.get(code) ?? countryNames.of(code) ?? '出口地区未确认';
}

export function nameExitNodes(entries) {
  const titles = new Map();
  for (const entry of entries) {
    const source = entry.sourceName?.replace(/[\u0000-\u001f\u007f,]+/g, ' ').trim();
    const title = `${source || '来源未确认'}-${locationName(entry.exitLocation)}`;
    const peers = titles.get(title) ?? [];
    peers.push(entry);
    titles.set(title, peers);
  }

  const names = new Map();
  const used = new Set(titles.keys());
  for (const [title, peers] of titles) {
    if (peers.length === 1) {
      names.set(peers[0].node.name, title);
      continue;
    }
    const sorted = peers
      .map(({ node }) => ({ name: node.name, key: nodeConnectionKey(node) }))
      .sort((a, b) => a.key.localeCompare(b.key, 'en') || a.name.localeCompare(b.name, 'en'));
    let index = 1;
    for (const { name } of sorted) {
      let label;
      do {
        label = `${title}-${String(index++).padStart(2, '0')}`;
      } while (used.has(label));
      names.set(name, label);
      used.add(label);
    }
  }

  const locations = new Map();
  const nodes = entries.map(({ node, nodeName, exitLocation }) => {
    const name = names.get(node.name);
    locations.set(name, { nodeName, exitLocation });
    const dialer = node['dialer-proxy'];
    return { ...node, name, ...(names.has(dialer) && { 'dialer-proxy': names.get(dialer) }) };
  });
  return { nodes, locations };
}
