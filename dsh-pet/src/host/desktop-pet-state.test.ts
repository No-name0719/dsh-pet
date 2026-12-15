/**
 * 桌面端会话状态恢复/序列化接线测试：用替身全局加载 activity.js 与 state.js，
 * 钉住保存位置与活动区域的坐标口径、配置指纹失效、拔屏/区域不可用时的清理行为。
 */
import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { activityBounds, areaFitsPet, clampBoxToBounds } from '../shared/activity.ts';
import { rectAtPoint } from '../shared/displays.ts';

const require = createRequire(import.meta.url);

const VIEW = { x: 0, y: 0, w: 1920, h: 1080 };
const AREAS = [{ x: 0, y: 0, width: 1920, height: 1040 }];

const globals = globalThis as unknown as Record<string, unknown>;
globals.PetSprite = function PetSprite() {};
globals.S = { activityBounds, areaFitsPet, clampBoxToBounds, rectAtPoint };
globals.VIEW = VIEW;
globals.AREAS = AREAS;
globals.toLocal = (value: number): number => value;
globals.toScreen = (value: number): number => value;

interface SaveCall {
  petId: string;
  state: Record<string, unknown>;
}
const saves: SaveCall[] = [];
globals.window = {
  petBridge: {
    savePetState(petId: string, state: Record<string, unknown>): void {
      saves.push({ petId, state });
    },
  },
};

require('../../runtime/electron-helper/sprite/activity.js');
require('../../runtime/electron-helper/sprite/state.js');

type Rect = { x: number; y: number; width: number; height: number };
type ActivityState = { mode: 'fixed'; rect: null } | { mode: 'region'; rect: Rect } | null;

interface FakeSprite {
  pet: { id: string; position: { corner: string; marginX: number; marginY: number } };
  size: number;
  halfW: number;
  halfH: number;
  pos: { x: number; y: number };
  customPos: { rx: number; ry: number } | null;
  activity: ActivityState;
  stateNeedsCleanup: boolean;
  restoreState(saved: unknown): void;
  stateSnapshot(): Record<string, unknown>;
  persistState(options?: { position?: boolean }): void;
  flushRestoreCleanup(): void;
  activityRectFromScreen(raw: unknown): Rect | null;
}

/** 造一只 400 宽、落点 (100,100) 的最小宠物替身。 */
function makeSprite(): FakeSprite {
  const Sprite = globals.PetSprite as new () => FakeSprite;
  const sprite = new Sprite();
  sprite.pet = { id: 'main', position: { corner: 'top-right', marginX: 24, marginY: 100 } };
  sprite.size = 400;
  sprite.halfW = 200;
  sprite.halfH = 112.5;
  sprite.pos = { x: 100, y: 100 };
  sprite.customPos = null;
  sprite.activity = null;
  sprite.stateNeedsCleanup = false;
  return sprite;
}

/** 临时收集 console.warn，断言失败时也能看出原因。 */
function withWarnings<T>(run: () => T): { value: T; warnings: string[] } {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]): void => {
    warnings.push(args.map(String).join(' '));
  };
  try {
    return { value: run(), warnings };
  } finally {
    console.warn = original;
  }
}

beforeEach(() => {
  saves.length = 0;
});

describe('restoreState —— 启动恢复', () => {
  test('配置指纹一致时恢复保存位置与固定模式，不触发清理写回', () => {
    const sprite = makeSprite();
    sprite.restoreState({
      position: { x: 1000, y: 500 },
      positionConfig: 'top-right:24:100',
      activity: { mode: 'fixed' },
    });
    assert.deepEqual(sprite.customPos, { rx: 1000 / VIEW.w, ry: 500 / VIEW.h });
    assert.deepEqual(sprite.activity, { mode: 'fixed', rect: null });
    assert.equal(sprite.stateNeedsCleanup, false);
  });

  test('配置指纹不一致时丢弃位置但保留活动限制，并写回清理后的状态', () => {
    const sprite = makeSprite();
    const { warnings } = withWarnings(() =>
      sprite.restoreState({
        position: { x: 1000, y: 500 },
        positionConfig: 'bottom-left:0:0',
        activity: { mode: 'fixed' },
      }),
    );
    assert.equal(sprite.customPos, null);
    assert.deepEqual(sprite.activity, { mode: 'fixed', rect: null });
    assert.equal(sprite.stateNeedsCleanup, true);
    assert.ok(
      warnings.some((message) => message.includes('忽略不可用的保存位置')),
      '丢弃位置应留可定位日志',
    );

    sprite.flushRestoreCleanup();
    assert.equal(saves.length, 1);
    assert.equal(saves[0]?.petId, 'main');
    assert.equal('position' in (saves[0]?.state ?? {}), false, '清理时不能再把配置角落当自定义位置写回');
    assert.equal('positionConfig' in (saves[0]?.state ?? {}), false);
    assert.deepEqual(saves[0]?.state.activity, { mode: 'fixed' });

    sprite.flushRestoreCleanup();
    assert.equal(saves.length, 1, '清理标记只能用一次');
  });

  test('保存位置已不在任何当前显示器上时丢弃', () => {
    const sprite = makeSprite();
    withWarnings(() => sprite.restoreState({ position: { x: 5000, y: 500 }, positionConfig: 'top-right:24:100' }));
    assert.equal(sprite.customPos, null);
    assert.equal(sprite.stateNeedsCleanup, true);
  });

  test('合法区域恢复为视口坐标；装不下宠物或中心不在显示器上的区域丢弃', () => {
    const good = makeSprite();
    good.restoreState({
      activity: { mode: 'region', rect: { x: 100, y: 100, width: 800, height: 600 } },
    });
    assert.deepEqual(good.activity, { mode: 'region', rect: { x: 100, y: 100, width: 800, height: 600 } });
    assert.equal(good.stateNeedsCleanup, false);

    const tooSmall = makeSprite();
    withWarnings(() =>
      tooSmall.restoreState({
        activity: { mode: 'region', rect: { x: 100, y: 100, width: 399, height: 600 } },
      }),
    );
    assert.equal(tooSmall.activity, null);
    assert.equal(tooSmall.stateNeedsCleanup, true);

    const offscreen = makeSprite();
    withWarnings(() =>
      offscreen.restoreState({
        activity: { mode: 'region', rect: { x: 2000, y: 100, width: 800, height: 600 } },
      }),
    );
    assert.equal(offscreen.activity, null);
    assert.equal(offscreen.stateNeedsCleanup, true);
  });
});

describe('stateSnapshot / persistState —— 写回格式', () => {
  test('快照保存身体中心屏幕坐标、配置指纹与区域屏幕矩形；去掉位置时只留活动限制', () => {
    const sprite = makeSprite();
    sprite.activity = { mode: 'region', rect: { x: 100, y: 100, width: 800, height: 600 } };
    const snapshot = sprite.stateSnapshot();
    assert.deepEqual(snapshot, {
      position: { x: 300, y: 212.5 },
      positionConfig: 'top-right:24:100',
      activity: { mode: 'region', rect: { x: 100, y: 100, width: 800, height: 600 } },
    });

    sprite.persistState();
    assert.deepEqual(saves[0], { petId: 'main', state: snapshot });

    sprite.persistState({ position: false });
    assert.deepEqual(saves[1], {
      petId: 'main',
      state: { activity: { mode: 'region', rect: { x: 100, y: 100, width: 800, height: 600 } } },
    });
  });

  test('缩放系数不为 1 时，保存与恢复走同一套 toScreen/toLocal 换算', () => {
    const previousScreen = globals.toScreen as (value: number) => number;
    const previousLocal = globals.toLocal as (value: number) => number;
    globals.toScreen = (value: number): number => value * 2;
    globals.toLocal = (value: number): number => value / 2;
    try {
      const sprite = makeSprite();
      sprite.activity = { mode: 'region', rect: { x: 100, y: 100, width: 800, height: 600 } };
      const snapshot = sprite.stateSnapshot();
      assert.deepEqual(snapshot.position, { x: 600, y: 425 });
      assert.deepEqual(snapshot.activity, {
        mode: 'region',
        rect: { x: 200, y: 200, width: 1600, height: 1200 },
      });

      const restored = makeSprite();
      restored.restoreState({
        position: snapshot.position,
        positionConfig: snapshot.positionConfig,
        activity: snapshot.activity,
      });
      assert.deepEqual(restored.customPos, { rx: 300 / VIEW.w, ry: 212.5 / VIEW.h });
      assert.deepEqual(restored.activity, { mode: 'region', rect: { x: 100, y: 100, width: 800, height: 600 } });
    } finally {
      globals.toScreen = previousScreen;
      globals.toLocal = previousLocal;
    }
  });
});
