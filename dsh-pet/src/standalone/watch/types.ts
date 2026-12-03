/**
 * 看屏幕的对外形状：抓到的画面、生成条件、一次观看的结论与运行状态。
 *
 * 纯类型，不含实现与 IO。
 * 必须始终成立：抓屏能力是可选注入项（独立模式 CLI 没有屏幕），缺省即「当前模式不支持」。
 * @module dsh-pet/src/standalone/watch/types
 */

/** 一张抓到的屏幕画面。 */
export interface CapturedFrame {
  /** 图片类型：屏幕截图只用 JPEG 与 PNG，不提供无损以外的选择。 */
  readonly mediaType: 'image/jpeg' | 'image/png';
  /** 规范 base64，不含 `data:` 前缀（拼 data URL 是传输层的事）。 */
  readonly data: string;
  /** 像素宽度，只用于日志与排查。 */
  readonly width: number;
  /** 像素高度，只用于日志与排查。 */
  readonly height: number;
}

/** 抓屏能力：由 Electron 主进程注入，长边压到 `maxSide` 像素。 */
export type CaptureScreen = (maxSide: number) => Promise<CapturedFrame | undefined>;

/** 生成一句话所需的宿主条件：宠物清单、模型通道与人设。 */
export interface WatchPlan {
  /** 拍平后的宠物清单（含 id / name / display）。 */
  readonly pets: readonly Record<string, unknown>[];
  /** 当前的模型通道（独立模式只有一个服务商）。 */
  readonly llm: { stream(options: unknown): AsyncIterable<unknown> };
  /** 当前选中的服务商与模型；模型为空表示独立模式还没配好。 */
  readonly selection: { readonly provider: string; readonly model: string };
  /** 某只宠物此刻的 system 提示词：人设 + 名字 + 时间 + 环境。 */
  readonly systemOf: (pet: Record<string, unknown>) => string;
}

/** 观看失败的原因，设置页按它翻成一句可操作的文案。 */
export type LookFailure = 'unsupported' | 'not-ready' | 'no-pet' | 'busy' | 'capture-failed' | 'generate-error';

/** 一次观看的结论。 */
export type LookResult =
  | { readonly ok: true; readonly petId: string; readonly text: string; readonly at: number }
  | { readonly ok: false; readonly reason: LookFailure; readonly message: string };

/** 设置页与日志共用的运行状态。 */
export interface ScreenWatchStatus {
  /** 当前模式是否具备抓屏能力（只有桌面应用有）。 */
  readonly supported: boolean;
  /** 用户的开关。 */
  readonly enabled: boolean;
  /** 是否已排好下一拍。 */
  readonly scheduled: boolean;
  /** 下一拍的时刻（毫秒）；没排时 null。 */
  readonly nextAt: number | null;
  /** 上一次成功观看的时刻；从未成功过是 0。 */
  readonly lastAt: number;
  /** 上一次说给哪只宠物；从未成功过是空串。 */
  readonly lastPetId: string;
  /** 上一次说的话；从未成功过是 null。 */
  readonly lastText: string | null;
  /** 上一次失败的原因；最近一次成功后清空。 */
  readonly lastError: string | null;
}
