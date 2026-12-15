import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as zlib from 'node:zlib';

import { decompressZstdFrame, isZstdSupported, scanZstdFrames } from './zstd-frames.ts';

const HAS_ZSTD = isZstdSupported() && typeof (zlib as { zstdCompressSync?: unknown }).zstdCompressSync === 'function';

function frame(text: string): Buffer {
  const compress = (zlib as { zstdCompressSync?: (input: Buffer) => Buffer }).zstdCompressSync;
  if (typeof compress !== 'function') throw new Error('当前 Node 运行时不支持 zstd 测试夹具');
  return compress(Buffer.from(text, 'utf8'));
}

test('scanZstdFrames 识别拼接的多个帧并逐帧解压', { skip: !HAS_ZSTD }, () => {
  const first = frame('{"type":"session","id":"s1"}\n');
  const second = frame('{"type":"tool/call","seq":1}\n');
  const buffer = Buffer.concat([first, second]);

  const scan = scanZstdFrames(buffer);
  assert.equal(scan.frames.length, 2);
  assert.equal(scan.tornStart, undefined);
  assert.equal(scan.frames[0]?.start, 0);
  assert.equal(scan.frames[0]?.end, first.length);
  assert.equal(scan.frames[1]?.start, first.length);
  assert.equal(scan.frames[1]?.end, buffer.length);
  assert.equal(
    decompressZstdFrame(buffer.subarray(scan.frames[0]!.start, scan.frames[0]!.end)).toString('utf8'),
    '{"type":"session","id":"s1"}\n',
  );
  assert.equal(
    decompressZstdFrame(buffer.subarray(scan.frames[1]!.start, scan.frames[1]!.end)).toString('utf8'),
    '{"type":"tool/call","seq":1}\n',
  );
});

test('scanZstdFrames 遇到末尾残帧只交付完整帧并给出 tornStart', { skip: !HAS_ZSTD }, () => {
  const first = frame('{"type":"session","id":"s1"}\n');
  const second = frame(
    `{"type":"todo/write","seq":1,"data":{"todos":[{"status":"in_progress","content":"${'x'.repeat(100)}"}]}}\n`,
  );
  const truncated = Buffer.concat([first, second.subarray(0, second.length - 2)]);

  const scan = scanZstdFrames(truncated);
  assert.equal(scan.frames.length, 1);
  assert.equal(scan.frames[0]?.end, first.length);
  assert.equal(scan.tornStart, first.length);
});

test('scanZstdFrames 遇到非法魔数显式抛错', () => {
  assert.throws(() => scanZstdFrames(Buffer.from('not-zstd')), /invalid frame magic/);
});
