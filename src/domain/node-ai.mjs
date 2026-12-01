export const AI_SERVICES = [
  {
    id: 'openai',
    name: 'OpenAI',
    url: 'https://api.openai.com/v1/models',
    domains: ['openai.com', 'chatgpt.com', 'oaistatic.com', 'oaiusercontent.com'],
  },
  {
    id: 'claude',
    name: 'Claude',
    url: 'https://api.anthropic.com/v1/models',
    domains: ['anthropic.com', 'claude.ai'],
  },
  {
    id: 'gemini',
    name: 'Gemini',
    expectedStatus: '200/401/403',
    url: 'https://generativelanguage.googleapis.com/v1beta/models',
    domains: ['gemini.google.com', 'generativelanguage.googleapis.com'],
  },
];

export function aiCandidates(nodes, service) {
  const eligible = nodes.filter((node) => {
    const probe = node.media?.[service]?.probe;
    return node.status === 'success' && probe?.status === 'reachable' && !probe.stale;
  });
  const ranked = eligible.sort(
    (a, b) =>
      (b.media[service].probe.samples >= 3) - (a.media[service].probe.samples >= 3) ||
      (b.media[service].probe.successRate ?? 0) - (a.media[service].probe.successRate ?? 0) ||
      (a.stability?.medianMs ?? Infinity) - (b.stability?.medianMs ?? Infinity) ||
      a.name.localeCompare(b.name),
  );
  const primary =
    ranked.find((node) => node.tags?.includes(`${service}-primary`)) ??
    ranked.find((node) => !node.tags?.includes(`${service}-backup`));
  const backup = ranked.find(
    (node) => node !== primary && node.tags?.includes(`${service}-backup`),
  );
  return [primary, backup, ...ranked.filter((node) => node !== primary && node !== backup)].filter(
    Boolean,
  );
}
