import { resolve4, resolve6 } from 'node:dns/promises';
import { isIP } from 'node:net';
import { AppError } from './errors.mjs';
import { regionOf } from './regions.mjs';

export const OPERATIONS = [
  { id: 'keep', label: '正则保留', input: '匹配正则' },
  { id: 'drop', label: '正则排除', input: '匹配正则' },
  { id: 'region', label: '地区筛选', input: '地区代码，以逗号分隔' },
  { id: 'protocol', label: '协议筛选', input: '协议，以逗号分隔' },
  { id: 'rename', label: '批量重命名', input: '匹配正则', replacement: true },
  {
    id: 'sort',
    label: '按名称排序',
    choices: [
      ['asc', '正序'],
      ['desc', '逆序'],
      ['random', '随机'],
    ],
  },
  { id: 'priority', label: '关键词前置', input: '匹配正则' },
  {
    id: 'flag',
    label: '地区旗帜',
    choices: [
      ['add', '加旗帜'],
      ['remove', '去旗帜'],
    ],
  },
  {
    id: 'dedupe',
    label: '删除重复节点',
    input: '比对字段，以逗号分隔',
    default: 'server,port,type',
  },
  { id: 'set', label: '批量设置节点属性', input: 'JSON 对象，如 {"udp":true}' },
  {
    id: 'resolve',
    label: '将域名解析为 IP',
    choices: [
      ['ipv4', 'IPv4'],
      ['ipv6', 'IPv6'],
    ],
  },
];

function compilePattern(value) {
  try {
    return new RegExp(value, 'iu');
  } catch {
    throw new AppError('处理步骤中的正则表达式无效');
  }
}

function fieldsFrom(value) {
  return value.split(/[\s,，]+/u).filter(Boolean);
}

export function validatePipeline(pipeline = []) {
  if (!Array.isArray(pipeline) || pipeline.length > 30)
    throw new AppError('处理流程最多支持 30 个步骤');
  return pipeline.map(({ type, value, replacement } = {}) => {
    const operation = OPERATIONS.find(({ id }) => id === type);
    if (!operation || typeof value !== 'string' || !value.trim() || value.length > 1500)
      throw new AppError('请填写有效的处理步骤');
    if (operation.choices && !operation.choices.some(([choice]) => choice === value))
      throw new AppError('处理步骤选项无效');
    if (['keep', 'drop', 'rename', 'priority'].includes(type)) compilePattern(value);
    if (type === 'set') readProperties(value);
    return {
      type,
      value,
      ...(type === 'rename' && { replacement: String(replacement ?? '').slice(0, 1500) }),
    };
  });
}

function readProperties(value) {
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // The editor presents one message for invalid JSON and non-object values.
  }
  throw new AppError('节点属性需要填写 JSON 对象');
}

function dedupe(nodes, fields) {
  const seen = new Set();
  return nodes.filter((node) => {
    const key = JSON.stringify(fields.map((field) => node[field]));
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function resolveNodes(nodes, version) {
  const resolve = version === 'ipv6' ? resolve6 : resolve4;
  const result = [];
  const resolved = new Map();
  for (const node of nodes) {
    if (!node.server || isIP(node.server)) {
      result.push(node);
      continue;
    }
    if (!resolved.has(node.server)) {
      resolved.set(node.server, await resolve(node.server).catch(() => []));
    }
    const [server] = resolved.get(node.server);
    result.push(
      server
        ? {
            ...node,
            server,
            [node.type === 'vless' || node.type === 'vmess' ? 'servername' : 'sni']:
              node.servername ?? node.sni ?? node.server,
          }
        : node,
    );
  }
  return result;
}

export async function runPipeline(input, pipeline, onStep) {
  let nodes = input;
  for (const { type, value, replacement } of pipeline) {
    const previous = nodes;
    switch (type) {
      case 'keep':
      case 'drop': {
        const pattern = compilePattern(value);
        nodes = nodes.filter(({ name }) => pattern.test(String(name)) === (type === 'keep'));
        break;
      }
      case 'region':
      case 'protocol': {
        const values = fieldsFrom(value).map((field) => field.toLowerCase());
        nodes = nodes.filter((node) =>
          values.includes(type === 'region' ? regionOf(node.name)?.code.toLowerCase() : node.type),
        );
        break;
      }
      case 'rename': {
        const pattern = new RegExp(value, 'giu');
        nodes = nodes.map((node) => ({
          ...node,
          name: node.name.replace(pattern, replacement) || node.name,
        }));
        break;
      }
      case 'sort':
        nodes = [...nodes];
        if (value === 'random') {
          for (let i = nodes.length - 1; i > 0; i -= 1) {
            const j = Math.floor(Math.random() * (i + 1));
            [nodes[i], nodes[j]] = [nodes[j], nodes[i]];
          }
        } else {
          const direction = value === 'desc' ? -1 : 1;
          nodes.sort((a, b) => direction * a.name.localeCompare(b.name, 'zh', { numeric: true }));
        }
        break;
      case 'priority': {
        const pattern = compilePattern(value);
        nodes = [...nodes].sort(
          (a, b) => Number(pattern.test(b.name)) - Number(pattern.test(a.name)),
        );
        break;
      }
      case 'flag':
        nodes = nodes.map((node) => {
          const bare = node.name.replace(/\p{Regional_Indicator}{2}\s*/gu, '').trim() || node.name;
          const region = regionOf(node.name);
          return { ...node, name: value === 'add' && region ? `${region.flag} ${bare}` : bare };
        });
        break;
      case 'dedupe':
        nodes = dedupe(nodes, fieldsFrom(value));
        break;
      case 'set': {
        const properties = readProperties(value);
        nodes = nodes.map((node) => ({
          ...node,
          ...properties,
          name: String(properties.name ?? node.name),
        }));
        break;
      }
      case 'resolve':
        nodes = await resolveNodes(nodes, value);
        break;
    }
    onStep?.({
      type,
      before: previous.length,
      after: nodes.length,
      beforeNames: previous.slice(0, 8).map(({ name }) => name),
      afterNames: nodes.slice(0, 8).map(({ name }) => name),
    });
  }
  return nodes;
}
