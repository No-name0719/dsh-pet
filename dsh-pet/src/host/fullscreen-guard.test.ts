/**
 * 全屏应用点击让位：纯判定与 Windows 探测子进程管理的测试。
 *
 * 判定只决定是否让位（改点击穿透），不隐藏窗口；用真实样本形状覆盖多屏、壳层窗口与系统全屏
 * 状态。探测子进程用替身 spawn 驱动，不启动真实 PowerShell。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

type Rect = { left: number; top: number; right: number; bottom: number };
type ProbeWindow = Rect & {
  pid: number;
  visible: boolean;
  iconic: boolean;
  zoomed: boolean;
  shell: boolean;
};
type ProbeSample = { state: number; window: ProbeWindow | null; monitor: Rect | null };
type Coverage = null | { global: true } | { global: false; rect: Rect };
type GuardModule = {
  FULLSCREEN_TOLERANCE_PX: number;
  fullscreenCoverage: (sample: unknown, selfPid?: number) => Coverage;
  fullscreenBlocksPoint: (sample: unknown, point: { x: number; y: number }, selfPid?: number) => boolean;
};
const guard = require('../../runtime/electron-helper/fullscreen-guard.js') as GuardModule;

type SpawnOptions = {
  windowsHide?: boolean;
  stdio?: unknown;
  env?: Record<string, string | undefined>;
};
type FakeChild = EventEmitter & {
  stdout: EventEmitter;
  stderr: EventEmitter;
  killed: boolean;
  kill(): void;
  line(text: string): void;
};
type Watch = { start(): void; stop(): void; isBlocked(point: { x: number; y: number }): boolean };
type WatchOptions = {
  parentPid?: number;
  platform?: string;
  spawnImpl?: (command: string, args: string[], options: SpawnOptions) => FakeChild;
  now?: () => number;
  scriptPath?: string;
  powershellPath?: string;
};
type WatchModule = {
  SAMPLE_STALE_MS: number;
  createWindowsFullscreenWatch: (options?: WatchOptions) => Watch;
};
const watchModule = require('../../runtime/electron-helper/win-fullscreen-watch.js') as WatchModule;

const primary: Rect = { left: 0, top: 0, right: 1920, bottom: 1080 };
const secondary: Rect = { left: 1920, top: 0, right: 3840, bottom: 1080 };
const SELF_PID = 777;

/** 造一份前台窗口样本，默认覆盖整个主屏。 */
function windowOf(rect: Rect, overrides: Partial<ProbeWindow> = {}): ProbeWindow {
  return { ...rect, pid: 4242, visible: true, iconic: false, zoomed: false, shell: false, ...overrides };
}

/** 造一份探测样本，默认是普通桌面状态。 */
function sampleOf(overrides: Partial<ProbeSample> = {}): ProbeSample {
  return { state: 5, window: windowOf(primary), monitor: primary, ...overrides };
}

describe('fullscreenBlocksPoint', () => {
  test('无边框全屏窗口覆盖所在显示器：该屏宠物让位，另一块屏不受影响', () => {
    const sample = sampleOf();
    assert.equal(guard.fullscreenBlocksPoint(sample, { x: 960, y: 540 }, SELF_PID), true);
    assert.equal(guard.fullscreenBlocksPoint(sample, { x: 2500, y: 540 }, SELF_PID), false);
    assert.deepEqual(guard.fullscreenCoverage(sample, SELF_PID), { global: false, rect: primary });
  });

  test('全屏窗口在副屏时只让副屏宠物让位', () => {
    const sample = sampleOf({ window: windowOf(secondary), monitor: secondary });
    assert.equal(guard.fullscreenBlocksPoint(sample, { x: 2500, y: 540 }, SELF_PID), true);
    assert.equal(guard.fullscreenBlocksPoint(sample, { x: 960, y: 540 }, SELF_PID), false);
  });

  test('普通前台窗口不触发', () => {
    const sample = sampleOf({ window: windowOf({ left: 100, top: 100, right: 900, bottom: 700 }) });
    assert.equal(guard.fullscreenBlocksPoint(sample, { x: 300, y: 300 }, SELF_PID), false);
    assert.equal(guard.fullscreenCoverage(sample, SELF_PID), null);
  });

  test('最大化、最小化、不可见、壳层桌面与桌宠自身窗口都不算全屏', () => {
    const cases: Array<[string, Partial<ProbeWindow>]> = [
      ['zoomed', { zoomed: true }],
      ['iconic', { iconic: true }],
      ['invisible', { visible: false }],
      ['shell', { shell: true }],
      ['self', { pid: SELF_PID }],
    ];
    for (const [name, overrides] of cases) {
      const sample = sampleOf({ window: windowOf(primary, overrides) });
      assert.equal(guard.fullscreenBlocksPoint(sample, { x: 100, y: 100 }, SELF_PID), false, name);
    }
  });

  test('系统报告全屏/演示（2/3/4）但拿不到窗口几何时全局让位', () => {
    for (const state of [2, 3, 4]) {
      const sample = sampleOf({ state, window: null, monitor: null });
      assert.equal(guard.fullscreenBlocksPoint(sample, { x: 100, y: 100 }, SELF_PID), true, 'state=' + state);
      assert.equal(guard.fullscreenBlocksPoint(sample, { x: 2500, y: 100 }, SELF_PID), true, 'state=' + state);
      assert.deepEqual(guard.fullscreenCoverage(sample, SELF_PID), { global: true });
    }
  });

  test('系统报告全屏但前台是最大化窗口：窗口几何优先，不触发全局让位', () => {
    for (const state of [2, 3, 4]) {
      const sample = sampleOf({ state, window: windowOf(primary, { zoomed: true }) });
      assert.equal(guard.fullscreenBlocksPoint(sample, { x: 100, y: 100 }, SELF_PID), false, 'state=' + state);
      assert.deepEqual(guard.fullscreenCoverage(sample, SELF_PID), null);
    }
  });

  test('系统报告全屏但前台是普通窗口或桌宠自身窗口：不触发全局让位', () => {
    const normal = sampleOf({
      state: 2,
      window: windowOf({ left: 100, top: 100, right: 900, bottom: 700 }),
    });
    assert.equal(guard.fullscreenBlocksPoint(normal, { x: 300, y: 300 }, SELF_PID), false);
    assert.deepEqual(guard.fullscreenCoverage(normal, SELF_PID), null);

    const self = sampleOf({ state: 2, window: windowOf(primary, { pid: SELF_PID }) });
    assert.equal(guard.fullscreenBlocksPoint(self, { x: 100, y: 100 }, SELF_PID), false);
    assert.deepEqual(guard.fullscreenCoverage(self, SELF_PID), null);
  });

  test('普通通知状态（1/5/6/7）不触发系统级让位', () => {
    for (const state of [1, 5, 6, 7]) {
      const sample = sampleOf({
        state,
        window: windowOf({ left: 100, top: 100, right: 900, bottom: 700 }),
        monitor: primary,
      });
      assert.equal(guard.fullscreenBlocksPoint(sample, { x: 300, y: 300 }, SELF_PID), false, 'state=' + state);
    }
  });

  test('系统全屏状态与无边框窗口同时满足时仍按显示器让位，不扩散到其它屏', () => {
    const sample = sampleOf({ state: 2 });
    assert.deepEqual(guard.fullscreenCoverage(sample, SELF_PID), { global: false, rect: primary });
    assert.equal(guard.fullscreenBlocksPoint(sample, { x: 2500, y: 540 }, SELF_PID), false);
  });

  test('覆盖容差：差 2px 仍算覆盖，差 3px 不算', () => {
    const near = sampleOf({ window: windowOf({ left: 2, top: 2, right: 1918, bottom: 1078 }) });
    assert.equal(guard.fullscreenCoverage(near, SELF_PID)?.global, false);
    const far = sampleOf({ window: windowOf({ left: 3, top: 0, right: 1920, bottom: 1080 }) });
    assert.equal(guard.fullscreenCoverage(far, SELF_PID), null);
    assert.equal(guard.FULLSCREEN_TOLERANCE_PX, 2);
  });

  test('样本或点为非法值时按未全屏处理', () => {
    assert.equal(guard.fullscreenBlocksPoint(null, { x: 0, y: 0 }, SELF_PID), false);
    assert.equal(guard.fullscreenBlocksPoint(sampleOf(), { x: Number.NaN, y: 0 }, SELF_PID), false);
    assert.equal(guard.fullscreenBlocksPoint({ state: 5 }, { x: 0, y: 0 }, SELF_PID), false);
  });
});

/** 替身子进程：stdout 按行发射，kill 只记录调用。 */
function createFakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = false;
  child.kill = () => {
    child.killed = true;
  };
  child.line = (text: string) => {
    child.stdout.emit('data', Buffer.from(text));
  };
  return child;
}

/** 造一个可注入时钟与 spawn 的提供者，并记下每次创建的调用。 */
function createWatchHarness() {
  const children: FakeChild[] = [];
  const calls: Array<{ command: string; args: string[]; options: SpawnOptions }> = [];
  let clock = 1000;
  const watch = watchModule.createWindowsFullscreenWatch({
    parentPid: 4321,
    platform: 'win32',
    now: () => clock,
    powershellPath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    spawnImpl: (command, args, options) => {
      calls.push({ command, args, options });
      const child = createFakeChild();
      children.push(child);
      return child;
    },
  });
  return {
    watch,
    calls,
    children,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe('createWindowsFullscreenWatch', () => {
  test('start 拉起隐藏的 PowerShell 并注入父进程 pid；重复 start 不重复拉起', () => {
    const harness = createWatchHarness();
    try {
      harness.watch.start();
      harness.watch.start();
      assert.equal(harness.calls.length, 1);
      const call = harness.calls[0]!;
      assert.equal(call.options.windowsHide, true);
      assert.equal(call.options.env?.DSH_PET_FULLSCREEN_PARENT_PID, '4321');
      const index = call.args.indexOf('-EncodedCommand');
      assert.ok(index >= 0, '必须经 -EncodedCommand 传脚本');
      const script = Buffer.from(call.args[index + 1]!, 'base64').toString('utf16le');
      assert.match(script, /SHQueryUserNotificationState/);
      assert.match(script, /DSH_PET_FULLSCREEN_PARENT_PID/);
      assert.equal(harness.children.length, 1);
    } finally {
      harness.watch.stop();
    }
  });

  test('样本按行生效：跨 chunk 的 JSON 能拼起来；切回普通窗口后恢复', () => {
    const harness = createWatchHarness();
    try {
      harness.watch.start();
      const child = harness.children[0]!;
      assert.equal(harness.watch.isBlocked({ x: 100, y: 100 }), false, '首个样本前按未全屏处理');
      const line = JSON.stringify(sampleOf());
      child.line(line.slice(0, 10));
      assert.equal(harness.watch.isBlocked({ x: 100, y: 100 }), false, '不完整的行不得生效');
      child.line(line.slice(10) + '\n');
      assert.equal(harness.watch.isBlocked({ x: 100, y: 100 }), true);
      assert.equal(harness.watch.isBlocked({ x: 2500, y: 100 }), false, '另一块屏上的宠物不受影响');
      const normal = JSON.stringify(sampleOf({ window: windowOf({ left: 100, top: 100, right: 900, bottom: 700 }) }));
      child.line(normal + '\n');
      assert.equal(harness.watch.isBlocked({ x: 100, y: 100 }), false);
      child.line('not json\n');
      assert.equal(harness.watch.isBlocked({ x: 100, y: 100 }), false);
    } finally {
      harness.watch.stop();
    }
  });

  test('样本过期或子进程退出后按未全屏处理', () => {
    const harness = createWatchHarness();
    try {
      harness.watch.start();
      const child = harness.children[0]!;
      child.line(JSON.stringify(sampleOf()) + '\n');
      assert.equal(harness.watch.isBlocked({ x: 100, y: 100 }), true);
      harness.advance(watchModule.SAMPLE_STALE_MS + 1);
      assert.equal(harness.watch.isBlocked({ x: 100, y: 100 }), false, '样本过期不得永久挡住宠物');
      child.line(JSON.stringify(sampleOf()) + '\n');
      assert.equal(harness.watch.isBlocked({ x: 100, y: 100 }), true, '新样本应恢复判定');
      child.emit('close', 0);
      assert.equal(harness.watch.isBlocked({ x: 100, y: 100 }), false, '子进程退出后必须降级');
    } finally {
      harness.watch.stop();
    }
  });

  test('stop 终止子进程并让后续 start 失效', () => {
    const harness = createWatchHarness();
    harness.watch.start();
    const child = harness.children[0]!;
    child.line(JSON.stringify(sampleOf()) + '\n');
    harness.watch.stop();
    assert.equal(child.killed, true);
    assert.equal(harness.watch.isBlocked({ x: 100, y: 100 }), false);
    harness.watch.start();
    assert.equal(harness.calls.length, 1);
  });

  test('非 Windows 平台不启动子进程', () => {
    let spawnCount = 0;
    const watch = watchModule.createWindowsFullscreenWatch({
      platform: 'linux',
      now: () => 0,
      spawnImpl: () => {
        spawnCount += 1;
        return createFakeChild();
      },
    });
    watch.start();
    assert.equal(spawnCount, 0);
    assert.equal(watch.isBlocked({ x: 0, y: 0 }), false);
    watch.stop();
  });
});
