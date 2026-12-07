/**
 * 「更新版本」的落盘：只记一个「已安装的标签」，用来判断远端有没有更新的构建。
 *
 * 与看屏幕配置同目录（`<DSH_HOME>/dsh-pet/`），文件坏了回落到空记录，不让更新检查因此失败。
 * 必须始终成立：只写这一个字段，读出来必须是合法字符串。
 * @module dsh-pet/src/standalone/update/config
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { writePrivateJson } from '../ai-storage.ts';

/** 更新记录。 */
export interface UpdateConfig {
  /** 上次成功安装的 Release 标签；空串表示还没有记录（或从未更新过）。 */
  readonly installedTag: string;
}

/** 出厂状态：没有记录。 */
export const DEFAULT_UPDATE_CONFIG: Readonly<UpdateConfig> = Object.freeze({ installedTag: '' });

/** 运行期数据目录里的文件名。 */
const UPDATE_FILE = 'update.json';

/** 落盘形态：允许缺字段，但不认识的多余字段一律当坏文件。 */
const storedSchema = z.object({ installedTag: z.string().max(120).default('') }).strict();

/** 配置文件的绝对路径；目录不存在时按需创建（私有权限）。 */
export function updateConfigFile(home: string): string {
  const directory = join(home, 'dsh-pet');
  if (!existsSync(directory)) mkdirSync(directory, { recursive: true, mode: 0o700 });
  return join(directory, UPDATE_FILE);
}

/**
 * 读更新记录。
 *
 * @param home - DSH_HOME。
 * @returns 记录；文件不存在、读不动或字段不合约时返回空记录。
 */
export function readUpdateConfig(home: string): UpdateConfig {
  const file = join(home, 'dsh-pet', UPDATE_FILE);
  if (!existsSync(file)) return DEFAULT_UPDATE_CONFIG;
  try {
    return storedSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return DEFAULT_UPDATE_CONFIG;
  }
}

/**
 * 原子写入更新记录。
 *
 * @param home - DSH_HOME。
 * @param config - 已校验的记录。
 * @throws 目录不安全或写入失败时抛出。
 */
export function writeUpdateConfig(home: string, config: Readonly<UpdateConfig>): void {
  writePrivateJson(updateConfigFile(home), config);
}
