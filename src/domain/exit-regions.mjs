import { REGIONS } from './regions.mjs';

const PRIORITY_COUNTRIES = new Set(['US', 'SG', 'JP', 'TW', 'HK']);
const COUNTRY_NAMES = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' });
const UNKNOWN_COUNTRIES = new Set(['EU', 'EZ', 'QO', 'UN', 'XA', 'XB', 'XX', 'ZZ']);
const UNKNOWN_CITIES = new Set(['none', 'null', 'other', 'unknown', 'unspecified', '未知', '不详']);

const CITY_NAMES = {
  US: [
    ['圣何塞', '聖何塞', '圣荷西', '聖荷西', 'San Jose', 'SanJose'],
    ['洛杉矶', '洛杉磯', 'Los Angeles', 'LosAngeles'],
    ['旧金山', '舊金山', '三藩市', 'San Francisco', 'SanFrancisco'],
    ['纽约', '紐約', 'New York City', 'New York', 'NewYork'],
    ['西雅图', '西雅圖', 'Seattle'],
    ['芝加哥', 'Chicago'],
    ['达拉斯', '達拉斯', 'Dallas'],
    ['凤凰城', '鳳凰城', 'Phoenix', 'Phoenix (Southbank)'],
    ['锡拉丘兹', '錫拉丘茲', 'Syracuse', 'Syracuse (Eastside)'],
    ['圣迭戈', '聖迭戈', '圣地亚哥', '聖地牙哥', 'San Diego', 'SanDiego'],
    ['阿什本', 'Ashburn'],
    ['亚特兰大', '亞特蘭大', 'Atlanta'],
    ['华盛顿特区', '華盛頓特區', 'Washington DC', 'Washington D.C.'],
  ],
  JP: [
    ['东京', '東京', '東京都', 'Tokyo', 'Shibuya City', '渋谷'],
    ['大阪', '大阪市', 'Osaka'],
    ['名古屋', '名古屋市', 'Nagoya'],
    ['横滨', '橫濱', '横浜', 'Yokohama'],
    ['福冈', '福岡', '福岡市', 'Fukuoka'],
    ['札幌', '札幌市', 'Sapporo'],
    ['京都', '京都市', 'Kyoto'],
    ['神户', '神戶', '神戸', 'Kobe'],
  ],
};

function searchText(value) {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[\s_.-]+/gu, ' ')
    .trim();
}

const countryLabels = new Set(REGIONS.flatMap(({ code, name }) => [code, name].map(searchText)));
const cities = Object.entries(CITY_NAMES).flatMap(([code, groups]) =>
  groups.map(([city, ...aliases]) => ({
    code,
    city,
    names: [...new Set([city, ...aliases].map(searchText))],
  })),
);
const cityAliases = new Map(cities.flatMap((city) => city.names.map((name) => [name, city])));

export function normalizeExitCityLabel(countryCode, value) {
  if (typeof value !== 'string') return null;
  const known = cityAliases.get(searchText(value));
  return known && known.code === countryCode ? known.city : value;
}

const labelPatterns = cities.map((city) => ({
  ...city,
  pattern: new RegExp(
    [...city.names]
      .sort((left, right) => right.length - left.length)
      .map((name) => {
        const literal = RegExp.escape(name);
        return /^[a-z]/u.test(name) ? `(?<![a-z])${literal}(?![a-z])` : literal;
      })
      .join('|'),
    'gu',
  ),
}));

function measuredCountry(location) {
  const code =
    typeof location?.countryCode === 'string' && location.countryCode.trim().toUpperCase();
  if (!code || !/^[A-Z]{2}$/u.test(code) || UNKNOWN_COUNTRIES.has(code)) return null;
  return COUNTRY_NAMES.of(code) ? code : null;
}

function cityInLabel(label) {
  const matches = labelPatterns
    .flatMap((entry) =>
      Array.from(label.matchAll(entry.pattern), ({ index, 0: text }) => ({
        entry,
        start: index,
        end: index + text.length,
      })),
    )
    .sort((left, right) => left.start - right.start || right.end - left.end);
  // For example, 東京都 contains 京都, but only the longer Tokyo name was intended.
  let previous = null;
  for (const match of matches) {
    if (previous) {
      const shadowed =
        match.end < previous.end || (match.end === previous.end && match.start > previous.start);
      if (shadowed) continue;
      if (previous.entry !== match.entry) return null;
    }
    previous = match;
  }
  return previous?.entry ?? null;
}

function labelInfo(name) {
  const label = typeof name === 'string' ? name.normalize('NFKC').replaceAll('_', ' ') : '';
  const countries = REGIONS.filter(({ pattern }) => pattern.test(label)).map(({ code }) => code);
  const city = cityInLabel(searchText(label));
  const [country] = countries;
  return {
    code: countries.length === 0 ? city?.code : countries.length === 1 ? country : null,
    city: countries.every((code) => code === city?.code) ? city : null,
  };
}

function measuredCity(location, code, now) {
  const { checkedAt, city: input, country } = location;
  const age =
    typeof checkedAt === 'string' && /^\d{4}-\d{2}-\d{2}T/u.test(checkedAt)
      ? now - Date.parse(checkedAt)
      : NaN;
  if (!Number.isFinite(age) || age < 0 || typeof input !== 'string') return null;
  if (/[\p{Cc}\p{Cf}]/u.test(input)) return null;
  const city = input.normalize('NFKC').trim().replace(/ +/gu, ' ');
  const key = searchText(city);
  const describedCountry = labelInfo(country).code;
  if (
    UNKNOWN_CITIES.has(key) ||
    countryLabels.has(key) ||
    key === searchText(COUNTRY_NAMES.of(code)) ||
    (describedCountry && describedCountry !== code) ||
    (typeof country === 'string' && key === searchText(country))
  ) {
    return null;
  }
  const known = cityAliases.get(key);
  if (known) return known.code === code ? known.city : null;
  if (city.length > 48 || !/^\p{L}[\p{L}\p{M}\p{N} .·'’‐‑-]*$/u.test(city)) return null;
  return city;
}

export function routingRegion(
  nodeName,
  exitLocation,
  { now = Date.now(), useNameFallback = true } = {},
) {
  const measured = measuredCountry(exitLocation);
  const label = useNameFallback ? labelInfo(nodeName) : {};
  const country = measured ?? label.code;
  const code = PRIORITY_COUNTRIES.has(country) ? country : 'other';
  if (code === 'US' || code === 'JP') {
    const city = measured && measuredCity(exitLocation, code, now);
    if (city) return { code, city, citySource: 'measured' };
    if (label.city?.code === code) return { code, city: label.city.city, citySource: 'name' };
  }
  return { code, city: null, citySource: null };
}
