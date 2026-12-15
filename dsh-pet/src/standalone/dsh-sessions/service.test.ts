import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as zlib from 'node:zlib';

import type { StandaloneLogger } from '../context.ts';
import { type SessionEvent } from './session-log.ts';
import { createDshSessionWatch, type DshSessionWatchDeps } from './service.ts';
import { isZstdSupported } from './zstd-frames.ts';

const HAS_ZSTD = isZstdSupported() && typeof (zlib as { zstdCompressSync?: unknown }).zstdCompressSync === 'function';
const silent: StandaloneLogger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

function frame(text: string): Buffer {
  const compress = (zlib as { zstdCompressSync?: (input: Buffer) => Buffer }).zstdCompressSync;
  if (typeof compress !== 'function') throw new Error('当前 Node 运行时不支持 zstd 测试夹具');
  return compress(Buffer.from(text, 'utf8'));
}

function eventFrame(event: Record<string, unknown>): Buffer {
  return frame(`${JSON.stringify(event)}\n`);
}

function sessionPath(home: string, sessionId: string): string {
  const dir = join(home, 'sessions', 'workspace', sessionId);
  mkdirSync(dir, { recursive: true });
  return join(dir, 'session.v4.jsonl.zstd');
}

function writeLog(
  file: string,
  sessionId: string,
  events: Record<string, unknown>[],
  extraHeader: Record<string, unknown> = {},
): void {
  const frames = [
    frame(`${JSON.stringify({ type: 'session', version: 4, id: sessionId, ...extraHeader })}\n`),
    ...events.map(eventFrame),
  ];
  writeFileSync(file, Buffer.concat(frames));
}

interface RecordedEvent {
  readonly name: string;
  readonly session: unknown;
  readonly event: unknown;
}

function createWatch(
  home: string,
  now: () => number,
  overrides: Partial<DshSessionWatchDeps> = {},
): { watch: ReturnType<typeof createDshSessionWatch>; emitted: RecordedEvent[] } {
  const emitted: RecordedEvent[] = [];
  const watch = createDshSessionWatch({
    emit: (name, ...args) => {
      emitted.push({ name, session: args[0], event: args[1] });
    },
    home,
    logger: silent,
    now,
    pollIntervalMs: 0,
    discoveryIntervalMs: 0,
    baselineWindowMs: 60_000,
    ...overrides,
  });
  return { watch, emitted };
}

function eventTypes(emitted: RecordedEvent[]): string[] {
  return emitted.map((entry) => (entry.event as SessionEvent).type);
}

function lastOf<T>(items: T[]): T | undefined {
  return items.length > 0 ? items[items.length - 1] : undefined;
}

test('baseline 只回放当前未结束的 turn，不重放旧历史', { skip: !HAS_ZSTD }, () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-pet-dsh-sessions-'));
  const nowMs = Date.now();
  const file = sessionPath(home, 'session-open');
  writeLog(file, 'session-open', [
    { type: 'turn/start', seq: 1, time: nowMs - 5000, data: {} },
    { type: 'turn/end', seq: 2, time: nowMs - 4000, data: { reason: { kind: 'completed' } } },
    { type: 'turn/start', seq: 3, time: nowMs - 3000, data: {} },
    { type: 'user/message', seq: 4, time: nowMs - 2500, data: { source: { kind: 'user' } } },
    { type: 'tool/call', seq: 5, time: nowMs - 2000, data: { callId: 'c1', name: 'read' } },
  ]);
  const { watch, emitted } = createWatch(home, () => nowMs);
  try {
    watch.baselineNow();
    assert.deepEqual(eventTypes(emitted), ['turn/start', 'user/message', 'tool/call']);
    const firstSession = emitted[0]?.session as { id?: string; header?: { id?: string } };
    assert.equal(firstSession.id, 'session-open');
    assert.equal(firstSession.header?.id, 'session-open');
    assert.equal(watch.status().openTurns, 1);
  } finally {
    watch.stop();
    rmSync(home, { recursive: true, force: true });
  }
});

test('poll 只交付新追加的事件', { skip: !HAS_ZSTD }, () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-pet-dsh-sessions-'));
  const nowMs = Date.now();
  const file = sessionPath(home, 'session-live');
  writeLog(file, 'session-live', [
    { type: 'turn/start', seq: 1, time: nowMs - 2000, data: {} },
    { type: 'user/message', seq: 2, time: nowMs - 1500, data: { source: { kind: 'user' } } },
  ]);
  const { watch, emitted } = createWatch(home, () => nowMs);
  try {
    watch.baselineNow();
    appendFileSync(file, eventFrame({ type: 'tool/call', seq: 3, time: nowMs, data: { callId: 'c1', name: 'read' } }));
    watch.pollNow();
    assert.deepEqual(eventTypes(emitted), ['turn/start', 'user/message', 'tool/call']);
  } finally {
    watch.stop();
    rmSync(home, { recursive: true, force: true });
  }
});

test('旧的未结束会话启动时不回放，首次追加后再补读取', { skip: !HAS_ZSTD }, () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-pet-dsh-sessions-'));
  const nowMs = Date.now();
  const file = sessionPath(home, 'session-old');
  writeLog(file, 'session-old', [
    { type: 'turn/start', seq: 1, time: nowMs - 120_000, data: {} },
    { type: 'tool/call', seq: 2, time: nowMs - 110_000, data: { callId: 'old', name: 'read' } },
  ]);
  const old = new Date(nowMs - 120_000);
  utimesSync(file, old, old);
  const { watch, emitted } = createWatch(home, () => nowMs);
  try {
    watch.baselineNow();
    assert.equal(emitted.length, 0);
    assert.equal(watch.status().sessionCount, 1);
    appendFileSync(file, eventFrame({ type: 'tool/result', seq: 3, time: nowMs, data: { callId: 'old' } }));
    watch.pollNow();
    assert.deepEqual(eventTypes(emitted), ['tool/result']);
    const session = emitted[0]?.session as { id?: string };
    assert.equal(session.id, 'session-old', '首次追加时必须从文件头补出会话 id');
  } finally {
    watch.stop();
    rmSync(home, { recursive: true, force: true });
  }
});

test('多会话 baseline 按时间排序，运行中新建的会话按实时事件接入', { skip: !HAS_ZSTD }, () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-pet-dsh-sessions-'));
  const nowMs = Date.now();
  const fileA = sessionPath(home, 'session-a');
  const fileB = sessionPath(home, 'session-b');
  writeLog(fileA, 'session-a', [
    { type: 'turn/start', seq: 1, time: nowMs - 3000, data: {} },
    { type: 'tool/result', seq: 2, time: nowMs - 1000, data: {} },
  ]);
  writeLog(fileB, 'session-b', [
    { type: 'turn/start', seq: 1, time: nowMs - 2000, data: {} },
    { type: 'tool/call', seq: 2, time: nowMs - 1500, data: { callId: 'c2', name: 'read' } },
  ]);
  const { watch, emitted } = createWatch(home, () => nowMs);
  try {
    watch.baselineNow();
    assert.deepEqual(
      emitted.map((entry) => [(entry.session as { id?: string }).id, (entry.event as SessionEvent).type]),
      [
        ['session-a', 'turn/start'],
        ['session-b', 'turn/start'],
        ['session-b', 'tool/call'],
        ['session-a', 'tool/result'],
      ],
    );

    const fileC = sessionPath(home, 'session-c');
    writeLog(fileC, 'session-c', [
      { type: 'turn/start', seq: 1, time: nowMs, data: {} },
      { type: 'tool/result', seq: 2, time: nowMs, data: {} },
    ]);
    const future = new Date(nowMs + 5000);
    utimesSync(fileC, future, future);
    watch.pollNow();
    assert.deepEqual(eventTypes(emitted).slice(-2), ['turn/start', 'tool/result']);
  } finally {
    watch.stop();
    rmSync(home, { recursive: true, force: true });
  }
});

test('超过 staleTurnMs 且没有活跃后台任务时清掉残留会话', { skip: !HAS_ZSTD }, () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-pet-dsh-sessions-'));
  let nowMs = Date.now();
  const file = sessionPath(home, 'session-stale');
  writeLog(file, 'session-stale', [
    { type: 'turn/start', seq: 1, time: nowMs, data: {} },
    { type: 'tool/call', seq: 2, time: nowMs, data: { callId: 'c1', name: 'pwsh' } },
  ]);
  const { watch, emitted } = createWatch(home, () => nowMs, { staleTurnMs: 1000 });
  try {
    watch.baselineNow();
    watch.pollNow();
    assert.deepEqual(eventTypes(emitted), ['turn/start', 'tool/call']);
    nowMs += 2000;
    watch.pollNow();
    const last = lastOf(emitted)?.event as SessionEvent | undefined;
    assert.equal(last?.type, 'turn/end');
    assert.equal((last?.data?.reason as { kind?: string } | undefined)?.kind, 'aborted');
  } finally {
    watch.stop();
    rmSync(home, { recursive: true, force: true });
  }
});

test('有活跃后台任务时不按空闲超时清理，任务结算后才清', { skip: !HAS_ZSTD }, () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-pet-dsh-sessions-'));
  let nowMs = Date.now();
  const file = sessionPath(home, 'session-job');
  writeLog(file, 'session-job', [
    { type: 'turn/start', seq: 1, time: nowMs, data: {} },
    { type: 'tool/call', seq: 2, time: nowMs, data: { callId: 'c1', name: 'pwsh' } },
    { type: 'job/registered', seq: 3, time: nowMs, data: { jobId: 'job-1' } },
  ]);
  const { watch, emitted } = createWatch(home, () => nowMs, { staleTurnMs: 1000 });
  try {
    watch.baselineNow();
    nowMs += 2000;
    watch.pollNow();
    assert.deepEqual(eventTypes(emitted), ['turn/start', 'tool/call', 'job/registered']);

    appendFileSync(file, eventFrame({ type: 'job/settled', seq: 4, time: nowMs, data: { jobId: 'job-1' } }));
    watch.pollNow();
    assert.deepEqual(eventTypes(emitted), ['turn/start', 'tool/call', 'job/registered', 'job/settled']);
    nowMs += 2000;
    watch.pollNow();
    assert.equal(lastOf(eventTypes(emitted)), 'turn/end');
  } finally {
    watch.stop();
    rmSync(home, { recursive: true, force: true });
  }
});

test('会话日志被删除时清掉该会话的工作状态', { skip: !HAS_ZSTD }, () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-pet-dsh-sessions-'));
  const nowMs = Date.now();
  const file = sessionPath(home, 'session-removed');
  writeLog(file, 'session-removed', [{ type: 'turn/start', seq: 1, time: nowMs, data: {} }]);
  const { watch, emitted } = createWatch(home, () => nowMs);
  try {
    watch.baselineNow();
    unlinkSync(file);
    watch.pollNow();
    assert.equal(watch.status().sessionCount, 0);
    assert.equal(lastOf(eventTypes(emitted)), 'turn/end');
    assert.equal(
      ((lastOf(emitted)?.event as SessionEvent | undefined)?.data?.reason as { kind?: string } | undefined)?.kind,
      'aborted',
    );
  } finally {
    watch.stop();
    rmSync(home, { recursive: true, force: true });
  }
});
