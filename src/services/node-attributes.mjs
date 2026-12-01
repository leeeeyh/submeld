import { createHmac, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { AppError } from '../domain/errors.mjs';
import { connectionFields } from '../domain/node-identity.mjs';
import { AI_SERVICES } from '../domain/node-ai.mjs';
import { MEDIA_SERVICES } from '../domain/node-media.mjs';

export const MEDIA_PROBE_STATUSES = Object.freeze([
  'reachable',
  'catalog',
  'restricted',
  'unknown',
  'failed',
]);
const KIND = 'node-attributes';
const KEY_ID = 'node-attributes-key';
const DAY = 24 * 60 * 60 * 1000;
const MEDIA_LIFETIME = 7 * DAY;
const MAX_SAMPLES = 288;
const MAX_TAGS = 24;
const TAG_LIMIT = 40;
const MEDIA_REGION_LIMIT = 50;
const LOCATION_LABEL_LIMIT = 300;

export function parseNodeMultiplier(value) {
  if (typeof value !== 'string') return null;
  const name = value.normalize('NFKC');
  const values = new Set();
  const forms = [
    /(?<![\d.])(\d+(?:\.\d+)?)\s*(?:×|倍|x(?![a-z0-9]))/giu,
    /(?<![a-z0-9.])x\s*(\d+(?:\.\d+)?)(?![a-z0-9.])/giu,
  ];
  for (const form of forms) {
    for (const match of name.matchAll(form)) {
      const number = Number(match[1]);
      if (Number.isFinite(number)) values.add(number);
    }
  }
  return values.size === 1 ? values.values().next().value : null;
}

function visibleText(value) {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f]|[a-z][a-z0-9+.-]*:\/\//i.test(value))
    return null;
  return value.normalize('NFC').trim() || null;
}

function tagList(tags) {
  if (!Array.isArray(tags) || tags.length > MAX_TAGS) {
    throw new AppError(`一次最多设置 ${MAX_TAGS} 个标签`);
  }
  return [
    ...new Set(
      tags.map((tag) => {
        const clean = visibleText(tag);
        if (!clean || [...clean].length > TAG_LIMIT) {
          throw new AppError(`标签需要 1 至 ${TAG_LIMIT} 个字符`);
        }
        return clean;
      }),
    ),
  ];
}

function playbackEdit(playback) {
  if (playback === undefined) return null;
  if (
    !playback ||
    !MEDIA_SERVICES.includes(playback.service) ||
    typeof playback.confirmed !== 'boolean'
  ) {
    throw new AppError('请选择流媒体服务与播放确认状态');
  }
  const region = visibleText(playback.region);
  if (
    playback.region != null &&
    playback.region !== '' &&
    (!region || [...region].length > MEDIA_REGION_LIMIT)
  ) {
    throw new AppError(`播放地区最多填写 ${MEDIA_REGION_LIMIT} 个字符`);
  }
  return { service: playback.service, confirmed: playback.confirmed, region };
}

function validAddress(value) {
  return typeof value === 'string' && isIP(value) ? ipaddr.process(value).toString() : null;
}

function country(value) {
  return typeof value === 'string' && /^[a-z]{2}$/i.test(value) ? value.toUpperCase() : null;
}

function locationFields(value) {
  const locationLabel = (field) => visibleText(field)?.slice(0, LOCATION_LABEL_LIMIT) ?? null;
  return {
    countryCode: country(value?.countryCode),
    country: locationLabel(value?.country),
    region: locationLabel(value?.region),
    city: locationLabel(value?.city),
  };
}

function hasGeography({ countryCode, country, region, city }) {
  return Boolean(countryCode || country || region || city);
}

function timestamp(value) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function observedLocation(exit) {
  const ip = validAddress(exit?.address);
  if (!ip) return null;
  return {
    ip,
    ...locationFields(exit.location ?? exit),
    checkedAt: timestamp(exit.location?.checkedAt),
  };
}

function recentSamples(snapshot, time) {
  const samples = Array.isArray(snapshot?.samples) ? snapshot.samples : [];
  return samples.filter(({ at }) => time - at < DAY).slice(-MAX_SAMPLES);
}

function stability(samples) {
  if (!samples.length) return { samples: 0, successRate: null, medianMs: null };
  const successful = samples.filter(({ ok }) => ok);
  const latencies = successful.map(({ latencyMs }) => latencyMs).filter(Number.isFinite);
  latencies.sort((a, b) => a - b);
  const center = Math.floor(latencies.length / 2);
  const medianMs = latencies.length
    ? latencies.length % 2
      ? latencies[center]
      : (latencies[center - 1] + latencies[center]) / 2
    : null;
  return {
    samples: samples.length,
    successRate: Math.round((1000 * successful.length) / samples.length) / 10,
    medianMs,
  };
}

function mediaEntry(observation, snapshot, time, lifetime = MEDIA_LIFETIME) {
  if (!observation) return null;
  const { generation, ...fields } = observation;
  const checkedAt = Date.parse(fields.checkedAt);
  const stale =
    generation !== (snapshot.exit?.generation ?? 0) ||
    !Number.isFinite(checkedAt) ||
    time - checkedAt > lifetime;
  return { ...fields, stale };
}

export function nodeAttributesService({ store, now = Date.now }) {
  function optional(id) {
    try {
      return store.get(KIND, id);
    } catch (error) {
      if (error instanceof AppError && error.status === 404) return null;
      throw error;
    }
  }

  function secret(create) {
    const record = optional(KEY_ID);
    if (record) {
      const key = record.config.key;
      if (typeof key !== 'string' || !/^[a-z0-9_-]{43}$/i.test(key)) {
        throw new AppError('节点标注密钥无效', 500);
      }
      return Buffer.from(key, 'base64url');
    }
    if (!create) return null;
    const key = randomBytes(32);
    store.create(KIND, { key: key.toString('base64url') }, KEY_ID);
    return key;
  }

  function fingerprint(sourceId, node, key) {
    return createHmac('sha256', key)
      .update(JSON.stringify([sourceId, connectionFields(node)]))
      .digest('hex');
  }

  function describe(sourceId, node) {
    const key = secret(false);
    const snapshot = (key && optional(fingerprint(sourceId, node, key))?.snapshot) ?? {};
    const time = now();
    const samples = recentSamples(snapshot, time);
    const latest = samples.at(-1);
    const media = Object.fromEntries(
      MEDIA_SERVICES.map((service) => {
        const current = snapshot.media?.[service];
        return [
          service,
          {
            probe: mediaEntry(
              current?.probe,
              snapshot,
              time,
              AI_SERVICES.some(({ id }) => id === service) ? DAY : MEDIA_LIFETIME,
            ),
            confirmation: mediaEntry(current?.confirmation, snapshot, time),
          },
        ];
      }),
    );
    return {
      multiplier: parseNodeMultiplier(node.name),
      tags: snapshot.tags ?? [],
      media,
      status: latest ? (latest.ok ? 'success' : 'failed') : null,
      stability: stability(samples),
      countryCode: snapshot.exit?.countryCode ?? null,
      exitLocation: observedLocation(snapshot.exit),
    };
  }

  function write(id, build) {
    const record = optional(id) ?? store.create(KIND, {}, id);
    return store.saveSnapshot(KIND, record, build(record.snapshot ?? {}));
  }

  function recordSample(sourceId, node, result) {
    store.transaction(() => {
      const id = fingerprint(sourceId, node, secret(true));
      const time = now();
      write(id, (snapshot) => {
        let exit = snapshot.exit;
        const address = result.ok && validAddress(result.exitIp);
        if (address) {
          const changed = Boolean(exit?.address && address !== validAddress(exit.address));
          const observed = locationFields(result);
          const previousLocation = exit?.location ?? locationFields(exit);
          const location =
            !changed && !hasGeography(observed) && hasGeography(previousLocation)
              ? previousLocation
              : {
                  ...observed,
                  checkedAt: timestamp(result.checkedAt) ?? new Date(time).toISOString(),
                };
          exit = {
            address,
            generation: (exit?.generation ?? 0) + Number(changed),
            countryCode: observed.countryCode ?? (!changed ? (exit?.countryCode ?? null) : null),
            location,
          };
        }
        const latencyMs =
          Number.isFinite(result.latencyMs) && result.latencyMs >= 0 ? result.latencyMs : null;
        return {
          ...snapshot,
          ...(exit && { exit }),
          samples: [
            ...recentSamples(snapshot, time),
            { at: time, ok: result.ok === true, latencyMs },
          ].slice(-MAX_SAMPLES),
        };
      });
    });
  }

  function recordMedia(sourceId, node, observations) {
    const services = MEDIA_SERVICES.filter((service) =>
      MEDIA_PROBE_STATUSES.includes(observations?.[service]?.status),
    );
    if (!services.length) return;
    store.transaction(() => {
      const id = fingerprint(sourceId, node, secret(true));
      const checkedAt = new Date(now()).toISOString();
      write(id, (snapshot) => {
        const media = { ...snapshot.media };
        for (const service of services) {
          const { status, detail } = observations[service];
          const isAi = AI_SERVICES.some(({ id }) => id === service);
          const history = isAi
            ? [
                ...(media[service]?.history ?? []).filter(
                  (sample) =>
                    now() - sample.at < DAY &&
                    sample.generation === (snapshot.exit?.generation ?? 0),
                ),
                {
                  at: now(),
                  ok: status === 'reachable',
                  generation: snapshot.exit?.generation ?? 0,
                },
              ].slice(-MAX_SAMPLES)
            : [];
          const evidence = isAi
            ? {
                samples: history.length,
                successRate:
                  Math.round((1000 * history.filter(({ ok }) => ok).length) / history.length) / 10,
              }
            : {};
          media[service] = {
            ...media[service],
            ...(isAi && { history }),
            probe: {
              status,
              ...evidence,
              checkedAt,
              detail: visibleText(detail)?.slice(0, 200) ?? null,
              generation: snapshot.exit?.generation ?? 0,
            },
          };
        }
        return { ...snapshot, media };
      });
    });
  }

  function edit(entries, { tags, operation = 'replace', playback } = {}) {
    if (!['replace', 'add', 'remove'].includes(operation)) throw new AppError('标签操作无效');
    const requested = tags === undefined ? null : tagList(tags);
    const change = playbackEdit(playback);
    if (!requested && !change) throw new AppError('请提供标签修改或播放确认');
    if (!Array.isArray(entries) || !entries.length) throw new AppError('请选择要修改的节点');

    store.transaction(() => {
      const key = secret(true);
      const ids = new Set(entries.map(({ sourceId, node }) => fingerprint(sourceId, node, key)));
      const checkedAt = new Date(now()).toISOString();
      for (const id of ids) {
        write(id, (snapshot) => {
          const output = { ...snapshot };
          if (requested) {
            const previous = snapshot.tags ?? [];
            const next =
              operation === 'replace'
                ? requested
                : operation === 'add'
                  ? [...new Set([...previous, ...requested])]
                  : previous.filter((tag) => !requested.includes(tag));
            if (next.length > MAX_TAGS) throw new AppError(`单个节点最多保留 ${MAX_TAGS} 个标签`);
            output.tags = next;
          }
          if (change) {
            output.media = { ...snapshot.media };
            output.media[change.service] = {
              ...output.media[change.service],
              confirmation: change.confirmed
                ? { checkedAt, region: change.region, generation: snapshot.exit?.generation ?? 0 }
                : null,
            };
          }
          return output;
        });
      }
    });
  }

  function preferAi(entries, selected, service, role) {
    if (
      !AI_SERVICES.some(({ id }) => id === service) ||
      !['primary', 'backup', 'auto'].includes(role)
    ) {
      throw new AppError('AI 主备选择无效');
    }
    store.transaction(() => {
      const key = secret(true);
      const selectedId = fingerprint(selected.sourceId, selected.node, key);
      const ids = new Set(entries.map(({ sourceId, node }) => fingerprint(sourceId, node, key)));
      for (const id of ids) {
        const snapshot = optional(id)?.snapshot;
        if (id !== selectedId && !snapshot?.tags?.includes(`${service}-${role}`)) continue;
        write(id, (current) => {
          const tags = (current.tags ?? []).filter((tag) =>
            id === selectedId
              ? ![`${service}-primary`, `${service}-backup`].includes(tag)
              : tag !== `${service}-${role}`,
          );
          if (id === selectedId && role !== 'auto') tags.push(`${service}-${role}`);
          if (tags.length > MAX_TAGS) throw new AppError(`单个节点最多保留 ${MAX_TAGS} 个标签`);
          return { ...current, tags };
        });
      }
    });
  }

  return { describe, edit, recordSample, recordMedia, preferAi };
}
