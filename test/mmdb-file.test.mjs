import assert from 'node:assert/strict';
import { mkdtemp, open, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Reader } from 'mmdb-lib';
import { fileDatabase, openFileDatabase } from '../src/services/mmdb-file.mjs';

const RAW = Symbol('raw');
function typed(type, payload, count = payload.length) {
  let size = count;
  let extra = Buffer.alloc(0);
  if (size >= 65821) {
    extra = Buffer.alloc(3);
    extra.writeUIntBE(size - 65821, 0, 3);
    size = 31;
  } else if (size >= 285) {
    extra = Buffer.alloc(2);
    extra.writeUInt16BE(size - 285);
    size = 30;
  } else if (size >= 29) {
    extra = Buffer.from([size - 29]);
    size = 29;
  }
  return {
    [RAW]: Buffer.concat([
      Buffer.from(type < 8 ? [(type << 5) | size] : [size, type - 7]),
      extra,
      payload,
    ]),
  };
}
function encode(value) {
  if (value?.[RAW]) return value[RAW];
  if (typeof value === 'string') return encode(typed(2, Buffer.from(value)));
  if (typeof value === 'boolean') return encode(typed(14, Buffer.alloc(0), Number(value)));
  if (Buffer.isBuffer(value)) return encode(typed(4, value));
  if (typeof value === 'number') {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(value);
    return encode(typed(6, b));
  }
  if (Array.isArray(value))
    return encode(typed(11, Buffer.concat(value.map(encode)), value.length));
  const entries = Object.entries(value);
  return encode(
    typed(
      7,
      Buffer.concat(entries.flatMap(([key, value]) => [encode(key), encode(value)])),
      entries.length,
    ),
  );
}
function tree(recordSize, left, right) {
  if (recordSize === 28) {
    const b = Buffer.alloc(7);
    b.writeUIntBE(left & 0xffffff, 0, 3);
    b[3] = Math.floor(left / 2 ** 24) * 16 + Math.floor(right / 2 ** 24);
    b.writeUIntBE(right & 0xffffff, 4, 3);
    return b;
  }
  const width = recordSize / 8,
    b = Buffer.alloc(width * 2);
  b.writeUIntBE(left, 0, width);
  b.writeUIntBE(right, width, width);
  return b;
}
async function fixture(
  t,
  {
    value = { country: { iso_code: 'JP' }, city: { names: { en: 'Tokyo' } } },
    recordSize = 24,
    ipVersion = 4,
    data,
    large = false,
  } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), 'submeld-mmdb-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'city.mmdb');
  const prefix = Buffer.concat([tree(recordSize, 17, 1), Buffer.alloc(16), data ?? encode(value)]);
  const meta = Buffer.concat([
    Buffer.from('abcdef4d61784d696e642e636f6d', 'hex'),
    encode({
      binary_format_major_version: 2,
      binary_format_minor_version: 0,
      node_count: 1,
      record_size: recordSize,
      ip_version: ipVersion,
      database_type: 'Fixture-City',
      languages: ['en'],
      description: { en: 'Fictional database' },
      build_epoch: 1,
    }),
  ]);
  const fd = await open(file, 'w');
  await fd.write(prefix);
  await fd.write(meta, 0, meta.length, large ? 64 * 1024 * 1024 : prefix.length);
  await fd.close();
  return file;
}

test('paged MMDB agrees with the independent reader for every tree size and both IP families', async (t) => {
  const double = Buffer.alloc(8);
  double.writeDoubleBE(35.625);
  const float = Buffer.alloc(4);
  float.writeFloatBE(1.25);
  const signed = Buffer.alloc(4);
  signed.writeInt32BE(-12);
  const bigint = Buffer.alloc(8);
  bigint.writeBigUInt64BE(2n ** 60n);
  const value = {
    country: { iso_code: 'JP' },
    city: { names: { en: 'Tokyo', 'zh-CN': '东京' } },
    location: { latitude: typed(3, double), longitude: typed(15, float) },
    flags: [true, false],
    bytes: Buffer.from([1, 2, 3]),
    signed: typed(8, signed),
    big: typed(9, bigint),
    long: 'x'.repeat(300),
  };
  for (const recordSize of [24, 28, 32])
    for (const ipVersion of [4, 6]) {
      const file = await fixture(t, { value, recordSize, ipVersion });
      const reference = new Reader(await readFile(file));
      const reader = await openFileDatabase(file);
      try {
        for (const ip of ipVersion === 4
          ? ['1.2.3.4', '192.0.2.1']
          : ['1.2.3.4', '2001:db8::1', 'fe80::1'])
          assert.deepEqual(await reader.get(ip), reference.get(ip));
      } finally {
        await reader.close();
      }
    }
});

test('all pointer encodings resolve within their data section and malformed references are bounded', async (t) => {
  for (const [control, width, target] of [
    [0x20, 1, 4],
    [0x28, 2, 2048],
    [0x30, 3, 526336],
    [0x38, 4, 8],
  ]) {
    const pointer = Buffer.alloc(width + 1);
    pointer[0] = control;
    pointer.writeUIntBE(width === 4 ? target : target - [0, 0, 2048, 526336][width], 1, width);
    const data = Buffer.concat([
      pointer,
      Buffer.alloc(target - pointer.length),
      encode('Fictional location'),
    ]);
    const file = await fixture(t, { data });
    const reader = await openFileDatabase(file);
    try {
      assert.equal(await reader.get('1.1.1.1'), 'Fictional location');
      assert.equal(await reader.get('1.1.1.1'), new Reader(await readFile(file)).get('1.1.1.1'));
    } finally {
      await reader.close();
    }
  }
  for (const data of [
    Buffer.from([0x20, 0]),
    Buffer.concat([Buffer.from([0xe1]), encode('recursive'), Buffer.from([0x20, 0])]),
  ]) {
    const file = await fixture(t, { data });
    const reader = await openFileDatabase(file);
    try {
      await assert.rejects(reader.get('1.1.1.1'), /Invalid/);
    } finally {
      await reader.close();
    }
  }
});

test('a 64 MiB sparse database is read on demand with a bounded page cache', async (t) => {
  const file = await fixture(t, { large: true });
  const reader = await openFileDatabase(file, { cacheBytes: 32 * 1024 });
  try {
    for (let i = 0; i < 20; i++)
      assert.equal((await reader.get('1.1.1.' + i)).country.iso_code, 'JP');
    const stats = reader.stats();
    assert.ok(stats.bytesRead < 512 * 1024);
    assert.ok(stats.cachedBytes <= 32 * 1024);
    assert.equal(stats.cacheLimit, 32 * 1024);
  } finally {
    await reader.close();
  }
  await assert.rejects(reader.get('1.1.1.1'), /closed/);
});

test('large values cross pages without retaining the whole file, and replacement releases the old handle', async (t) => {
  const file = await fixture(t, { value: { city: 'x'.repeat(80000) } });
  const reader = await openFileDatabase(file, { cacheBytes: 16 * 1024 });
  assert.equal((await reader.get('1.1.1.1')).city.length, 80000);
  assert.ok(reader.stats().cachedBytes <= 16 * 1024);
  await reader.close();
  const current = await fixture(t);
  const replacement = await fixture(t, { value: { country: { iso_code: 'US' } } });
  const load = fileDatabase(current, 'City');
  const old = await load();
  const pending = old.get('1.1.1.1');
  await rename(replacement, current);
  const latest = await load();
  assert.equal((await pending).country.iso_code, 'JP');
  assert.equal((await latest.get('1.1.1.1')).country.iso_code, 'US');
  await load.close();
  assert.equal(await load(), null);
  await assert.rejects(old.get('1.1.1.1'), /closed/);
});

test('missing metadata, oversized files and prototype-shaped keys fail safely or stay plain data', async (t) => {
  const file = await fixture(t);
  const fd = await open(file, 'w');
  await fd.write(Buffer.alloc(100));
  await fd.close();
  await assert.rejects(openFileDatabase(file), /Invalid/);
  const large = await fixture(t);
  await assert.rejects(openFileDatabase(large, { maxSize: 10 }), /Invalid/);
  const evil = await fixture(t, {
    value: Object.fromEntries([
      ['__proto__', { polluted: true }],
      ['constructor', 'fixture'],
    ]),
  });
  const reader = await openFileDatabase(evil);
  try {
    const result = await reader.get('1.1.1.1');
    assert.equal(Object.getPrototypeOf(result), Object.prototype);
    assert.equal(Object.hasOwn(result, '__proto__'), true);
    assert.equal({}.polluted, undefined);
  } finally {
    await reader.close();
  }
});
