import { Resolver } from 'node:dns/promises';
import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import ipaddr from 'ipaddr.js';

const CONCURRENCY = 10;
const QUERY_TIMEOUT = 3_000;
const BATCH_TIMEOUT = 20_000;
const SYNTHETIC_RANGES = [
  ipaddr.parseCIDR('198.18.0.0/15'),
  ipaddr.parseCIDR('fdfe:dcba:9876::/64'),
];
const FAMILIES = [
  { version: 4, label: 'IPv4', record: 1 },
  { version: 6, label: 'IPv6', record: 28 },
];
const DNS_MESSAGES = {
  ENOTFOUND: '域名不存在',
  EREFUSED: 'DNS 拒绝查询',
  ESERVFAIL: 'DNS 服务无法解析',
  ETIMEOUT: 'DNS 查询超时',
  ECANCELLED: '批量查询超时',
  ECONNREFUSED: '无法连接 DNS 服务',
  PRIVATE_HOST: '此域名仅使用系统 DNS 查询',
};

function hostOf(node) {
  if (node.type === 'direct' || typeof node.server !== 'string') return '';
  const host = node.server.trim().replace(/^\[([^\]]+)\]$/, '$1');
  if (isIP(host)) return ipaddr.parse(host).toString();
  if (!host || /[\s:/@?#\\]/u.test(host)) return '';
  const domain = domainToASCII(host.replace(/\.$/, '')).toLowerCase();
  return domain.length <= 253 &&
    domain.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
    ? domain
    : '';
}

function dnsError(code) {
  return Object.assign(new Error('DNS query failed'), { code });
}

export function nodeAddressResolver(mode, { request = fetch } = {}) {
  if (mode === 'system') {
    const resolver = new Resolver({ timeout: QUERY_TIMEOUT, tries: 1 });
    return {
      resolve: (host, { version }) =>
        version === 4 ? resolver.resolve4(host) : resolver.resolve6(host),
      cancel: () => resolver.cancel(),
    };
  }

  return {
    async resolve(host, { record }, deadline) {
      if (!host.includes('.') || /(?:^|\.)(local|localhost|lan|internal|home\.arpa)$/i.test(host)) {
        throw dnsError('PRIVATE_HOST');
      }
      const url = new URL('https://dns.google/resolve');
      url.search = new URLSearchParams({
        name: host,
        type: String(record),
        edns_client_subnet: '0.0.0.0/0',
      }).toString();
      const response = await request(url, {
        headers: { Accept: 'application/dns-json' },
        redirect: 'error',
        signal: AbortSignal.any([deadline, AbortSignal.timeout(QUERY_TIMEOUT)]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw dnsError('ESERVFAIL');
      }
      const data = await response.json();
      if (data.Status === 3) throw dnsError('ENOTFOUND');
      if (data.Status === 5) throw dnsError('EREFUSED');
      if (data.Status !== 0 || data.TC) throw dnsError('ESERVFAIL');
      return (data.Answer ?? [])
        .filter(({ type }) => type === record)
        .map(({ data: value }) => value);
    },
  };
}

function addressParts(addresses) {
  const valid = new Set();
  const synthetic = new Set();
  for (const address of addresses) {
    if (!isIP(address)) continue;
    const ip = ipaddr.parse(address);
    const normalized = ip.toString();
    const mapped = ipaddr.process(address);
    const destination = SYNTHETIC_RANGES.some(
      ([prefix, bits]) => prefix.kind() === mapped.kind() && mapped.match(prefix, bits),
    )
      ? synthetic
      : valid;
    destination.add(normalized);
  }
  return { addresses: [...valid], fakeIps: [...synthetic] };
}

async function queryFamily(host, family, resolver, deadline) {
  let answers = [];
  let issue;
  const literal = isIP(host);
  try {
    if (literal) {
      if (literal === family.version) answers = [host];
    } else if (deadline.aborted) {
      throw dnsError('ECANCELLED');
    } else {
      answers = (await resolver.resolve(host, family, deadline)).filter(
        (ip) => isIP(ip) === family.version,
      );
    }
  } catch (error) {
    if (error.code !== 'ENODATA') {
      const message = deadline.aborted
        ? DNS_MESSAGES.ECANCELLED
        : error.name === 'TimeoutError'
          ? DNS_MESSAGES.ETIMEOUT
          : Object.hasOwn(DNS_MESSAGES, error.code)
            ? DNS_MESSAGES[error.code]
            : 'DNS 查询失败';
      issue = { family: family.label, message };
    }
  }
  return { ...addressParts(answers), issue };
}

async function inspectHost(host, resolver, deadline, metadata) {
  const [v4, v6] = await Promise.all(
    FAMILIES.map((family) => queryFamily(host, family, resolver, deadline)),
  );
  const { addresses: ipv4 } = v4;
  const { addresses: ipv6 } = v6;
  const fakeIps = [...v4.fakeIps, ...v6.fakeIps];
  const issues = [v4.issue, v6.issue].filter(Boolean);
  let status = 'unresolved';
  if (ipv4.length || ipv6.length) status = fakeIps.length || issues.length ? 'partial' : 'resolved';
  else if (fakeIps.length) status = 'fake-ip';
  return {
    status,
    ipv4: await Promise.all(ipv4.map(metadata)),
    ipv6: await Promise.all(ipv6.map(metadata)),
    fakeIps,
    issues,
  };
}

export async function inspectNodeAddresses(nodes, { resolver, metadata, databases }) {
  const endpoints = nodes.map((node) => ({ name: node.name, type: node.type, host: hostOf(node) }));
  const hosts = [...new Set(endpoints.map(({ host }) => host).filter(Boolean))];
  const addressesByHost = new Map();
  const metadataByAddress = new Map();
  const deadline = AbortSignal.timeout(BATCH_TIMEOUT);
  const cancel = () => resolver.cancel?.();
  deadline.addEventListener('abort', cancel, { once: true });
  const remaining = hosts.values();
  const details = (ip) => {
    if (!metadataByAddress.has(ip)) metadataByAddress.set(ip, metadata(ip));
    return metadataByAddress.get(ip);
  };

  async function worker() {
    for (const host of remaining)
      addressesByHost.set(host, await inspectHost(host, resolver, deadline, details));
  }

  try {
    await Promise.all(Array.from({ length: Math.min(hosts.length, CONCURRENCY) }, worker));
  } finally {
    deadline.removeEventListener('abort', cancel);
  }

  return {
    totalNodes: nodes.length,
    distinctHosts: hosts.length,
    databases,
    rows: endpoints.map((node) => ({
      ...node,
      ...(addressesByHost.get(node.host) ?? {
        status: 'no-host',
        ipv4: [],
        ipv6: [],
        fakeIps: [],
        issues: [],
      }),
    })),
  };
}
