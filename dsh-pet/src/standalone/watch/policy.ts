/**
 * 看屏幕的调度与目标选择：下一拍等多久、说给哪只宠物、交给模型什么指令。
 *
 * 纯函数，不读盘也不建定时器（节奏由 ./service 执行）。
 * 必须始终成立：等待时长永远落在配置区间内；随机源由调用方注入，测试不依赖真随机。
 * @module dsh-pet/src/standalone/watch/policy
 */
import { type ScreenWatchConfig } from './config.ts';

/**
 * 下一拍的等待毫秒数：在 [下限, 上限] 之间均匀随机。
 *
 * 随机而不是固定，是为了别让「整点必说话」成为可被外部观察的规律；
 * 上限已被配置层保证不小于下限，所以分母不会出现负数。
 *
 * @param config - 成品配置。
 * @param random - [0, 1) 的随机数；调用方注入，测试可给固定值。
 * @returns 等待毫秒数（至少 1 秒）。
 */
export function nextDelayMs(config: Readonly<ScreenWatchConfig>, random: number): number {
  const min = Math.max(1, config.intervalMinSec) * 1000;
  const max = Math.max(config.intervalMinSec, config.intervalMaxSec) * 1000;
  // 夹住随机数：1 会让结果恰好等于上限，属于区间外的边界值
  const jitter = Math.min(0.999999, Math.max(0, random));
  return Math.round(min + jitter * (max - min));
}

/** 会出现在桌面小窗里的显示档（与宿主侧 isDesktopVisible 同一口径）。 */
function desktopVisible(pet: Record<string, unknown>): boolean {
  const display = String(pet.display ?? '');
  return display === 'desktop' || display === 'both';
}

/**
 * 这一拍说给哪只宠物。
 *
 * @param pets - 拍平后的宠物清单。
 * @param petId - 配置里的目标 id；空串 = 第一只出现在桌面的宠物。
 * @returns 命中的宠物；配置指定了却没有那只、或一只桌面宠物都没有时 undefined。
 */
export function resolveTargetPet(
  pets: readonly Record<string, unknown>[],
  petId: string,
): Record<string, unknown> | undefined {
  const wanted = petId.trim();
  if (wanted !== '') return pets.find((pet) => String(pet.id ?? '') === wanted);
  return pets.find(desktopVisible);
}

/** 内置指令：一句陪伴式旁白，不复述界面文字、也不描述截图本身。 */
const LOOK_INSTRUCTION =
  '这是主人此刻的屏幕。用一句话（20 字以内）说句陪伴式的旁白或吐槽，' +
  '像趴在桌角一起看屏幕的样子；不要罗列界面上的文字，也不要描述这张截图本身。';

/**
 * 这一拍交给模型的正文指令：内置指令 + 主人的附加要求。
 * @param prompt - 配置里的附加指令；空串表示只用内置。
 * @returns 拼好的指令。
 */
export function lookInstruction(prompt: string): string {
  const extra = prompt.trim();
  return extra === '' ? LOOK_INSTRUCTION : LOOK_INSTRUCTION + '\n主人还要求：' + extra;
}
