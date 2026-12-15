/**
 * Zstandard 帧边界扫描：DSH 会话日志是多个独立 zstd 帧的拼接。
 *
 * 只做结构扫描与单帧解压，不解读 JSONL；调用方按返回的帧范围逐帧交付。
 * @module dsh-pet/src/standalone/dsh-sessions/zstd-frames
 */
import * as zlib from 'node:zlib';

const ZSTD_MAGIC = 0xfd2fb528;

/** 一个完整 Zstandard 帧在缓冲区里的字节范围（end 为开区间）。 */
export interface ZstdFrameRange {
  /** 帧起始字节。 */
  readonly start: number;
  /** 帧结束字节（不含）。 */
  readonly end: number;
}

/** 一次结构扫描的结果。 */
export interface ZstdFrameScan {
  /** 已完整的帧，按文件顺序。 */
  readonly frames: ZstdFrameRange[];
  /** 末尾不完整帧的起点；没有残帧时为 undefined。 */
  readonly tornStart?: number;
}

/** 当前 Node 运行时是否提供 zstd 同步解压。旧 Node 只能静默停用旁路观察器。 */
export function isZstdSupported(): boolean {
  return typeof (zlib as { zstdDecompressSync?: unknown }).zstdDecompressSync === 'function';
}

/**
 * 扫描拼接的 Zstandard 帧，不触碰块内容。
 *
 * @param buffer - 日志文件任意长度的连续字节。
 * @returns 完整帧范围与可选的残帧起点。
 * @throws {Error} 帧魔数、头保留位或保留块类型非法时。
 */
export function scanZstdFrames(buffer: Buffer): ZstdFrameScan {
  const frames: ZstdFrameRange[] = [];
  let offset = 0;

  while (offset < buffer.length) {
    const start = offset;
    if (buffer.length - offset < 4) return { frames, tornStart: start };
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) {
      throw new Error(`invalid frame magic at byte ${offset}`);
    }
    offset += 4;

    if (offset === buffer.length) return { frames, tornStart: start };
    const descriptor = buffer.readUInt8(offset);
    offset += 1;
    if ((descriptor & 0x18) !== 0) {
      throw new Error(`reserved frame-header bit at byte ${offset - 1}`);
    }

    const contentSizeFlag = descriptor >>> 6;
    const singleSegment = (descriptor & 0x20) !== 0;
    const checksum = (descriptor & 0x04) !== 0;
    const dictionaryFlag = descriptor & 0x03;
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag;
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
    if (buffer.length - offset < remainingHeaderBytes) return { frames, tornStart: start };
    offset += remainingHeaderBytes;

    for (;;) {
      if (buffer.length - offset < 3) return { frames, tornStart: start };
      const blockHeader = buffer.readUIntLE(offset, 3);
      offset += 3;
      const lastBlock = (blockHeader & 1) !== 0;
      const blockType = (blockHeader >>> 1) & 0x03;
      const blockSize = blockHeader >>> 3;
      if (blockType === 0x03) throw new Error(`reserved block type at byte ${offset - 3}`);
      const payloadBytes = blockType === 0x01 ? 1 : blockSize;
      if (buffer.length - offset < payloadBytes) return { frames, tornStart: start };
      offset += payloadBytes;
      if (lastBlock) break;
    }

    if (checksum) {
      if (buffer.length - offset < 4) return { frames, tornStart: start };
      offset += 4;
    }
    frames.push({ start, end: offset });
  }

  return { frames };
}

/**
 * 解压一个完整帧。
 *
 * @param frame - 单个帧的完整字节。
 * @returns 解压后的原始字节（可能含未结束的 JSONL 行）。
 */
export function decompressZstdFrame(frame: Buffer): Buffer {
  const decompress = (zlib as { zstdDecompressSync?: (input: Buffer) => Buffer }).zstdDecompressSync;
  if (typeof decompress !== 'function') throw new Error('当前 Node 运行时不支持 zstd 解压');
  return decompress(frame);
}
