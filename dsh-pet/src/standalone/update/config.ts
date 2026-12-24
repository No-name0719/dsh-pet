/**
 * 「更新版本」的文件读取：用户数据里的已安装标签，以及打包注入的构建标签。
 *
 * 用户记录与看屏幕配置同目录（`<DSH_HOME>/dsh-pet/`），文件坏了回落到空记录；
 * 构建标签来自包根的 `build-release.json`，缺文件或形状不对时为空串。
 * 必须始终成立：用户记录只写这一个字段，读出来必须是合法字符串。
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

/** 打包脚本写进包根的构建元数据文件；与 scripts/dist.mjs 的生成名一致。 */
const BUILD_RELEASE_FILE = 'build-release.json';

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
 * 读打包时注入的 Release 标签。
 *
 * @param root - 包根目录（打包后为 app.asar 根）。
 * @returns 形如 `v0.4.14-2026-12-15` 的标签；开发构建或读不到时为空串。
 */
export function readBuildReleaseTag(root: string): string {
  try {
    const parsed = JSON.parse(readFileSync(join(root, BUILD_RELEASE_FILE), 'utf8')) as { releaseTag?: unknown };
    return typeof parsed.releaseTag === 'string' ? parsed.releaseTag.trim() : '';
  } catch {
    return '';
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
