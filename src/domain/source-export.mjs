import { createHash } from 'node:crypto';
import { nodeConnectionKey } from './node-identity.mjs';

export function connectivityKey(node) {
  return createHash('sha256').update(nodeConnectionKey(node)).digest('base64url');
}

export function exportSourceNodes({ config, snapshot }) {
  const nodes = snapshot?.nodes ?? [];
  if (!config.hideFailedNodes) return nodes;
  const results = snapshot?.connectivity?.results ?? {};
  return nodes.filter((node) => results[connectivityKey(node)] !== 'failed');
}
