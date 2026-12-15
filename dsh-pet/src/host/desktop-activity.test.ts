/**
 * 桌面端「限制活动区域」的接线测试：用替身全局加载 sprite/activity.js，钉住三件事——
 * 框选结果的屏幕 → 视口换算、装不下宠物时不生效、固定模式写的会话位置口径。
 *
 * 为什么不只测纯函数：换算比例与原点（toLocal / VIEW）来自桌面端的经典 script，
 * 写反了表现成「框这块、限制到另一块」，而那份脚本没有类型检查兜底。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { activityBounds, areaFitsPet, clampBoxToBounds } from '../shared/activity.ts';

const require = createRequire(import.meta.url);

/** 视口原点故意不为 0：两块屏并排时外接矩形从负 x 开始，能验证「减 VIEW 原点」这一步。 */
const VIEW = { x: -1920, y: 0, w: 3840, h: 1080 };

const globals = globalThis as unknown as Record<string, unknown>;
globals.PetSprite = function PetSprite() {};
globals.S = { activityBounds, areaFitsPet, clampBoxToBounds };
globals.VIEW = VIEW;
// scale = 1：屏幕坐标与视口坐标只差一个 VIEW 原点，断言才看得懂
globals.toLocal = (v: number): number => v;
globals.window = {};
require('../../runtime/electron-helper/sprite/activity.js');

/** 带活动范围方法的最小宠物替身。 */
interface FakeSprite {
  pet: { id: string };
  size: number;
  sideAllow: number;
  halfW: number;
  halfH: number;
  pos: { x: number; y: number };
  activity: { mode: string; rect: unknown } | null;
  customPos: { rx: number; ry: number } | null;
  calls: string[];
  saves: Array<{ position?: boolean } | undefined>;
  lastBounds: { x: number; y: number } | null;
  stopMove: () => void;
  stopThrow: () => void;
  sendBounds: (x: number, y: number) => void;
  showWhisper: (text: string) => void;
  persistState: (options?: { position?: boolean }) => void;
  activityBounds: () => { minX: number; minY: number; maxX: number; maxY: number } | null;
  applyActivityArea: (payload: unknown) => void;
  setActivityFixed: () => void;
  clearActivity: () => void;
}

/** 造一只 400 宽、落点 (100,100) 的宠物：尺寸与权限都取桌面端的真实量级。 */
function makeSprite(): FakeSprite {
  const Sprite = globals.PetSprite as new () => FakeSprite;
  const sprite = new Sprite();
  sprite.pet = { id: 'main' };
  sprite.size = 400;
  sprite.sideAllow = 124;
  sprite.halfW = 200;
  sprite.halfH = 112.5;
  sprite.pos = { x: 100, y: 100 };
  sprite.activity = null;
  sprite.customPos = null;
  sprite.calls = [];
  sprite.saves = [];
  sprite.lastBounds = null;
  sprite.stopMove = () => sprite.calls.push('stopMove');
  sprite.stopThrow = () => sprite.calls.push('stopThrow');
  sprite.sendBounds = (x, y) => {
    sprite.lastBounds = { x, y };
  };
  sprite.showWhisper = (text) => sprite.calls.push('say:' + text);
  sprite.persistState = (options) => {
    sprite.saves.push(options);
  };
  return sprite;
}

describe('applyActivityArea —— 框选结果的坐标换算与校验', () => {
  test('屏幕坐标减 VIEW 原点后存成视口坐标，并立刻把当前落点夹一次', () => {
    const sprite = makeSprite();
    sprite.applyActivityArea({ rect: { x: 0, y: 100, width: 800, height: 600 } });
    assert.deepEqual(sprite.activity, {
      mode: 'region',
      rect: { x: 1920, y: 100, width: 800, height: 600 },
    });
    assert.deepEqual(sprite.calls, ['stopThrow', 'stopMove', 'say:活动范围定好了']);
    assert.equal(sprite.saves.length, 1, '框选生效后必须保存活动限制');
    // 当前落点 (100,100) 在新区里：原样重发一次，交给 sendBounds 夹取
    assert.deepEqual(sprite.lastBounds, { x: 100, y: 100 });
    assert.deepEqual(sprite.activityBounds(), activityBounds({ x: 1920, y: 100, width: 800, height: 600 }, 400, 124));
  });

  test('装不下宠物（比宠物还窄）的区域不生效，只留一句提示', () => {
    const sprite = makeSprite();
    sprite.applyActivityArea({ rect: { x: 0, y: 0, width: 399, height: 600 } });
    assert.equal(sprite.activity, null);
    assert.deepEqual(sprite.calls, ['say:范围太小了，再圈大一点']);
    assert.equal(sprite.lastBounds, null);
    assert.equal(sprite.saves.length, 0, '装不下的区域不生效，也不应保存');
  });

  test('字段缺失 / 非有限值直接忽略，不改变现有状态', () => {
    const sprite = makeSprite();
    sprite.activity = { mode: 'fixed', rect: null };
    sprite.applyActivityArea({ rect: { x: 0, y: 0, width: Number.NaN, height: 600 } });
    sprite.applyActivityArea(null);
    assert.deepEqual(sprite.activity, { mode: 'fixed', rect: null });
    assert.deepEqual(sprite.calls, []);
    assert.equal(sprite.saves.length, 0);
  });
});

describe('setActivityFixed —— 固定当前位置', () => {
  test('只切模式、停漫游，并把当前落点写成会话位置（relayout 按它还原）', () => {
    const sprite = makeSprite();
    sprite.setActivityFixed();
    assert.deepEqual(sprite.activity, { mode: 'fixed', rect: null });
    assert.deepEqual(sprite.calls, ['stopMove', 'say:好，我就待在这儿']);
    assert.deepEqual(sprite.customPos, { rx: 300 / VIEW.w, ry: 212.5 / VIEW.h });
    assert.equal(sprite.saves.length, 1, '固定当前位置要保存');
    // 固定模式不是区域限制：没有包围盒边界，拖拽与抛掷照常
    assert.equal(sprite.activityBounds(), null);
  });

  test('取消限制：清空活动状态并立即保存；本来就没有限制时不保存', () => {
    const sprite = makeSprite();
    sprite.activity = { mode: 'fixed', rect: null };
    sprite.clearActivity();
    assert.equal(sprite.activity, null);
    assert.equal(sprite.saves.length, 1, '取消限制后要保存');
    sprite.clearActivity();
    assert.equal(sprite.saves.length, 1, '无限制时再点取消不重复写盘');
  });
});
