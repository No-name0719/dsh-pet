/**
 * 看屏幕的配置与落盘：开关、间隔区间、目标宠物、附加指令与截图长边。
 *
 * 校验、默认值与读写都在这里；不负责调度与生成（见 ./service、./look）。
 * 必须始终成立：只认已知字段，读写都落在 dsh-pet 目录下的单个私有文件里，
 * 文件坏了回落到出厂默认值，不让应用因此起不来。
 * @module dsh-pet/src/standalone/watch/config
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { writePrivateJson } from '../ai-storage.ts';

/** 看屏幕的成品配置。 */
export interface ScreenWatchConfig {
  /** 是否启用周期观看；关掉时一个请求都不发。 */
  readonly enable: boolean;
  /** 间隔区间下限（秒）。 */
  readonly intervalMinSec: number;
  /** 间隔区间上限（秒）；永远不小于下限。 */
  readonly intervalMaxSec: number;
  /** 说给哪只宠物；空串 = 第一只出现在桌面的宠物。 */
  readonly petId: string;
  /** 附加指令（拼在内置指令之后）；空串 = 只用内置。 */
  readonly prompt: string;
  /** 截图长边（像素）：越小越省流量，也越看不清细节。 */
  readonly maxSide: number;
}

/** 间隔下限（秒）：再短就是连续烧额度，页面与服务端都拦。 */
export const MIN_INTERVAL_SEC = 60;

/** 间隔上限（秒）：一天。 */
export const MAX_INTERVAL_SEC = 86_400;

/** 截图长边的下限与上限（像素）。 */
export const MIN_SIDE_PX = 320;
export const MAX_SIDE_PX = 2560;

/** 出厂默认：关着、每 2–5 分钟一拍、长边 1280。 */
export const DEFAULT_WATCH_CONFIG: Readonly<ScreenWatchConfig> = Object.freeze({
  enable: false,
  intervalMinSec: 120,
  intervalMaxSec: 300,
  petId: '',
  prompt: '',
  maxSide: 1280,
});

/** 运行期数据目录里的配置文件名。 */
const WATCH_FILE = 'screen-watch.json';

/** 设置补丁的契约：全部字段可选，未知字段一律拒绝。 */
const patchSchema = z
  .object({
    enable: z.boolean().optional(),
    intervalMinSec: z.number().int().min(MIN_INTERVAL_SEC).max(MAX_INTERVAL_SEC).optional(),
    intervalMaxSec: z.number().int().min(MIN_INTERVAL_SEC).max(MAX_INTERVAL_SEC).optional(),
    petId: z.string().max(120).optional(),
    prompt: z.string().max(1000).optional(),
    maxSide: z.number().int().min(MIN_SIDE_PX).max(MAX_SIDE_PX).optional(),
  })
  .strict();

/** 落盘形态：每个字段都要在，缺一个都算坏文件。 */
const storedSchema = z
  .object({
    enable: z.boolean(),
    intervalMinSec: z.number().int().min(MIN_INTERVAL_SEC).max(MAX_INTERVAL_SEC),
    intervalMaxSec: z.number().int().min(MIN_INTERVAL_SEC).max(MAX_INTERVAL_SEC),
    petId: z.string().max(120),
    prompt: z.string().max(1000),
    maxSide: z.number().int().min(MIN_SIDE_PX).max(MAX_SIDE_PX),
  })
  .strict();

/** 配置文件的绝对路径；目录不存在时按需创建（私有权限）。 */
function configFile(home: string): string {
  const directory = join(home, 'dsh-pet');
  if (!existsSync(directory)) mkdirSync(directory, { recursive: true, mode: 0o700 });
  return join(directory, WATCH_FILE);
}

/**
 * 校验一个补丁并合并到上一份配置。
 *
 * 区间填反（上限小于下限）时把上限抬到下限，而不是拒绝这次保存：
 * 页面两个框是分开填的，中途状态不该让整次保存失败。
 *
 * @param input - 调用方给的补丁，可能只含部分字段。
 * @param previous - 上一份成品配置，作为未提供字段的基线。
 * @returns 新的成品配置。
 * @throws 字段类型或取值越界（间隔 60 秒–1 天、长边 320–2560）时抛出。
 */
export function validateWatchConfig(input: unknown, previous: Readonly<ScreenWatchConfig>): ScreenWatchConfig {
  let patch: z.infer<typeof patchSchema>;
  try {
    patch = patchSchema.parse(input);
  } catch {
    throw new Error('Invalid screen watch settings.');
  }
  const intervalMinSec = patch.intervalMinSec ?? previous.intervalMinSec;
  return {
    enable: patch.enable ?? previous.enable,
    intervalMinSec,
    intervalMaxSec: Math.max(intervalMinSec, patch.intervalMaxSec ?? previous.intervalMaxSec),
    petId: (patch.petId ?? previous.petId).trim(),
    prompt: patch.prompt ?? previous.prompt,
    maxSide: patch.maxSide ?? previous.maxSide,
  };
}

/**
 * 读配置文件。
 * @param home - DSH_HOME。
 * @returns 校验后的配置；文件不存在、读不动或字段不合约时返回出厂默认值。
 */
export function readWatchConfig(home: string): ScreenWatchConfig {
  const file = join(home, 'dsh-pet', WATCH_FILE);
  if (!existsSync(file)) return DEFAULT_WATCH_CONFIG;
  try {
    const parsed = storedSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
    return { ...parsed, intervalMaxSec: Math.max(parsed.intervalMinSec, parsed.intervalMaxSec) };
  } catch {
    return DEFAULT_WATCH_CONFIG;
  }
}

/**
 * 原子写入配置。
 * @param home - DSH_HOME。
 * @param config - 已校验的成品配置。
 * @throws 目录不安全或写入失败时抛出。
 */
export function writeWatchConfig(home: string, config: Readonly<ScreenWatchConfig>): void {
  writePrivateJson(configFile(home), config);
}
