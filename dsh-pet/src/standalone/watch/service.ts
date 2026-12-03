/**
 * 看屏幕服务：按随机间隔抓一屏、让模型说一句话、写进宠物气泡，并把状态交给设置页。
 *
 * 只负责节奏与生命周期；抓屏、读条件、生成与投喂都由注入的实现完成（见 ./types、./plan、./look、./say）。
 * 必须始终成立：同一时刻只跑一次观看；开关关掉或没有抓屏能力时不排拍；
 * 任何异常都收成状态里的 lastError，绝不让定时器抛崩进程。
 * @module dsh-pet/src/standalone/watch/service
 */
import { type StandaloneLogger } from '../context.ts';
import { readWatchConfig, validateWatchConfig, writeWatchConfig, type ScreenWatchConfig } from './config.ts';
import { generateLook } from './look.ts';
import { lookInstruction, nextDelayMs, resolveTargetPet } from './policy.ts';
import {
  type CapturedFrame,
  type CaptureScreen,
  type LookResult,
  type ScreenWatchStatus,
  type WatchPlan,
} from './types.ts';

/** 开关刚打开时的第一拍延迟（ms）：让用户立刻看到效果，而不是等满一个周期。 */
const FIRST_LOOK_MS = 1500;

/** 服务依赖。 */
export interface ScreenWatchDeps {
  /** DSH_HOME：配置文件落在 `<home>/dsh-pet/screen-watch.json`。 */
  readonly home: string;
  /** 日志出口。 */
  readonly logger: StandaloneLogger;
  /** 抓屏能力；缺省 = 当前模式不支持（独立模式 CLI）。 */
  readonly capture?: CaptureScreen;
  /** 读一次生成条件；读不到返回 undefined。 */
  readonly plan: () => Promise<WatchPlan | undefined>;
  /** 让宠物说一句话。 */
  readonly say: (petId: string, text: string) => Promise<void>;
  /** 随机源，测试注入固定值。 */
  readonly random?: () => number;
  /** 时钟，测试注入。 */
  readonly now?: () => number;
}

/** 看屏幕服务：设置页、定时器与手动触发共用的一面。 */
export interface ScreenWatchService {
  /** 当前配置（不含任何秘密）。 */
  getConfig(): ScreenWatchConfig;
  /** 校验并保存配置；保存成功后按新开关重排定时器。 */
  saveConfig(input: unknown): ScreenWatchConfig;
  /** 运行状态。 */
  status(): ScreenWatchStatus;
  /** 立刻看一次：不受开关门控（手动意图优先），但同一时刻只跑一次。 */
  lookNow(): Promise<LookResult>;
  /** 启动：按已存的配置排第一拍。 */
  start(): void;
  /** 停止：清掉定时器，不再排拍。 */
  stop(): void;
}

/**
 * 创建看屏幕服务。
 * @param deps - 数据目录、日志、抓屏、生成条件与投喂实现。
 * @returns 服务。
 */
export function createScreenWatch(deps: ScreenWatchDeps): ScreenWatchService {
  const { logger, capture, plan, say } = deps;
  const now = deps.now ?? ((): number => Date.now());
  const random = deps.random ?? Math.random;
  let config: ScreenWatchConfig = readWatchConfig(deps.home);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let busy = false;
  let nextAt: number | null = null;
  let lastAt = 0;
  let lastPetId = '';
  let lastText: string | null = null;
  let lastError: string | null = null;

  /** 清掉待发的定时器（停服务与重排共用）。 */
  function clearTimer(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    nextAt = null;
  }

  /** 排一拍在 delay 毫秒后；到点先清句柄再执行。 */
  function arm(delay: number): void {
    if (stopped) return;
    clearTimer();
    nextAt = now() + delay;
    timer = setTimeout(() => {
      timer = null;
      nextAt = null;
      void tick();
    }, delay);
  }

  /** 按当前配置重排：关着或没有抓屏能力时什么都不排。 */
  function schedule(): void {
    if (stopped) return;
    clearTimer();
    if (!config.enable || capture === undefined) return;
    arm(nextDelayMs(config, random()));
  }

  /** 一拍：执行一次观看，失败只留痕，然后排下一拍。 */
  async function tick(): Promise<void> {
    if (stopped) return;
    if (!config.enable || capture === undefined) {
      schedule();
      return;
    }
    if (busy) {
      // 上一拍还没跑完（模型慢）：这一拍直接跳过，不叠加请求
      schedule();
      return;
    }
    busy = true;
    try {
      await run();
    } finally {
      busy = false;
    }
    schedule();
  }

  /**
   * 执行一次观看并把结论写进状态。
   *
   * 抓屏、读条件、生成与投喂都可能抛：这里统一收成失败结论，
   * 定时器那条路径才不会被一个未处理的拒绝带崩。
   *
   * @returns 观看结论；失败时也已把原因记进 lastError。
   */
  async function run(): Promise<LookResult> {
    let result: LookResult;
    try {
      result = await look();
    } catch (error) {
      result = {
        ok: false,
        reason: 'generate-error',
        message: error instanceof Error ? error.message : String(error),
      };
    }
    if (result.ok) {
      lastAt = result.at;
      lastPetId = result.petId;
      lastText = result.text;
      lastError = null;
    } else {
      lastError = result.message;
      logger.warn('看屏幕未完成（' + result.reason + '）：' + result.message);
    }
    return result;
  }

  /** 一次观看的全部步骤：读条件 → 选宠物 → 抓屏 → 生成 → 投喂。 */
  async function look(): Promise<LookResult> {
    if (capture === undefined)
      return { ok: false, reason: 'unsupported', message: '当前模式没有屏幕可看（只有桌面应用支持）。' };
    const context = await plan();
    if (context === undefined) return { ok: false, reason: 'not-ready', message: '读不到桌宠配置或模型通道。' };
    if (context.selection.model === '')
      return { ok: false, reason: 'not-ready', message: '独立模式还没配置模型，先在「模型连接」里填好。' };
    const pet = resolveTargetPet(context.pets, config.petId);
    if (pet === undefined)
      return {
        ok: false,
        reason: 'no-pet',
        message:
          config.petId.trim() === ''
            ? '没有出现在桌面的宠物：检查配置里的显示档。'
            : '配置里的宠物不存在：' + config.petId,
      };
    const petId = String(pet.id ?? '');
    let frame: CapturedFrame | undefined;
    try {
      frame = await capture(config.maxSide);
    } catch (error) {
      // 抓屏失败（没有可采集的屏幕、权限被拒）与「没抓到」同一条出口
      return { ok: false, reason: 'capture-failed', message: error instanceof Error ? error.message : String(error) };
    }
    if (frame === undefined) return { ok: false, reason: 'capture-failed', message: '抓屏没有返回画面。' };
    const generated = await generateLook({
      llm: context.llm,
      selection: context.selection,
      system: context.systemOf(pet),
      instruction: lookInstruction(config.prompt),
      frame,
    });
    if (!generated.ok) return { ok: false, reason: 'generate-error', message: generated.message };
    try {
      await say(petId, generated.text);
    } catch (error) {
      return { ok: false, reason: 'generate-error', message: error instanceof Error ? error.message : String(error) };
    }
    const at = now();
    logger.info(
      '看屏幕成功 pet=' +
        petId +
        ' 截图 ' +
        frame.width +
        'x' +
        frame.height +
        '，说了 ' +
        generated.text.length +
        ' 字',
    );
    return { ok: true, petId, text: generated.text, at };
  }

  return {
    getConfig: () => config,
    saveConfig(input) {
      const next = validateWatchConfig(input, config);
      // 先落盘再换内存：写失败时内存里还是旧配置，页面与调度不会各说一套
      writeWatchConfig(deps.home, next);
      const turningOn = next.enable && !config.enable;
      config = next;
      logger.info(
        '看屏幕配置已保存：' + (next.enable ? `每 ${next.intervalMinSec}–${next.intervalMaxSec} 秒一拍` : '已关闭'),
      );
      // 刚打开就先看一眼：否则要等满一个周期，用户会以为没生效
      if (turningOn) arm(FIRST_LOOK_MS);
      else schedule();
      return config;
    },
    status: () => ({
      supported: capture !== undefined,
      enabled: config.enable,
      scheduled: timer !== null,
      nextAt,
      lastAt,
      lastPetId,
      lastText,
      lastError,
    }),
    async lookNow() {
      if (capture === undefined) {
        const result: LookResult = {
          ok: false,
          reason: 'unsupported',
          message: '当前模式没有屏幕可看（只有桌面应用支持）。',
        };
        lastError = result.message;
        return result;
      }
      if (busy) return { ok: false, reason: 'busy', message: '上一次观看还没结束，稍等一下。' };
      busy = true;
      try {
        return await run();
      } finally {
        busy = false;
      }
    },
    start() {
      stopped = false;
      schedule();
    },
    stop() {
      stopped = true;
      clearTimer();
    },
  };
}
