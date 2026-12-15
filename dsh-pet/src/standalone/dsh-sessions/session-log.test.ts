import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as zlib from 'node:zlib';

import { SessionLogTail, type SessionEvent, type SessionHeader } from './session-log.ts';
import { isZstdSupported } from './zstd-frames.ts';

const HAS_ZSTD = isZstdSupported() && typeof (zlib as { zstdCompressSync?: unknown }).zstdCompressSync === 'function';

function frame(text: string): Buffer {
  const compress = (zlib as { zstdCompressSync?: (input: Buffer) => Buffer }).zstdCompressSync;
  if (typeof compress !== 'function') throw new Error('当前 Node 运行时不支持 zstd 测试夹具');
  return compress(Buffer.from(text, 'utf8'));
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'dsh-pet-session-log-'));
}

test('readAll 跨越帧边界拼回完整 JSONL 行', { skip: !HAS_ZSTD }, () => {
  const dir = tempDir();
  try {
    const file = join(dir, 'session.v4.jsonl.zstd');
    const event = JSON.stringify({ type: 'tool/call', seq: 1, data: { name: 'read' } });
    const splitAt = Math.floor(event.length / 2);
    writeFileSync(
      file,
      Buffer.concat([
        frame('{"type":"session","version":4,"id":"session-a"}\n'),
        frame(event.slice(0, splitAt)),
        frame(event.slice(splitAt) + '\n'),
      ]),
    );
    const headers: SessionHeader[] = [];
    const events: SessionEvent[] = [];
    new SessionLogTail(file).readAll({
      onHeader: (header) => headers.push(header),
      onEvent: (event) => events.push(event),
    });
    assert.equal(headers[0]?.id, 'session-a');
    assert.equal(events.length, 1);
    assert.equal(events[0]?.type, 'tool/call');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('poll 只消费新追加的完整帧，末尾残帧等下一次补齐', { skip: !HAS_ZSTD }, () => {
  const dir = tempDir();
  try {
    const file = join(dir, 'session.v4.jsonl.zstd');
    writeFileSync(
      file,
      Buffer.concat([frame('{"type":"session","id":"s1"}\n'), frame('{"type":"turn/start","seq":1}\n')]),
    );
    const tail = new SessionLogTail(file);
    const events: SessionEvent[] = [];
    const sink = { onEvent: (event: SessionEvent) => events.push(event) };
    tail.readAll(sink);
    assert.deepEqual(
      events.map((event) => event.type),
      ['turn/start'],
    );

    appendFileSync(file, frame('{"type":"tool/call","seq":2}\n'));
    tail.poll(sink);
    assert.deepEqual(
      events.map((event) => event.type),
      ['turn/start', 'tool/call'],
    );

    const third = frame('{"type":"tool/result","seq":3}\n');
    const cut = Math.floor(third.length / 2);
    appendFileSync(file, third.subarray(0, cut));
    tail.poll(sink);
    assert.equal(events.length, 2, '残帧不得被交付');
    appendFileSync(file, third.subarray(cut));
    tail.poll(sink);
    assert.deepEqual(
      events.map((event) => event.type),
      ['turn/start', 'tool/call', 'tool/result'],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('skipToEnd 后用 ensureHeader 补头，poll 只交付之后的追加事件', { skip: !HAS_ZSTD }, () => {
  const dir = tempDir();
  try {
    const file = join(dir, 'session.v4.jsonl.zstd');
    writeFileSync(
      file,
      Buffer.concat([frame('{"type":"session","id":"s-old"}\n'), frame('{"type":"turn/end","seq":1}\n')]),
    );
    const tail = new SessionLogTail(file);
    tail.skipToEnd();
    assert.equal(tail.ensureHeader()?.id, 's-old');
    const events: SessionEvent[] = [];
    appendFileSync(file, frame('{"type":"turn/start","seq":2}\n'));
    tail.poll({ onEvent: (event) => events.push(event) });
    assert.deepEqual(
      events.map((event) => event.type),
      ['turn/start'],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
