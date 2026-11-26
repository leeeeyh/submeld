import { open, stat } from 'node:fs/promises';
import ipaddr from 'ipaddr.js';
import { AppError } from '../domain/errors.mjs';

const PAGE_SIZE = 16 * 1024;
const CACHE_BYTES = 4 * 1024 * 1024;
const METADATA_MARKER = Buffer.from('abcdef4d61784d696e642e636f6d', 'hex');
const MAX_VALUES = 65_536;
const MAX_PAYLOAD = 2 * 1024 * 1024;

function invalid() {
  return new Error('Invalid or unsupported MaxMind database');
}

// Read bounded pages rather than retaining the complete MMDB in a Buffer.
class FilePages {
  constructor(handle, size, cacheBytes) {
    this.handle = handle;
    this.size = size;
    this.limit = Math.max(1, Math.floor(cacheBytes / PAGE_SIZE));
    this.pages = new Map();
    this.pending = new Map();
    this.bytesRead = 0;
  }

  async page(index) {
    if (this.pages.has(index)) {
      const page = this.pages.get(index);
      this.pages.delete(index);
      this.pages.set(index, page);
      return page;
    }
    if (this.pending.has(index)) return this.pending.get(index);
    const reading = (async () => {
      const start = index * PAGE_SIZE;
      const data = Buffer.allocUnsafe(Math.min(PAGE_SIZE, this.size - start));
      let filled = 0;
      while (filled < data.length) {
        const { bytesRead } = await this.handle.read(
          data,
          filled,
          data.length - filled,
          start + filled,
        );
        if (!bytesRead) throw invalid();
        filled += bytesRead;
        this.bytesRead += bytesRead;
      }
      this.pages.set(index, data);
      while (this.pages.size > this.limit) this.pages.delete(this.pages.keys().next().value);
      return data;
    })();
    this.pending.set(index, reading);
    try {
      return await reading;
    } finally {
      this.pending.delete(index);
    }
  }

  async read(offset, length) {
    if (
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(length) ||
      offset < 0 ||
      length < 0 ||
      offset + length > this.size ||
      length > MAX_PAYLOAD
    )
      throw invalid();
    if (!length) return Buffer.alloc(0);
    const first = Math.floor(offset / PAGE_SIZE);
    const begin = offset % PAGE_SIZE;
    const page = await this.page(first);
    if (begin + length <= page.length) return page.subarray(begin, begin + length);
    const result = Buffer.allocUnsafe(length);
    for (let copied = 0; copied < length;) {
      const position = offset + copied;
      const current = await this.page(Math.floor(position / PAGE_SIZE));
      const from = position % PAGE_SIZE;
      const count = Math.min(length - copied, current.length - from);
      current.copy(result, copied, from, from + count);
      copied += count;
    }
    return result;
  }
}

// Format: https://maxmind.github.io/MaxMind-DB/
// Decode the documented wire format with budgets for corrupt files.
function decoder(pages, base, end) {
  return async function decode(start) {
    const budget = { values: 0, payload: 0, pages: new Set() };
    async function bytes(offset, size) {
      if (offset < base || offset + size > end) throw invalid();
      for (
        let page = Math.floor(offset / PAGE_SIZE);
        page <= Math.floor((offset + size - 1) / PAGE_SIZE);
        page++
      ) {
        budget.pages.add(page);
        if (budget.pages.size > 256) throw invalid();
      }
      return pages.read(offset, size);
    }
    async function value(offset, depth = 0) {
      if (depth > 64 || ++budget.values > MAX_VALUES) throw invalid();
      const control = (await bytes(offset++, 1))[0];
      let type = control >>> 5;
      if (type === 1) {
        const width = ((control >>> 3) & 3) + 1;
        const packed = (await bytes(offset, width)).readUIntBE(0, width);
        const relative =
          width === 4
            ? packed
            : (control & 7) * 2 ** (width * 8) + packed + [0, 0, 2048, 526336][width];
        const target = base + relative;
        if ((await bytes(target, 1))[0] >>> 5 === 1) throw invalid();
        const result = await value(target, depth + 1);
        return { value: result.value, next: offset + width };
      }
      if (!type) type = (await bytes(offset++, 1))[0] + 7;
      let size = control & 31;
      if (size >= 29) {
        const width = size - 28;
        size = [29, 285, 65821][width - 1] + (await bytes(offset, width)).readUIntBE(0, width);
        offset += width;
      }
      if (type === 7 || type === 11) {
        const children = size * (type === 7 ? 2 : 1);
        if (children > MAX_VALUES - budget.values) throw invalid();
        const result = type === 7 ? {} : [];
        for (let i = 0; i < size; i++) {
          let key;
          if (type === 7) {
            const entry = await value(offset, depth + 1);
            if (typeof entry.value !== 'string') throw invalid();
            key = entry.value;
            offset = entry.next;
          }
          const entry = await value(offset, depth + 1);
          offset = entry.next;
          if (type === 7)
            Object.defineProperty(result, key, {
              value: entry.value,
              enumerable: true,
              configurable: true,
              writable: true,
            });
          else result.push(entry.value);
        }
        return { value: result, next: offset };
      }
      if (type === 14) {
        if (size > 1) throw invalid();
        return { value: Boolean(size), next: offset };
      }
      const data = await bytes(offset, size);
      let result;
      if (type === 2 || type === 4) {
        budget.payload += size;
        if (budget.payload > MAX_PAYLOAD) throw invalid();
        result = type === 2 ? data.toString('utf8') : Buffer.from(data);
      } else if (type === 3 && size === 8) result = data.readDoubleBE();
      else if (type === 15 && size === 4) result = data.readFloatBE();
      else if (
        (type === 5 && size <= 2) ||
        (type === 6 && size <= 4) ||
        (type === 8 && size <= 4)
      ) {
        result = !size
          ? 0
          : type === 8 && size === 4
            ? data.readInt32BE()
            : data.readUIntBE(0, size);
      } else if ((type === 9 && size <= 8) || (type === 10 && size <= 16)) {
        result = 0n;
        for (const byte of data) result = result * 256n + BigInt(byte);
      } else throw invalid();
      return { value: result, next: offset + size };
    }
    return (await value(start)).value;
  };
}

export async function openFileDatabase(
  file,
  { maxSize = 256 * 1024 * 1024, cacheBytes = CACHE_BYTES } = {},
) {
  if (!Number.isSafeInteger(cacheBytes) || cacheBytes < PAGE_SIZE || cacheBytes > 64 * 1024 * 1024)
    throw new Error('MMDB cache must be between 16 KiB and 64 MiB');
  const handle = await open(file, 'r');
  let closing = false;
  let active = 0;
  let closePromise;
  let finishClose;
  let failClose;
  const closeHandle = async () => {
    try {
      await handle.close();
      pages.pages.clear();
      finishClose?.();
    } catch (error) {
      failClose?.(error);
    }
  };
  let pages;
  try {
    const { size } = await handle.stat();
    if (!size || size > maxSize) throw invalid();
    pages = new FilePages(handle, size, cacheBytes);
    const tailStart = Math.max(0, size - 128 * 1024);
    const tail = await pages.read(tailStart, size - tailStart);
    const marker = tail.lastIndexOf(METADATA_MARKER);
    if (marker < 0) throw invalid();
    const metadataStart = tailStart + marker + METADATA_MARKER.length;
    const raw = await decoder(pages, metadataStart, size)(metadataStart);
    if (
      ![24, 28, 32].includes(raw.record_size) ||
      ![4, 6].includes(raw.ip_version) ||
      raw.binary_format_major_version !== 2 ||
      !Number.isSafeInteger(raw.node_count) ||
      raw.node_count < 0
    )
      throw invalid();
    const nodeBytes = raw.record_size / 4;
    const treeSize = raw.node_count * nodeBytes;
    const dataStart = treeSize + 16;
    const dataEnd = tailStart + marker;
    if (dataStart > dataEnd) throw invalid();
    const metadata = {
      ipVersion: raw.ip_version,
      databaseType: raw.database_type,
      recordSize: raw.record_size,
      nodeCount: raw.node_count,
    };
    async function branch(node, right) {
      if (node >= raw.node_count) return node;
      const data = await pages.read(node * nodeBytes, nodeBytes);
      if (raw.record_size === 28)
        return right
          ? (data[3] & 15) * 2 ** 24 + data.readUIntBE(4, 3)
          : (data[3] >>> 4) * 2 ** 24 + data.readUIntBE(0, 3);
      const width = raw.record_size / 8;
      return data.readUIntBE(right ? width : 0, width);
    }
    let ipv4Start = 0;
    if (raw.ip_version === 6)
      for (let i = 0; i < 96 && ipv4Start < raw.node_count; i++)
        ipv4Start = await branch(ipv4Start, false);
    const readRecord = decoder(pages, dataStart, dataEnd);
    return {
      metadata,
      async get(ip) {
        if (closing) throw new Error('MMDB reader is closed');
        active++;
        try {
          const address = ipaddr.parse(ip);
          if (raw.ip_version === 4 && address.kind() === 'ipv6') return null;
          const bytes = address.toByteArray();
          let pointer = bytes.length === 4 ? ipv4Start : 0;
          for (let bit = 0; bit < bytes.length * 8 && pointer < raw.node_count; bit++)
            pointer = await branch(pointer, Boolean(bytes[bit >>> 3] & (128 >>> (bit & 7))));
          if (pointer === raw.node_count || pointer < raw.node_count) return null;
          const offset = pointer - raw.node_count + treeSize;
          if (offset < dataStart) throw invalid();
          return await readRecord(offset);
        } finally {
          active--;
          if (closing && !active) await closeHandle();
        }
      },
      stats: () => ({
        bytesRead: pages.bytesRead,
        cachedBytes: [...pages.pages.values()].reduce((sum, page) => sum + page.length, 0),
        cacheLimit: pages.limit * PAGE_SIZE,
      }),
      close() {
        if (!closing) {
          closing = true;
          closePromise = new Promise((resolve, reject) => {
            finishClose = resolve;
            failClose = reject;
          });
          if (!active) void closeHandle();
        }
        return closePromise;
      },
    };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export function fileDatabase(file, label, maxSize = 128 * 1024 * 1024) {
  let cache;
  let stopped = false;
  async function load() {
    if (!file || stopped) return null;
    try {
      const { size, mtimeMs, ino } = await stat(file);
      const key = `${size}/${mtimeMs}/${ino}`;
      if (cache?.key !== key) {
        const old = cache;
        const entry = { key, reader: openFileDatabase(file, { maxSize }) };
        cache = entry;
        void old?.reader.then((reader) => reader.close()).catch(() => {});
        void entry.reader.catch(() => {
          if (cache === entry) cache = undefined;
        });
      }
      return await cache.reader;
    } catch {
      throw new AppError(`无法读取 ${label} MMDB 数据库`, 503);
    }
  }
  load.close = async () => {
    stopped = true;
    await cache?.reader.then((reader) => reader.close()).catch(() => {});
    cache = undefined;
  };
  return load;
}
