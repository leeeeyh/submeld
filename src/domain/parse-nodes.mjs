import { parse } from 'yaml';
import { AppError } from './errors.mjs';

const TYPES = new Set([
  'ss',
  'ssr',
  'vmess',
  'vless',
  'trojan',
  'hysteria',
  'hysteria2',
  'tuic',
  'anytls',
  'http',
  'socks5',
  'snell',
  'wireguard',
  'mieru',
  'ssh',
  'direct',
  'sudoku',
  'trusttunnel',
  'juicity',
  'masque',
  'gost',
  'shadowquic',
  'tailscale',
  'zerotier',
  'openvpn',
  'easy-tier',
  'naive',
]);
const LINKS =
  /^(ss|ssr|vmess|vless|trojan|hy2|hysteria2|hysteria|tuic|anytls|socks5|socks5\+tls|http|https):\/\//i;
const URI_SCHEME = /^[a-z][a-z\d+.-]*:\/\//i;

function decode(value) {
  return decodeURIComponent(value);
}

function unbase64(value) {
  const data = value.replace(/\s/g, '');
  if (!/^[A-Za-z0-9_+/-]+={0,2}$/.test(data)) throw new Error('Base64');
  return Buffer.from(data, 'base64').toString('utf8');
}

function paramsOf(searchParams, ...keys) {
  return keys.map((key) => searchParams.get(key)).find(Boolean) || undefined;
}

function pick(values) {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
}

function flag(value) {
  return value == null ? undefined : /^(1|true)$/i.test(value);
}

function tlsOptions(query, serverNameKey) {
  const publicKey = query.get('pbk');
  return pick({
    [serverNameKey]: paramsOf(query, 'sni', 'peer'),
    'skip-cert-verify': flag(paramsOf(query, 'allowInsecure', 'insecure')),
    'client-fingerprint': paramsOf(query, 'fp'),
    alpn: paramsOf(query, 'alpn')?.split(','),
    'reality-opts': publicKey
      ? { 'public-key': publicKey, 'short-id': query.get('sid') || '' }
      : undefined,
  });
}

function transport(network, options) {
  switch (network) {
    case 'httpupgrade':
    case 'ws':
      return {
        network: 'ws',
        'ws-opts': pick({
          path: options.path || '/',
          headers: options.host ? { Host: options.host } : undefined,
          'max-early-data': options.earlyData ? Number(options.earlyData) : undefined,
          'early-data-header-name': options.earlyHeader,
          'v2ray-http-upgrade': network === 'httpupgrade' ? true : undefined,
        }),
      };
    case 'grpc':
      return {
        network,
        'grpc-opts': { 'grpc-service-name': options.serviceName || options.path || '' },
      };
    case 'h2':
      return { network, 'h2-opts': pick({ host: options.host?.split(','), path: options.path }) };
    case 'http':
      return {
        network,
        'http-opts': pick({
          path: options.path ? [options.path] : ['/'],
          headers: options.host ? { Host: options.host.split(',') } : undefined,
        }),
      };
    case 'xhttp':
      return {
        network,
        'xhttp-opts': pick({ path: options.path || '/', host: options.host, mode: options.mode }),
      };
    case 'tcp':
    case 'none':
    case undefined:
      return {};
    default:
      throw new Error('Transport');
  }
}

function shadowsocks(line) {
  const [main, name] = line.slice(5).split('#');
  const [value, options] = main.split('?');
  const normalized = value.replace(/\/$/, '');
  const at = normalized.lastIndexOf('@');
  let decoded = at < 0 ? unbase64(decode(normalized)) : normalized;
  const credentials = decoded.slice(0, decoded.lastIndexOf('@'));
  const endpoint = new URL(`http://${decoded.slice(decoded.lastIndexOf('@') + 1)}`);
  const secret = credentials.includes(':') ? decode(credentials) : unbase64(decode(credentials));
  const colon = secret.indexOf(':');
  if (colon < 1) throw new Error('Credentials');
  const [plugin, ...parts] = (new URLSearchParams(options).get('plugin') || '').split(';');
  const config = new Map(
    parts.map((part) => {
      const [key, ...value] = part.split('=');
      return [key, value.join('=') || true];
    }),
  );
  const node = {
    name: name ? decode(name) : endpoint.hostname,
    type: 'ss',
    server: endpoint.hostname,
    port: Number(endpoint.port) || 80,
    cipher: secret.slice(0, colon),
    password: secret.slice(colon + 1),
    udp: true,
  };
  if (['obfs-local', 'simple-obfs', 'obfs'].includes(plugin)) {
    node.plugin = 'obfs';
    node['plugin-opts'] = pick({ mode: config.get('obfs'), host: config.get('obfs-host') });
  } else if (plugin === 'v2ray-plugin') {
    node.plugin = plugin;
    node['plugin-opts'] = pick({
      mode: config.get('mode') || 'websocket',
      host: config.get('host'),
      path: config.get('path'),
      tls: config.has('tls'),
    });
  } else if (plugin) {
    throw new Error('Plugin');
  }
  return node;
}

function shadowsocksR(line) {
  const [value, options] = unbase64(line.slice(6)).split('/?');
  const [server, port, protocol, cipher, obfs, password] = value.split(':');
  const query = new URLSearchParams(options);
  const param = (key) => (query.get(key) ? unbase64(query.get(key)) : undefined);
  return pick({
    name: param('remarks') ?? server,
    type: 'ssr',
    server,
    port,
    protocol,
    cipher,
    obfs,
    password: unbase64(password),
    'protocol-param': param('protoparam'),
    'obfs-param': param('obfsparam'),
    udp: true,
  });
}

function vmess(line) {
  const value = JSON.parse(unbase64(line.slice(8)));
  const network = value.net === 'tcp' && value.type === 'http' ? 'http' : value.net;
  return pick({
    name: value.ps || value.add,
    type: 'vmess',
    server: value.add,
    port: value.port,
    uuid: value.id,
    alterId: Number(value.aid || 0),
    cipher: value.scy || 'auto',
    tls: value.tls === 'tls',
    servername: value.sni || undefined,
    udp: true,
    'client-fingerprint': value.fp || undefined,
    alpn: value.alpn ? String(value.alpn).split(',') : undefined,
    ...transport(network, { path: value.path, host: value.host }),
  });
}

function fromUrl(line) {
  if (line.startsWith('ss://')) return shadowsocks(line);
  if (line.startsWith('ssr://')) return shadowsocksR(line);
  if (line.startsWith('vmess://')) return vmess(line);
  const url = new URL(line);
  const scheme = url.protocol.slice(0, -1);
  const type = { hy2: 'hysteria2', https: 'http', 'socks5+tls': 'socks5' }[scheme] || scheme;
  const query = url.searchParams;
  const port = url.port || ({ http: 80, socks5: 1080 }[scheme] ?? 443);
  const name = url.hash ? decode(url.hash.slice(1)) : url.hostname;
  const base = { name, type, server: url.hostname, port };
  const user = decode(url.username);
  const password = decode(url.password);
  if (['http', 'socks5'].includes(type)) {
    return pick({
      ...base,
      username: user || undefined,
      password: password || undefined,
      tls: ['https', 'socks5+tls'].includes(scheme),
      ...tlsOptions(query, 'sni'),
    });
  }
  if (['vless', 'trojan'].includes(type)) {
    const opts = {
      host: paramsOf(query, 'host'),
      path: paramsOf(query, 'path'),
      serviceName: paramsOf(query, 'serviceName'),
      mode: paramsOf(query, 'mode'),
      earlyData: paramsOf(query, 'ed'),
      earlyHeader: paramsOf(query, 'eh'),
    };
    const network =
      query.get('type') === 'tcp' && query.get('headerType') === 'http'
        ? 'http'
        : paramsOf(query, 'type');
    const credentials =
      type === 'vless'
        ? {
            uuid: user,
            tls: ['tls', 'reality'].includes(query.get('security')),
            flow: paramsOf(query, 'flow'),
            encryption: paramsOf(query, 'encryption'),
          }
        : { password: user };
    return pick({
      ...base,
      ...credentials,
      udp: true,
      ...tlsOptions(query, type === 'vless' ? 'servername' : 'sni'),
      ...transport(network, opts),
    });
  }
  if (type === 'tuic') {
    return pick({
      ...base,
      uuid: user || undefined,
      password: password || undefined,
      token: password ? undefined : user,
      'congestion-controller': paramsOf(query, 'congestion_control', 'congestion-controller'),
      'udp-relay-mode': paramsOf(query, 'udp_relay_mode', 'udp-relay-mode'),
      'reduce-rtt': flag(paramsOf(query, 'reduce-rtt', 'reduce_rtt')),
      ...tlsOptions(query, 'sni'),
    });
  }
  return pick({
    ...base,
    ...tlsOptions(query, 'sni'),
    ...(type === 'hysteria'
      ? { 'auth-str': paramsOf(query, 'auth') || user }
      : { password: password ? `${user}:${password}` : user }),
    obfs: paramsOf(query, 'obfs'),
    'obfs-password': paramsOf(query, 'obfs-password'),
    ports: paramsOf(query, 'mport', 'ports'),
    up: paramsOf(query, 'up', 'upmbps'),
    down: paramsOf(query, 'down', 'downmbps'),
  });
}

function normalize(node) {
  if (!node || typeof node !== 'object') return null;
  const name = String(node.name ?? '').trim();
  const type = String(node.type ?? '').toLowerCase();
  if (!name || !TYPES.has(type)) return null;
  if (type === 'direct' || ['tailscale', 'zerotier', 'easy-tier'].includes(type))
    return { ...node, name, type };
  const server = typeof node.server === 'string' ? node.server.trim().replace(/^\[|\]$/g, '') : '';
  const port = Number(node.port);
  if (!server || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (['vless', 'vmess'].includes(type) && !node.uuid) return null;
  if (['ss', 'ssr', 'trojan', 'hysteria2', 'anytls'].includes(type) && !node.password) return null;
  return { ...node, name, type, server, port };
}

export function parseSubscription(text) {
  let input = text.trim();
  if (!input) return { nodes: [], providers: [], skipped: 0, format: 'empty', rejected: [] };
  let encoded = false;
  if (!LINKS.test(input)) {
    try {
      const decoded = unbase64(input).trim();
      if (decoded.split(/\r?\n/).some((line) => URI_SCHEME.test(line.trim()))) {
        input = decoded;
        encoded = true;
      }
    } catch {
      // Continue with YAML or the original list.
    }
  }

  let entries;
  let providers = [];
  const lines = input
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
  const uriList =
    lines.some((line) => URI_SCHEME.test(line)) && !/^\s*(proxies|proxy-providers):/m.test(input);
  let format;
  if (uriList) {
    format = encoded ? 'base64-uri' : 'node-uri';
    entries = lines.map((line) => {
      try {
        return LINKS.test(line) ? fromUrl(line) : null;
      } catch {
        return null;
      }
    });
  } else {
    let value;
    try {
      value = parse(input, { maxAliasCount: 40 });
    } catch {
      throw new AppError('无法解析订阅内容，支持 Clash YAML、节点链接及其 Base64 编码');
    }
    if (value?.['proxy-providers'] && typeof value['proxy-providers'] === 'object') {
      providers = Object.values(value['proxy-providers']);
    }
    entries = Array.isArray(value) ? value : (value?.proxies ?? (value?.type ? [value] : []));
    format =
      Array.isArray(value) || value?.proxies || providers.length || value?.type
        ? /^[\[{]/.test(input)
          ? 'clash-json'
          : 'clash-yaml'
        : 'unknown';
  }

  if (!Array.isArray(entries)) throw new AppError('订阅的 proxies 必须是节点列表');
  if (entries.length > 8000 || providers.length > 30)
    throw new AppError('单个来源的节点或节点提供者过多');
  const nodes = [];
  const rejected = [];
  entries.forEach((entry, index) => {
    const node = normalize(entry);
    if (node) nodes.push(node);
    else rejected.push(uriList ? lines[index] : entry);
  });
  return { nodes, providers, skipped: rejected.length, format, rejected };
}
