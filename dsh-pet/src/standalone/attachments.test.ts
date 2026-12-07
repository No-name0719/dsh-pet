/**
 * 本地附件库契约：内容寻址、类型嗅探、尺寸解析与单张上限。
 *
 * 用真实临时目录与真实字节，不 mock fs：这个模块的价值就在「文件真的落下去、读得回来」。
 * @module dsh-pet/src/standalone/attachments.test
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';

import { MAX_IMAGE_BASE64 } from './ai-provider/limits.ts';
import {
  MAX_IMAGE_BYTES,
  createStandaloneAttachments,
  imagePixelSize,
  standaloneAttachmentsRoot,
} from './attachments.ts';

/** 一张 4×3 的 PNG 头：只写 IHDR，够嗅探类型与解析尺寸。 */
function pngBytes(width = 4, height = 3): Buffer {
  const bytes = Buffer.alloc(29);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'latin1');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

/** 一张 6×5 的 GIF 头。 */
function gifBytes(width = 6, height = 5): Buffer {
  const bytes = Buffer.alloc(13);
  bytes.write('GIF89a', 0, 'latin1');
  bytes.writeUInt16LE(width, 6);
  bytes.writeUInt16LE(height, 8);
  return bytes;
}

/** 一张 32×16 的 JPEG 头：SOI + SOF0。 */
function jpegBytes(width = 32, height = 16): Buffer {
  const bytes = Buffer.alloc(16);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xc0;
  bytes.writeUInt16BE(11, 4);
  bytes[6] = 8;
  bytes.writeUInt16BE(height, 7);
  bytes.writeUInt16BE(width, 9);
  return bytes;
}

/** 一张 7×8 的 WebP 头（VP8X 画布尺寸）。 */
function webpBytes(width = 7, height = 8): Buffer {
  const bytes = Buffer.alloc(30);
  bytes.write('RIFF', 0, 'latin1');
  bytes.write('WEBP', 8, 'latin1');
  bytes.write('VP8X', 12, 'latin1');
  bytes.writeUInt32LE(10, 16);
  bytes.writeUIntLE(width - 1, 24, 3);
  bytes.writeUIntLE(height - 1, 27, 3);
  return bytes;
}

let root = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dsh-pet-attachments-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('createStandaloneAttachments —— 保存', () => {
  test('同一份字节保存两次：同一个 id、只落一个文件、引用带尺寸', async () => {
    const store = createStandaloneAttachments(root);
    const bytes = pngBytes();
    const [first] = await store.saveImages([{ data: bytes, mediaType: 'image/png' }]);
    const [second] = await store.saveImages([{ data: bytes, mediaType: 'image/png' }]);
    assert.ok(first !== undefined && second !== undefined);
    assert.match(first.attachmentId, /^sha256:[a-f0-9]{64}$/, 'id 应是 sha256: + 64 位小写 hex');
    assert.equal(second.attachmentId, first.attachmentId, '内容相同应复用同一个 id');
    assert.equal(readdirSync(root).length, 1, '重复保存不应多出文件');
    assert.equal(first.bytes, bytes.length);
    assert.deepEqual([first.width, first.height], [4, 3]);
  });

  test('声明的媒体类型与字节不符 → 抛错且不落盘', async () => {
    const store = createStandaloneAttachments(root);
    await assert.rejects(store.saveImages([{ data: pngBytes(), mediaType: 'image/gif' }]), /内容与声明的类型不符/);
    assert.deepEqual(readdirSync(root), [], '校验失败不应留下文件');
  });

  test('不是可显示的图片 → 抛错且不落盘', async () => {
    const store = createStandaloneAttachments(root);
    await assert.rejects(
      store.saveImages([{ data: Buffer.from('not an image'), mediaType: 'image/png' }]),
      /不是可显示的图片/,
    );
    assert.deepEqual(readdirSync(root), []);
  });

  test('超过单张上限 → 抛错且不落盘', async () => {
    const store = createStandaloneAttachments(root);
    await assert.rejects(
      store.saveImages([{ data: Buffer.alloc(MAX_IMAGE_BYTES + 1), mediaType: 'image/png' }]),
      /图片过大/,
    );
    assert.deepEqual(readdirSync(root), []);
  });

  test('上限不超过模型通道的 base64 上限', () => {
    assert.ok(
      Math.ceil(MAX_IMAGE_BYTES / 3) * 4 <= MAX_IMAGE_BASE64,
      '落盘的字节编码成 base64 后必须仍不超过模型通道上限，否则存得下也发不出去',
    );
  });
});

describe('createStandaloneAttachments —— 读取', () => {
  test('保存后能按 id 读回字节与嗅探出的类型', async () => {
    const store = createStandaloneAttachments(root);
    const bytes = jpegBytes();
    const [ref] = await store.saveImages([{ data: bytes, mediaType: 'image/jpeg' }]);
    assert.ok(ref !== undefined);
    const stored = store.load(ref.attachmentId);
    assert.deepEqual(stored?.bytes, bytes);
    assert.equal(stored?.mediaType, 'image/jpeg');
    assert.ok(store.imageHostPath !== undefined, '本地库必须提供 imageHostPath，取图端点靠它定位文件');
    const file = store.imageHostPath({ attachmentId: ref.attachmentId });
    assert.ok(file !== undefined && file.endsWith(ref.attachmentId.slice('sha256:'.length)));
  });

  test('id 形状不合法或文件不存在 → undefined（不抛错、不拼出越界路径）', () => {
    const store = createStandaloneAttachments(root);
    const locate = store.imageHostPath;
    assert.ok(locate !== undefined);
    for (const bad of ['', 'sha256:', 'sha256:' + 'A'.repeat(64), '../etc/passwd', 'sha256:' + 'a'.repeat(63)]) {
      assert.equal(store.load(bad), undefined);
      assert.equal(locate({ attachmentId: bad }), undefined);
    }
    assert.equal(store.load('sha256:' + 'a'.repeat(64)), undefined, '形状合法但文件不存在时应返回 undefined');
  });

  test('附件根按 <home>/dsh-pet/attachments 约定', () => {
    assert.equal(standaloneAttachmentsRoot('D:\\home'), join('D:\\home', 'dsh-pet', 'attachments'));
  });
});

describe('imagePixelSize', () => {
  test('四种格式都能解析出宽高', () => {
    assert.deepEqual(imagePixelSize(pngBytes(11, 12), 'image/png'), { width: 11, height: 12 });
    assert.deepEqual(imagePixelSize(gifBytes(13, 14), 'image/gif'), { width: 13, height: 14 });
    assert.deepEqual(imagePixelSize(jpegBytes(15, 16), 'image/jpeg'), { width: 15, height: 16 });
    assert.deepEqual(imagePixelSize(webpBytes(17, 18), 'image/webp'), { width: 17, height: 18 });
  });

  test('帧头被截断 → undefined（不返回 0×0）', () => {
    assert.equal(imagePixelSize(Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'image/png'), undefined);
    assert.equal(imagePixelSize(Buffer.alloc(4), 'image/jpeg'), undefined);
  });
});
