import { nodeConnectionKey } from './node-identity.mjs';
import { isIP } from 'node:net';

const countryNames = new Intl.DisplayNames(['zh-CN'], { type: 'region', fallback: 'none' });
const shortNames = new Map([
  ['HK', '香港'],
  ['TW', '台湾'],
  ['MO', '澳门'],
]);
const placeNames = {
  JP: {
    Tokyo: '东京',
    'Tokyo Metropolis': '东京',
    東京都: '东京',
    'Shibuya City': '涩谷',
    渋谷区: '涩谷',
    'Chiyoda City': '千代田',
    千代田区: '千代田',
    'Setagaya City': '世田谷',
    Kitazawa: '北泽',
    'Shinjuku City': '新宿',
    'Chuo City': '中央区',
    Osaka: '大阪',
    Kyoto: '京都',
    Fukuoka: '福冈',
    Nagoya: '名古屋',
    Yokohama: '横滨',
  },
  US: {
    Arizona: '亚利桑那州',
    California: '加利福尼亚州',
    'New York': '纽约州',
    Washington: '华盛顿州',
    Kentucky: '肯塔基州',
    Virginia: '弗吉尼亚州',
    Illinois: '伊利诺伊州',
    Texas: '得克萨斯州',
    Phoenix: '凤凰城',
    Southbank: '南岸',
    'Los Angeles': '洛杉矶',
    'San Jose': '圣何塞',
    'San Francisco': '旧金山',
    Syracuse: '锡拉丘兹',
    Eastside: '东区',
    Seattle: '西雅图',
    'Mount Washington': '芒特华盛顿',
    Chicago: '芝加哥',
    Dallas: '达拉斯',
    Ashburn: '阿什本',
  },
  HK: {
    'Hong Kong': '香港',
    Kowloon: '九龙',
    'New Territories': '新界',
    'Kwai Tsing District': '葵青区',
    'Kau Wa Keng': '九华径',
  },
  SG: { Singapore: '新加坡', 'Queenstown Estate': '女皇镇' },
  TW: { Taiwan: '台湾', Taipei: '台北', 'New Taipei': '新北', Taichung: '台中' },
  CA: {
    Ontario: '安大略省',
    Toronto: '多伦多',
    'British Columbia': '不列颠哥伦比亚省',
    Vancouver: '温哥华',
    'Central Vancouver': '温哥华市中心',
  },
  DE: { Hesse: '黑森州', 'Frankfurt am Main': '法兰克福' },
  GB: { England: '英格兰', London: '伦敦' },
  IT: { Lombardy: '伦巴第', Milan: '米兰' },
  ES: { Madrid: '马德里', Alcobendas: '阿尔科文达斯' },
  TR: { Istanbul: '伊斯坦布尔' },
  UA: { 'Kyiv City': '基辅', Kyiv: '基辅' },
  MD: { 'Chișinău Municipality': '基希讷乌', Chisinau: '基希讷乌' },
};

function locationParts(code, value) {
  if (typeof value !== 'string') return [];
  return value
    .normalize('NFC')
    .split(/[()（）/]+/u)
    .map((part) => part.replace(/[,\u0000-\u001f\u007f]+/g, ' ').trim())
    .filter((part) => part && !isIP(part) && !part.includes('://'))
    .map((part) => (Object.hasOwn(placeNames[code] ?? {}, part) ? placeNames[code][part] : part));
}

function locationName(exitLocation) {
  const code = exitLocation?.countryCode;
  if (!exitLocation?.ip || !/^[A-Z]{2}$/.test(code ?? '') || code === 'ZZ') {
    return '出口地区未确认';
  }
  const country = shortNames.get(code) ?? countryNames.of(code);
  if (!country) return '出口地区未确认';
  const parts = [
    country,
    ...locationParts(code, exitLocation.region),
    ...locationParts(code, exitLocation.city),
    ...locationParts(code, exitLocation.district),
  ];
  const seen = new Set();
  return parts
    .filter((part) => {
      const key = part.toLocaleLowerCase('en');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .join('-');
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
