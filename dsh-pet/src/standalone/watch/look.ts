/**
 * 看一次的生成：把一帧屏幕与指令交给独立模式的模型通道，收回一句话。
 *
 * 不读配置、不抓屏、不写宠物状态（归 ./service）；只负责把画面拼成一次请求。
 * 必须始终成立：失败带回可读原因，绝不伪造文案；超时与取消由本层自己的信号兜底。
 * @module dsh-pet/src/standalone/watch/look
 */
import { type AiImagePart } from '../ai-transport.ts';
import { type CapturedFrame } from './types.ts';

/** 单次观看的超时（ms）：抓屏之后只要一次短生成，30 秒足够。 */
const TIMEOUT_MS = 30_000;

/** 一次观看的输入。 */
export interface LookInput {
  /** 模型通道：与碎碎念、对话同一个（独立模式的服务商与密钥）。 */
  readonly llm: { stream(options: unknown): AsyncIterable<unknown> };
  /** 当前选中的服务商与模型。 */
  readonly selection: { readonly provider: string; readonly model: string };
  /** 人设与时间背景。 */
  readonly system: string;
  /** 这次要看什么、说什么。 */
  readonly instruction: string;
  /** 截图。 */
  readonly frame: CapturedFrame;
}

/** 生成结果：成功是那句话，失败是给人看的原因。 */
export type LookGenerateResult =
  { readonly ok: true; readonly text: string } | { readonly ok: false; readonly message: string };

/**
 * 生成一句「看到了什么」的旁白。
 *
 * 图片排在文本之后：先说明看什么、再给像素，模型更容易按指令办事。
 *
 * @param input - 模型通道、模型选择、人设、指令与截图。
 * @returns 生成结果。
 */
export async function generateLook(input: LookInput): Promise<LookGenerateResult> {
  const { llm, selection, system, instruction, frame } = input;
  if (selection.model === '') return { ok: false, message: '独立模式还没配置模型，先在「模型连接」里填好。' };
  const image: AiImagePart = { type: 'image', mediaType: frame.mediaType, data: frame.data };
  let text = '';
  try {
    for await (const chunk of llm.stream({
      provider: selection.provider,
      model: selection.model,
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: instruction }, image] }],
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })) {
      const part = (chunk as { text?: unknown }).text;
      if (typeof part === 'string') text += part;
    }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
  const trimmed = text.trim();
  return trimmed === '' ? { ok: false, message: '模型没有返回文字。' } : { ok: true, text: trimmed };
}
