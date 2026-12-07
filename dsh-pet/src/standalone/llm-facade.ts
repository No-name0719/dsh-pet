/**
 * ctx.llm 替身：有独立 AI 服务时转调，没有时显式不可用。
 *
 * 形状必须与 DSH 的 llm 服务一致（路由与设置页只认这几个方法）；不实现生成逻辑（归 ./ai-provider）。
 * 附件引用换成 base64 也收在这里：对话层发的是引用，独立模式的传输层只认字节。
 * 必须始终成立：未接入模型时每个调用都抛错或给空清单，绝不假装成功。
 * @module dsh-pet/src/standalone/llm-facade
 */

/** ctx.llm 替身的契约，形状必须与 DSH 一致。 */
export interface StandaloneModelService {
  currentSelection(): { provider: string; model: string };
  listProviders(): unknown[];
  listModels(provider: string): Promise<unknown[]>;
  resolveModelInfo(provider?: string, model?: string, signal?: AbortSignal): Promise<unknown>;
  stream(options: unknown): AsyncIterable<unknown>;
  isReady(): boolean;
  /**
   * 余额查询要用的服务商与密钥。
   *
   * 独立模式的余额不经过 DSH 的 credential store 与账号服务，只能由这里把自填的密钥交出去。
   * 单独开一个方法而不是塞进 currentSelection：余额服务商与聊天用的模型服务商是两件事，
   * 混在一起会让模型解析认不出自己的 provider。缺省给当前服务，传了就取该服务那一栏的密钥。
   */
  balanceAuth(provider?: string): { provider: string; apiKey: string };
  /**
   * 单独保存的 DeepSeek 语音密钥；空串表示没单独配。
   *
   * 对话密钥属于用户选的任意服务商，只有它恰好是 DeepSeek 时才能给语音用；
   * 这个字段让「对话走别家、语音仍用 DeepSeek」成立。
   */
  deepseekKey(): string;
  dispose(): void;
}

/** 宿主路由实际用到的 llm 面。 */
export interface LlmFacade {
  listProviders(): unknown[];
  listModels(provider: string): Promise<unknown[]>;
  resolveModelInfo(provider?: string, model?: string, signal?: AbortSignal): Promise<unknown>;
  stream(request: unknown): AsyncIterable<unknown>;
}

/**
 * 把附件引用解析成一份可直接发给服务商的图片。
 *
 * 返回 `undefined` 表示这张图已经不在本机（被清理或从未落盘）；调用方据此显式报错，
 * 不能悄悄丢掉图片让模型对着空气回答。
 */
export type LocalImageResolver = (
  attachmentId: string,
) => { readonly mediaType: string; readonly data: string } | undefined;

/** 把未知值收成普通对象；数组、标量与 null 一律不算。 */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * 把 `{ type: 'image', attachment }` 换成 `{ type: 'image', mediaType, data }`。
 *
 * 对话层（host 的 chat.ts）发的是 DSH 的附件引用，独立模式的传输层只认字节；
 * 历史消息只有文本，所以这里通常只是原对象原样返回，不产生额外分配。
 */
function rewriteBlock(block: unknown, resolveImage: LocalImageResolver): unknown {
  const record = asRecord(block);
  if (record === undefined || record.type !== 'image') return block;
  const attachment = asRecord(record.attachment);
  if (attachment === undefined || typeof attachment.attachmentId !== 'string') return block;
  const image = resolveImage(attachment.attachmentId);
  if (image === undefined) throw new Error('图片已不在本机（附件可能已被清理），请重新发送');
  return { type: 'image', mediaType: image.mediaType, data: image.data };
}

/** 逐条消息、逐块替换图片引用；形状不认识时原样交回去，让下游自己报错。 */
function rewriteRequest(request: unknown, resolveImage: LocalImageResolver): unknown {
  const record = asRecord(request);
  if (record === undefined || !Array.isArray(record.messages)) return request;
  return {
    ...record,
    messages: record.messages.map((message) => {
      const entry = asRecord(message);
      if (entry === undefined || !Array.isArray(entry.content)) return message;
      return { ...entry, content: entry.content.map((block) => rewriteBlock(block, resolveImage)) };
    }),
  };
}

/** 把替换推迟到第一次读取：解析失败在迭代里抛出，调用方现有的 try/catch 能接住。 */
function withLocalImages(
  ai: StandaloneModelService,
  request: unknown,
  resolveImage: LocalImageResolver,
): AsyncIterable<unknown> {
  return {
    async *[Symbol.asyncIterator](): AsyncIterator<unknown> {
      yield* ai.stream(rewriteRequest(request, resolveImage));
    },
  };
}

/**
 * 有 AI 服务：直接转调；给了图片解析器时先把附件引用换成本地字节。
 *
 * @param ai - 独立模式的模型服务。
 * @param resolveImage - 可选：把 attachmentId 解析成 base64 图片；缺省表示不做图片替换（如测试替身）。
 */
export function createLlmFacade(ai: StandaloneModelService, resolveImage?: LocalImageResolver): LlmFacade {
  return {
    listProviders: () => ai.listProviders(),
    listModels: (provider) => ai.listModels(provider),
    resolveModelInfo: (provider, model, signal) => ai.resolveModelInfo(provider, model, signal),
    stream: (request) => (resolveImage === undefined ? ai.stream(request) : withLocalImages(ai, request, resolveImage)),
  };
}

/** 没有 AI 服务：模型能力明确不可用，让调用方拿到可读原因而不是空结果。 */
export function createOfflineLlm(): LlmFacade {
  return {
    listProviders: () => [],
    listModels: async () => [],
    // 契约是异步的，替身也必须返回 Promise：同步返回 undefined 时，任何 .then() 都会立刻炸。
    resolveModelInfo: async () => undefined,
    // 契约要求 AsyncIterable：写成 async 函数会让 for await 立刻抛 TypeError，且被拒的 Promise
    // 无人接管，可能直接终止进程。不用 async function*：只抛错不 yield 会被 require-yield 拦下。
    stream: () => ({
      [Symbol.asyncIterator](): AsyncIterator<never> {
        return {
          next: async (): Promise<IteratorResult<never>> => {
            throw new Error('dsh-pet standalone: 独立模式未接入模型（碎碎念/对话不可用）');
          },
        };
      },
    }),
  };
}
