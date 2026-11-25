const clashKinds = {
  domain: 'DOMAIN',
  domainSuffix: 'DOMAIN-SUFFIX',
  domainKeyword: 'DOMAIN-KEYWORD',
  network: 'IP-CIDR',
  network6: 'IP-CIDR6',
  geoip: 'GEOIP',
  geosite: 'GEOSITE',
  ruleSet: 'RULE-SET',
  fallback: 'MATCH',
};
const neutralKinds = new Map(Object.entries(clashKinds).map(([kind, token]) => [token, kind]));

export function toClashRule({ kind, value, target, resolve }) {
  const token = clashKinds[kind];
  if (kind === 'fallback') return `${token},${target}`;
  return [token, value, target, ...(resolve === false ? ['no-resolve'] : [])].join(',');
}

export function fromClashRules(rules) {
  return rules.flatMap((line) => {
    const [token, value, target, option] = line.split(',');
    const kind = neutralKinds.get(token);
    if (!kind) return [];
    if (kind === 'fallback') return [{ kind, target: value }];
    return [{ kind, value, target, ...(option === 'no-resolve' && { resolve: false }) }];
  });
}
