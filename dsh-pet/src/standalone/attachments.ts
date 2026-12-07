/**
 * 独立模式的本地图片附件库：按内容哈希存放对话图片，并把引用读回成字节。
 *
 * 独立进程没有 DSH 的 attachments 服务，这里只补它最小的那部分形状（PetImageSink）：
 * 宿主路由经 `optionalService('attachments')` 取用，取图端点靠文件头嗅探类型。
 * 不负责鉴权与路由（见 ./server），也不负责把图片发给模型（由 ./llm-facade 换成 base64）。
 * 必须始终成立：文件名只由内容哈希决定，同一个 attachmentId 永远对应同一份字节。
 * @module dsh-pet/src/standalone/attachments
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { imageTypeOf } from '../host/http.ts';
import type { PetImageLocator, PetImageMediaType, PetImageRef, PetImageSink } from '../host/image-attachment.ts';
import { MAX_IMAGE_BASE64 } from './ai-provider/limits.ts';

/** 附件目录名：落在 <DSH_HOME>/dsh-pet/ 下，与配置、日志同级。 */
const ATTACHMENTS_DIR_NAME = 'attachments';

/** 单张图片的字节上限：模型通道只收 {@link MAX_IMAGE_BASE64} 个 base64 字符，更大的存了也发不出去。 */
export const MAX_IMAGE_BYTES = Math.floor((MAX_IMAGE_BASE64 * 3) / 4);

/** 附件 id 的形状：与宿主附件服务同一规则。 */
const ATTACHMENT_ID = /^sha256:([a-f0-9]{64})$/;

/** 一张已落盘的图片：字节 + 从字节嗅探出的类型（不信调用方声明的那个）。 */
export interface StoredImage {
  readonly bytes: Buffer;
  readonly mediaType: PetImageMediaType;
}

/** 本地附件库：宿主路由只认 PetImageSink，模型通道额外要用 {@link StandaloneAttachments.load}。 */
export interface StandaloneAttachments extends PetImageSink {
  /** 读回一张图；id 非法、文件不存在或内容认不出时返回 `undefined`。 */
  load(attachmentId: string): StoredImage | undefined;
}

/** 像素尺寸；只写进对话记忆，前端渲染不读它。 */
export interface PixelSize {
  readonly width: number;
  readonly height: number;
}

/** 独立模式的附件根：`<home>/dsh-pet/attachments`。 */
export function standaloneAttachmentsRoot(home: string): string {
  return join(home, 'dsh-pet', ATTACHMENTS_DIR_NAME);
}

/** PNG：签名 8 字节，宽高在 IHDR 里（大端）。 */
function pngSize(bytes: Buffer): PixelSize | undefined {
  if (bytes.length < 24) return undefined;
  if (bytes.readUInt32BE(0) !== 0x89504e47 || bytes.readUInt32BE(4) !== 0x0d0a1a0a) return undefined;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** GIF：宽高是逻辑屏幕描述符里的两个小端 u16。 */
function gifSize(bytes: Buffer): PixelSize | undefined {
  if (bytes.length < 10) return undefined;
  if (bytes.toString('latin1', 0, 4) !== 'GIF8') return undefined;
  return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
}

/** JPEG 的 SOFn 标记：C4/C8/CC 不是帧头，其余 C0–CF 才是。 */
const JPEG_FRAME_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

/** JPEG：逐个跳过带长度的段，直到遇到 SOFn。 */
function jpegSize(bytes: Buffer): PixelSize | undefined {
  let offset = 2;
  while (offset + 9 <= bytes.length) {
    if (bytes[offset] !== 0xff) return undefined;
    const marker = bytes[offset + 1];
    if (marker === undefined) return undefined;
    // SOI / TEM / RSTn 没有长度字段，只占两个字节。
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = bytes.readUInt16BE(offset + 2);
    if (length < 2) return undefined;
    if (JPEG_FRAME_MARKERS.has(marker)) {
      return { width: bytes.readUInt16BE(offset + 7), height: bytes.readUInt16BE(offset + 5) };
    }
    offset += 2 + length;
  }
  return undefined;
}

/** WebP：VP8X 存 24 位画布尺寸减一，VP8 与 VP8L 各有自己的帧头。 */
function webpSize(bytes: Buffer): PixelSize | undefined {
  if (bytes.length < 30) return undefined;
  if (bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WEBP') return undefined;
  const chunk = bytes.toString('latin1', 12, 16);
  if (chunk === 'VP8X') {
    return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
  }
  if (chunk === 'VP8 ') {
    // 关键帧起始签名为固定三字节，缺它说明不是可解析的帧。
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return undefined;
    return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    if (bytes[20] !== 0x2f) return undefined;
    const header = bytes.readUInt32LE(21);
    return { width: (header & 0x3fff) + 1, height: ((header >>> 14) & 0x3fff) + 1 };
  }
  return undefined;
}

/** 每种媒体类型自己的尺寸读法；新增类型必须同时加一行，别在分支里散落。 */
const SIZE_READERS: Record<PetImageMediaType, (bytes: Buffer) => PixelSize | undefined> = {
  'image/png': pngSize,
  'image/jpeg': jpegSize,
  'image/webp': webpSize,
  'image/gif': gifSize,
};

/**
 * 解析像素尺寸。
 *
 * @param bytes - 完整图片字节。
 * @param mediaType - 已由文件头确认的媒体类型。
 * @returns 解析出的宽高；帧头不完整或认不出时返回 `undefined`。
 */
export function imagePixelSize(bytes: Buffer, mediaType: PetImageMediaType): PixelSize | undefined {
  const size = SIZE_READERS[mediaType](bytes);
  return size !== undefined && size.width > 0 && size.height > 0 ? size : undefined;
}

/** 从附件 id 取文件名部分；形状不合法时返回 undefined。 */
function hexOf(attachmentId: string): string | undefined {
  const matched = ATTACHMENT_ID.exec(attachmentId);
  return matched?.[1];
}

/** 先写临时文件再改名：中途失败不会留下半张图，同名并发写也只是互相覆盖同一份字节。 */
function writeAtomically(root: string, file: string, bytes: Buffer): void {
  mkdirSync(root, { recursive: true });
  const temp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    writeFileSync(temp, bytes, { mode: 0o600 });
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/**
 * 保存一张图：校验字节、按哈希落盘、返回引用。
 *
 * @param root - 附件根目录。
 * @param input - 已解出的字节与调用方声明的媒体类型。
 * @returns 与入参同序的引用。
 * @throws {Error} 字节为空、超过 {@link MAX_IMAGE_BYTES}、不是可显示图片，或与声明的类型不符时。
 */
function saveOne(root: string, input: { data: Uint8Array; mediaType: PetImageMediaType }): PetImageRef {
  const bytes = Buffer.from(input.data);
  if (bytes.length === 0) throw new Error('图片内容为空');
  if (bytes.length > MAX_IMAGE_BYTES) {
    throw new Error(`图片过大（独立模式单张上限 ${MAX_IMAGE_BYTES} 字节，请压缩或降低分辨率）`);
  }
  const sniffed = imageTypeOf(bytes, bytes.length);
  if (sniffed === undefined) throw new Error('附件不是可显示的图片');
  if (sniffed !== input.mediaType) {
    throw new Error(`附件内容与声明的类型不符（声明 ${input.mediaType}，实际 ${sniffed}）`);
  }
  const mediaType = sniffed as PetImageMediaType;
  const hex = createHash('sha256').update(bytes).digest('hex');
  const file = join(root, hex);
  // 内容寻址：同一份字节永远落到同一个文件，重复发送不占第二份磁盘。
  if (!existsSync(file)) writeAtomically(root, file, bytes);
  const size = imagePixelSize(bytes, mediaType);
  return {
    attachmentId: `sha256:${hex}`,
    mediaType,
    bytes: bytes.length,
    width: size?.width ?? 0,
    height: size?.height ?? 0,
  };
}

/**
 * 创建本地附件库。
 *
 * @param root - 附件根目录；不存在时在第一次保存时创建。
 * @returns 宿主路由与模型通道共用的附件库。
 */
export function createStandaloneAttachments(root: string): StandaloneAttachments {
  return {
    imageLimits: { maxImageBytes: MAX_IMAGE_BYTES },
    async saveImages(inputs) {
      return inputs.map((input) => saveOne(root, input));
    },
    imageHostPath(locator: PetImageLocator): string | undefined {
      const hex = hexOf(locator.attachmentId);
      return hex === undefined ? undefined : join(root, hex);
    },
    load(attachmentId) {
      const hex = hexOf(attachmentId);
      if (hex === undefined) return undefined;
      try {
        const bytes = readFileSync(join(root, hex));
        const mediaType = imageTypeOf(bytes, bytes.length);
        // 被外部改坏或截断的文件：当作不存在，由调用方报「图不在了」而不是发给模型一份坏字节。
        if (mediaType === undefined) return undefined;
        return { bytes, mediaType: mediaType as PetImageMediaType };
      } catch {
        return undefined;
      }
    },
  };
}
