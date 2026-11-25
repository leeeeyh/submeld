export function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonicalValue(value[key])]),
  );
}

export function connectionFields({ name, _subName, _subDisplayName, id, ...data }) {
  return canonicalValue(data);
}

export function nodeConnectionKey(node) {
  return JSON.stringify(connectionFields(node));
}
