import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { AppError } from '../domain/errors.mjs';

const execute = promisify(execFile);
const BUILT_INS = ['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE', 'DNS'];

function assertReferences(config) {
  const names = new Set(BUILT_INS);
  for (const entry of [...config.proxies, ...config['proxy-groups']]) {
    if (!entry.name || !entry.type || names.has(entry.name))
      throw new AppError('配置中有无效或重名的节点或组', 422);
    names.add(entry.name);
  }
  for (const group of config['proxy-groups']) {
    if (
      !group.proxies.length ||
      group.proxies.some((name) => name === group.name || !names.has(name))
    ) {
      throw new AppError('有策略组没有节点或引用了不存在的组', 422);
    }
  }
  for (const row of config.rules) {
    const [type, value, target] = row.split(',');
    if (!names.has(type === 'MATCH' ? value : target))
      throw new AppError('有分流规则引用了不存在的策略组', 422);
  }
}

export function createProfileValidator({ binary, dataDirectory } = {}) {
  return async function validate(config, text) {
    assertReferences(config);
    if (!binary) return 'structure';
    const directory = await mkdtemp(join(tmpdir(), 'submeld-check-'));
    try {
      const cache = dataDirectory || directory;
      await mkdir(cache, { recursive: true, mode: 0o700 });
      const file = join(directory, 'candidate.yaml');
      await writeFile(file, text, { flag: 'wx', mode: 0o600 });
      await execute(binary, ['-t', '-d', cache, '-f', file], {
        timeout: 45_000,
        maxBuffer: 512_000,
      });
      return 'mihomo';
    } catch (error) {
      if (error.code === 'ENOENT') throw new AppError('找不到 Mihomo 校验程序', 503);
      throw new AppError('Mihomo 未通过校验，检查节点参数或 GeoIP / GeoSite 数据', 422);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };
}
