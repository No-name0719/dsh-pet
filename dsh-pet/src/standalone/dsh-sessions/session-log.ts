/**
 * 会话日志增量读取：按 zstd 帧边界推进并解析 JSONL 的会话头与事件。
 *
 * 只读文件，不解释事件语义；残帧留在原偏移等下一次轮询补齐。
 * @module dsh-pet/src/standalone/dsh-sessions/session-log
 */
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs';

import { decompressZstdFrame, scanZstdFrames } from './zstd-frames.ts';

const NEWLINE = 0x0a;

/** 会话日志第一行的会话头（字段随 DSH 版本增减，只对用到的字段做窄化）。 */
export interface SessionHeader {
  id?: string;
  cwd?: string;
  origin?: string;
  delegationDepth?: number;
  [key: string]: unknown;
}

/** 一条持久化的 DSH 会话事件。 */
export interface SessionEvent {
  type: string;
  seq?: number;
  time?: number;
  data?: Record<string, unknown>;
  [key: string]: unknown;
}

/** 会话头与事件的交付回调。 */
export interface SessionLogSink {
  onHeader?: (header: SessionHeader) => void;
  onEvent?: (event: SessionEvent) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseHeader(line: string): SessionHeader | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line) as unknown;
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || parsed.type !== 'session') return undefined;
  return parsed as SessionHeader;
}

/** 一个会话日志文件的增量读取器；文件只追加时按已消费字节偏移继续。 */
export class SessionLogTail {
  private readonly filePath: string;

  private offsetBytes = 0;

  private pending = Buffer.alloc(0);

  private header: SessionHeader | undefined;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  /** 当前已解析出的会话头；文件从头跳过或尚未读取时为 undefined。 */
  currentHeader(): SessionHeader | undefined {
    return this.header;
  }

  /** 只读文件第一帧取出会话头，不推进消费偏移；旧文件首次追加时用它补头。 */
  ensureHeader(): SessionHeader | undefined {
    if (this.header !== undefined) return this.header;
    const stat = statSync(this.filePath);
    if (stat.size === 0) return undefined;
    const length = Math.min(stat.size, 64 * 1024);
    const buffer = Buffer.alloc(length);
    const fd = openSync(this.filePath, 'r');
    try {
      readSync(fd, buffer, 0, length, 0);
    } finally {
      closeSync(fd);
    }
    const { frames } = scanZstdFrames(buffer);
    let plain = Buffer.alloc(0);
    for (const frame of frames) {
      plain = Buffer.concat([plain, decompressZstdFrame(buffer.subarray(frame.start, frame.end))]);
      const newline = plain.indexOf(NEWLINE);
      if (newline >= 0) {
        this.header = parseHeader(plain.subarray(0, newline).toString('utf8'));
        break;
      }
    }
    return this.header;
  }

  /** 跳过已有内容（旧会话不需要重放），之后只交付新追加的事件。 */
  skipToEnd(): void {
    this.offsetBytes = statSync(this.filePath).size;
    this.pending = Buffer.alloc(0);
    this.header = undefined;
  }

  /**
   * 从文件头解析全部完整帧并交付。
   *
   * @param sink - 会话头与事件回调。
   */
  readAll(sink: SessionLogSink): void {
    const buffer = readFileSync(this.filePath);
    this.pending = Buffer.alloc(0);
    this.header = undefined;
    const { frames } = scanZstdFrames(buffer);
    for (const frame of frames) this.consumeFrame(buffer.subarray(frame.start, frame.end), sink);
    this.offsetBytes = frames[frames.length - 1]?.end ?? 0;
  }

  /**
   * 读取自上次消费以来新追加的完整帧并交付；末尾残帧留给下一次。
   *
   * @param sink - 会话头与事件回调。
   */
  poll(sink: SessionLogSink): void {
    const stat = statSync(this.filePath);
    if (stat.size < this.offsetBytes) {
      this.offsetBytes = 0;
      this.pending = Buffer.alloc(0);
      this.header = undefined;
    }
    if (stat.size === this.offsetBytes) return;
    const length = stat.size - this.offsetBytes;
    const buffer = Buffer.alloc(length);
    const fd = openSync(this.filePath, 'r');
    let bytesRead: number;
    try {
      bytesRead = readSync(fd, buffer, 0, length, this.offsetBytes);
    } finally {
      closeSync(fd);
    }
    if (bytesRead === 0) return;
    const available = buffer.subarray(0, bytesRead);
    const { frames } = scanZstdFrames(available);
    let consumed = 0;
    for (const frame of frames) {
      this.consumeFrame(available.subarray(frame.start, frame.end), sink);
      consumed = frame.end;
    }
    this.offsetBytes += consumed;
  }

  private consumeFrame(frame: Buffer, sink: SessionLogSink): void {
    const plaintext = decompressZstdFrame(frame);
    this.pending = this.pending.length === 0 ? plaintext : Buffer.concat([this.pending, plaintext]);
    let newline = this.pending.indexOf(NEWLINE);
    while (newline >= 0) {
      const line = this.pending.subarray(0, newline).toString('utf8');
      this.pending = this.pending.subarray(newline + 1);
      if (line.trim() !== '') this.handleLine(line, sink);
      newline = this.pending.indexOf(NEWLINE);
    }
  }

  private handleLine(line: string, sink: SessionLogSink): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch (error) {
      throw new Error('会话日志行不是合法 JSON', { cause: error });
    }
    if (!isRecord(parsed) || typeof parsed.type !== 'string') {
      throw new Error('会话日志行缺少 type');
    }
    if (parsed.type === 'session') {
      this.header = parsed as SessionHeader;
      sink.onHeader?.(parsed as SessionHeader);
      return;
    }
    sink.onEvent?.(parsed as SessionEvent);
  }
}
