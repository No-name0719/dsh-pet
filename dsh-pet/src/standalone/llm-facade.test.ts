/**
 * ctx.llm 替身的图片契约：附件引用在交给模型前必须换成字节，且失败要显式报错。
 * @module dsh-pet/src/standalone/llm-facade.test
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { createLlmFacade, type StandaloneModelService } from './llm-facade.ts';

/** 记录每次请求的模型服务替身；stream 只回一句文本。 */
function modelService(): StandaloneModelService & { requests: unknown[] } {
  const requests: unknown[] = [];
  return {
    requests,
    currentSelection: () => ({ provider: 'standalone', model: 'configured-model' }),
    listProviders: () => [],
    listModels: async () => [],
    resolveModelInfo: async () => undefined,
    stream: (request) => {
      requests.push(request);
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: 'text', text: '收到' };
        },
      };
    },
    isReady: () => true,
    balanceAuth: () => ({ provider: '', apiKey: '' }),
    deepseekKey: () => '',
    dispose: () => {},
  };
}

/** 一条带附件引用的对话请求，形状与宿主 chat.ts 发出的一致。 */
function requestWithAttachment(): {
  messages: { role: string; content: unknown[] }[];
  [key: string]: unknown;
} {
  return {
    provider: 'standalone',
    model: 'configured-model',
    messages: [
      { role: 'assistant', content: [{ type: 'text', text: '上一轮' }] },
      {
        role: 'user',
        content: [
          { type: 'text', text: '看这张图' },
          { type: 'image', attachment: { attachmentId: 'sha256:' + 'a'.repeat(64) } },
        ],
      },
    ],
  };
}

/** 把流读完，返回收到的文本块。 */
async function drain(iterable: AsyncIterable<unknown>): Promise<unknown[]> {
  const chunks: unknown[] = [];
  for await (const chunk of iterable) chunks.push(chunk);
  return chunks;
}

describe('createLlmFacade —— 图片附件', () => {
  test('附件引用被换成本地 base64，调用方对象不被修改', async () => {
    const ai = modelService();
    const request = requestWithAttachment();
    const facade = createLlmFacade(ai, (attachmentId) =>
      attachmentId.startsWith('sha256:') ? { mediaType: 'image/png', data: 'AAAA' } : undefined,
    );
    const chunks = await drain(facade.stream(request));
    assert.deepEqual(chunks, [{ type: 'text', text: '收到' }], '流的内容应原样透传');
    const sent = ai.requests[0] as { messages: { content: unknown[] }[] };
    assert.deepEqual(
      sent.messages[1]?.content[1],
      { type: 'image', mediaType: 'image/png', data: 'AAAA' },
      '图片引用应换成 mediaType + data',
    );
    assert.deepEqual(sent.messages[0]?.content[0], { type: 'text', text: '上一轮' }, '不含图片的消息应保持原样');
    assert.deepEqual(
      (request.messages[1]?.content[1] as { attachment?: unknown }).attachment,
      { attachmentId: 'sha256:' + 'a'.repeat(64) },
      '不得修改调用方传入的请求对象',
    );
  });

  test('图片已不在本机 → 迭代时抛错，且不给模型发半截请求', async () => {
    const ai = modelService();
    const facade = createLlmFacade(ai, () => undefined);
    await assert.rejects(drain(facade.stream(requestWithAttachment())), /图片已不在本机/);
    assert.deepEqual(ai.requests, [], '解析失败时不应调用模型');
  });

  test('没有解析器时请求原样透传（DSH 侧的引用形状不动）', async () => {
    const ai = modelService();
    const request = requestWithAttachment();
    const facade = createLlmFacade(ai);
    await drain(facade.stream(request));
    assert.equal(ai.requests[0], request, '无解析器时应把同一个请求对象交给模型服务');
  });

  test('其它 stream 契约不变：文本请求仍是一问一答', async () => {
    const ai = modelService();
    const facade = createLlmFacade(ai, () => ({ mediaType: 'image/png', data: 'AAAA' }));
    const chunks = await drain(facade.stream({ messages: [{ role: 'user', content: '你好' }] }));
    assert.deepEqual(chunks, [{ type: 'text', text: '收到' }]);
    assert.deepEqual(ai.requests[0], { messages: [{ role: 'user', content: '你好' }] });
  });
});
