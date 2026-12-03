/**
 * 请求解析与取消：把外部输入收成已校验的对象，并让模型调用可中止。
 *
 * 不发起网络请求；只负责解析与把 AbortSignal 接到 Promise 上。
 * 必须始终成立：解析失败必须有明确错误，不返回半成品；纯文本消息的正文仍是字符串。
 * @module dsh-pet/src/standalone/ai-provider/request
 */
import { type AiContentPart, type AiImagePart, type AiRequest, type AiTextMessage } from '../ai-transport.ts';
import { MAX_INPUT_CHARS, imageBlock, inputSchema, textBlock } from './limits.ts';

/**
 * 把一条消息的内容收成「一段文本 + 至多一张图片」。
 *
 * 纯文本消息返回字符串（与加入图片前的请求体逐字一致），带图时才展开成段。
 * 非文本非图片块（DSH 来源元数据等）一律丢弃：服务商只该看到文本与图片。
 *
 * @param content - 线上 JSON 的 content：字符串或块数组。
 * @returns 规范化后的消息内容。
 * @throws 文本块或图片块不合约时抛出。
 */
function contentOf(content: string | unknown[]): string | readonly AiContentPart[] {
  if (typeof content === 'string') return content;
  const texts: string[] = [];
  const images: AiImagePart[] = [];
  for (const block of content) {
    if (typeof block !== 'object' || block === null || !('type' in block)) continue;
    const type = (block as { type: unknown }).type;
    if (type === 'text') {
      const result = textBlock.safeParse(block);
      if (!result.success) throw new Error('Invalid standalone AI text input.');
      texts.push(result.data.text);
      continue;
    }
    if (type === 'image') {
      const raw = block as { mediaType?: unknown; data?: unknown };
      // 只校验「明确要发一张图」的块（媒体类型与字节都给了）；缺任一字段的块是 DSH 的附件引用
      // 或历史元数据，照旧丢弃——把元数据判成非法输入会让一整个会话的请求全被拒。
      if (typeof raw.mediaType !== 'string' || typeof raw.data !== 'string') continue;
      const result = imageBlock.safeParse(block);
      if (!result.success) throw new Error('Invalid standalone AI image input.');
      images.push({ type: 'image', mediaType: result.data.mediaType, data: result.data.data });
    }
  }
  // 一次只带一张图：多图能让请求体长到数 MB，而这里的调用方（看屏幕）只需要一张。
  if (images.length > 1) throw new Error('Standalone AI accepts one image per request.');
  const text = texts.join('');
  if (images.length === 0) return text;
  return [...(text === '' ? [] : [{ type: 'text' as const, text }]), ...images];
}

/** 参与字符计数的正文字数：图片不计（它的体量由 imageBlock 的上限卡住）。 */
function textCharsOf(content: string | readonly AiContentPart[]): number {
  if (typeof content === 'string') return content.length;
  return content.reduce((sum, part) => sum + (part.type === 'text' ? part.text.length : 0), 0);
}

/** 消息是否有内容：纯空白文本算空，带图的段不算空。 */
function hasContent(content: string | readonly AiContentPart[]): boolean {
  return typeof content === 'string' ? content.trim().length > 0 : content.length > 0;
}

/**
 * 把调用方输入收敛为纯文本或「文本 + 一张图」的消息。
 * @param options - 调用方请求。
 * @param model - 当前选中的模型。
 * @returns 规范化请求与可选的取消信号。
 * @throws 输入越界、角色顺序不合法、图片不合约或模型不匹配时抛出。
 */
export function parseRequest(options: unknown, model: string): { request: AiRequest; signal?: AbortSignal } {
  const parsed = inputSchema.safeParse(options);
  if (!parsed.success || parsed.data.model !== model)
    throw new Error('Invalid standalone AI model selection or input.');
  const { data } = parsed;
  const messages: AiTextMessage[] = data.messages
    .map((message) => ({ role: message.role, content: contentOf(message.content) }))
    .filter((message) => hasContent(message.content));
  const system = data.system ?? '';
  const size = system.length + messages.reduce((sum, message) => sum + textCharsOf(message.content), 0);
  if (
    size > MAX_INPUT_CHARS ||
    messages.length === 0 ||
    messages[0].role !== 'user' ||
    messages[messages.length - 1]?.role !== 'user'
  ) {
    throw new Error('Standalone AI input is empty or exceeds limits.');
  }
  return { request: { system, messages }, signal: data.signal };
}

/** 让等待中的读取也能响应取消。 */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('Standalone AI request cancelled.'));
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new Error('Standalone AI request cancelled.'));
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
