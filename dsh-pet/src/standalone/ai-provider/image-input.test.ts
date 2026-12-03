import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStandaloneAi } from '../ai-provider.ts';

const silent = { info() {}, warn() {}, error() {}, debug() {} };
/** 一段合法的 base64（内容不重要，只验证它被原样放进请求体）。 */
const IMAGE = 'A'.repeat(64);
/** 一次带图请求：与看屏幕拼出来的形状一致。 */
const withImage = {
  provider: 'standalone',
  model: 'test-model',
  system: '你是桌宠',
  messages: [
    {
      role: 'user',
      content: [
        { type: 'text', text: '看看主人在干什么' },
        { type: 'image', mediaType: 'image/jpeg', data: IMAGE },
      ],
    },
  ],
};

const collect = async (stream: AsyncIterable<{ text: string }>): Promise<string> => {
  const parts: string[] = [];
  for await (const part of stream) parts.push(part.text);
  return parts.join('');
};

/** 单轮 SSE 响应：只有一个文本增量，够让流结束。 */
function textResponse(text: string): Response {
  const chunk = { choices: [{ index: 0, delta: { content: text } }] };
  return new Response(`data: ${JSON.stringify(chunk)}\n\n` + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  });
}

/**
 * 跑一次带图请求并把实际发出去的请求体交回调用方。
 *
 * @param protocol - 协议：两种协议各自把图片映射成自己的形状。
 * @param options - 模型请求。
 * @param respond - 假传输的响应（默认一段 SSE 文本）。
 */
async function sendOnce(
  protocol: 'openai-compatible' | 'anthropic',
  options: unknown,
  respond: () => Response = () => textResponse('ok'),
): Promise<{ body: Record<string, unknown>; text: string }> {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-image-'));
  let body: Record<string, unknown> = {};
  const ai = createStandaloneAi(home, silent, {
    fetch: async (_url, init) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return respond();
    },
  });
  try {
    await ai.saveSettings({
      service: 'custom',
      keys: { CUSTOM_API_KEY: 'test-secret' },
      profiles: { custom: { protocol, baseUrl: 'https://example.test/v1', model: 'test-model' } },
    });
    const text = await collect(ai.stream(options));
    return { body, text };
  } finally {
    ai.dispose();
    rmSync(home, { recursive: true, force: true });
  }
}

test('OpenAI 兼容：图片走 image_url 的 data URL，文本仍然是一段', async () => {
  const { body, text } = await sendOnce('openai-compatible', withImage);
  assert.equal(text, 'ok');
  const messages = body.messages as Array<Record<string, unknown>>;
  assert.deepEqual(messages[0], { role: 'system', content: '你是桌宠' });
  assert.deepEqual(messages[1], {
    role: 'user',
    content: [
      { type: 'text', text: '看看主人在干什么' },
      { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${IMAGE}` } },
    ],
  });
});

/** Anthropic 的最小 SSE：一段文本增量，够让流结束。 */
function anthropicResponse(text: string): Response {
  const events = [
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
  ];
  return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
}

test('Anthropic：图片走 base64 source，不带 data: 前缀', async () => {
  const { body } = await sendOnce('anthropic', { ...withImage, system: '' }, () => anthropicResponse('ok'));
  const messages = body.messages as Array<Record<string, unknown>>;
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0], {
    role: 'user',
    content: [
      { type: 'text', text: '看看主人在干什么' },
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: IMAGE } },
    ],
  });
});

test('没有图片时消息正文仍是字符串（与加入图片前的请求体逐字一致）', async () => {
  const { body } = await sendOnce('openai-compatible', {
    ...withImage,
    messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }],
  });
  const messages = body.messages as Array<Record<string, unknown>>;
  assert.deepEqual(messages[1], { role: 'user', content: '你好' });
});

test('图片块不合约时明确拒绝，且不发请求', async () => {
  let called = 0;
  const cases: unknown[] = [
    // 两张图：一次只允许一张
    {
      ...withImage,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', mediaType: 'image/jpeg', data: IMAGE },
            { type: 'image', mediaType: 'image/png', data: IMAGE },
          ],
        },
      ],
    },
    // 白名单外的媒体类型
    { ...withImage, messages: [{ role: 'user', content: [{ type: 'image', mediaType: 'image/bmp', data: IMAGE }] }] },
    // 带 data: 前缀（要求裸 base64）
    {
      ...withImage,
      messages: [
        { role: 'user', content: [{ type: 'image', mediaType: 'image/jpeg', data: 'data:image/jpeg;base64,AAAA' }] },
      ],
    },
    // 非 base64 的字符
    { ...withImage, messages: [{ role: 'user', content: [{ type: 'image', mediaType: 'image/jpeg', data: '!!!' }] }] },
  ];
  for (const options of cases) {
    const home = mkdtempSync(join(tmpdir(), 'pet-ai-image-'));
    const ai = createStandaloneAi(home, silent, {
      fetch: async () => {
        called += 1;
        return textResponse('不该被调用');
      },
    });
    try {
      await ai.saveSettings({
        service: 'custom',
        keys: { CUSTOM_API_KEY: 'test-secret' },
        profiles: {
          custom: { protocol: 'openai-compatible', baseUrl: 'https://example.test/v1', model: 'test-model' },
        },
      });
      await assert.rejects(collect(ai.stream(options)), /image/i);
    } finally {
      ai.dispose();
      rmSync(home, { recursive: true, force: true });
    }
  }
  assert.equal(called, 0);
});
