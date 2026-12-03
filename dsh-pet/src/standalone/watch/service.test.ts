import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_WATCH_CONFIG, writeWatchConfig } from './config.ts';
import { createScreenWatch, type ScreenWatchDeps } from './service.ts';
import { type WatchPlan } from './types.ts';

const silent = { info() {}, warn() {}, error() {}, debug() {} };
const NOW = 1_700_000_000_000;

/** 让已排起的异步链跑完（mock 只接管 setTimeout，setImmediate 照旧）。 */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await new Promise<void>((done) => setImmediate(done));
};

/** 一个最小可用的生成条件：一只桌面宠物 + 一条文本流。 */
const plan = async (): Promise<WatchPlan> => ({
  pets: [{ id: 'main', display: 'desktop' }],
  llm: {
    stream: () =>
      (async function* generate() {
        yield { type: 'text', text: '在看代码' };
      })(),
  },
  selection: { provider: 'standalone', model: 'test-model' },
  systemOf: () => '你是桌宠',
});

/** 造一个临时家目录；enabled 决定落盘的开关。 */
function homeWith(enabled: boolean): string {
  const home = mkdtempSync(join(tmpdir(), 'pet-watch-svc-'));
  writeWatchConfig(home, { ...DEFAULT_WATCH_CONFIG, enable: enabled, intervalMinSec: 60, intervalMaxSec: 60 });
  return home;
}

test('关着的时候一拍都不排，也不抓屏', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const home = homeWith(false);
  let captures = 0;
  try {
    const watch = createScreenWatch({
      home,
      logger: silent,
      capture: async () => {
        captures += 1;
        return { mediaType: 'image/jpeg', data: 'AAAA', width: 10, height: 10 };
      },
      plan,
      say: async () => {},
      now: () => NOW,
      random: () => 0,
    });
    watch.start();
    assert.equal(watch.status().scheduled, false);
    mock.timers.tick(600_000);
    await settle();
    assert.equal(captures, 0);
  } finally {
    mock.timers.reset();
    rmSync(home, { recursive: true, force: true });
  }
});

test('开着时到点就抓屏、生成、投喂，并把结论写进状态', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const home = homeWith(true);
  const said: Array<[string, string]> = [];
  let side = 0;
  try {
    const watch = createScreenWatch({
      home,
      logger: silent,
      capture: async (maxSide) => {
        side = maxSide;
        return { mediaType: 'image/jpeg', data: 'AAAA', width: 20, height: 10 };
      },
      plan,
      say: async (petId, text) => {
        said.push([petId, text]);
      },
      now: () => NOW,
      random: () => 0,
    });
    watch.start();
    assert.equal(watch.status().scheduled, true);
    assert.equal(watch.status().nextAt, NOW + 60_000);
    mock.timers.tick(60_000);
    await settle();
    assert.deepEqual(said, [['main', '在看代码']]);
    assert.equal(side, DEFAULT_WATCH_CONFIG.maxSide, '抓屏按配置的长边要');
    const status = watch.status();
    assert.equal(status.lastText, '在看代码');
    assert.equal(status.lastPetId, 'main');
    assert.equal(status.lastAt, NOW);
    assert.equal(status.lastError, null);
    // 跑完自动排下一拍
    assert.equal(status.scheduled, true);
  } finally {
    mock.timers.reset();
    rmSync(home, { recursive: true, force: true });
  }
});

test('手动「立即看一次」不受开关门控；同一时刻只允许一次', async () => {
  let release: (() => void) | undefined;
  const home = homeWith(false);
  try {
    const watch = createScreenWatch({
      home,
      logger: silent,
      capture: async () => ({ mediaType: 'image/jpeg', data: 'AAAA', width: 20, height: 10 }),
      plan,
      say: () => new Promise<void>((resolve) => (release = resolve)),
      now: () => NOW,
      random: () => 0,
    });
    const first = watch.lookNow();
    await settle();
    const second = await watch.lookNow();
    assert.equal(second.ok, false);
    assert.equal(second.ok === false && second.reason, 'busy');
    release?.();
    const done = await first;
    assert.equal(done.ok, true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('抓屏失败与模型失败都只记进状态，不抛出', async () => {
  const home = homeWith(false);
  try {
    const broken = createScreenWatch({
      home,
      logger: silent,
      capture: async () => {
        throw new Error('没有可采集的屏幕');
      },
      plan,
      say: async () => {},
      now: () => NOW,
      random: () => 0,
    });
    const captureFailed = await broken.lookNow();
    assert.equal(captureFailed.ok, false);
    assert.equal(captureFailed.ok === false && captureFailed.reason, 'capture-failed');
    assert.match(broken.status().lastError ?? '', /没有可采集的屏幕/);

    const noModel = createScreenWatch({
      home,
      logger: silent,
      capture: async () => ({ mediaType: 'image/jpeg', data: 'AAAA', width: 1, height: 1 }),
      plan: async () => ({
        pets: [{ id: 'main', display: 'desktop' }],
        llm: plan2Stream(),
        selection: { provider: 'standalone', model: '' },
        systemOf: () => '',
      }),
      say: async () => {},
      now: () => NOW,
      random: () => 0,
    });
    const notReady = await noModel.lookNow();
    assert.equal(notReady.ok, false);
    assert.equal(notReady.ok === false && notReady.reason, 'not-ready');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

/** 一个立即结束的文本流：本用例只关心「模型没配好」这条分流。 */
function plan2Stream(): { stream(options: unknown): AsyncIterable<unknown> } {
  return {
    stream: () =>
      (async function* generate() {
        yield { type: 'text', text: '不该被调用' };
      })(),
  };
}

test('没有抓屏能力时如实报不支持，并允许保存配置', async () => {
  const home = homeWith(false);
  try {
    const deps: ScreenWatchDeps = {
      home,
      logger: silent,
      plan,
      say: async () => {},
      now: () => NOW,
      random: () => 0,
    };
    const watch = createScreenWatch(deps);
    watch.start();
    assert.equal(watch.status().supported, false);
    assert.equal(watch.status().scheduled, false);
    const result = await watch.lookNow();
    assert.equal(result.ok === false && result.reason, 'unsupported');
    const saved = watch.saveConfig({ enable: true, intervalMinSec: 120, intervalMaxSec: 300 });
    assert.equal(saved.enable, true);
    assert.equal(saved.intervalMaxSec, 300);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
