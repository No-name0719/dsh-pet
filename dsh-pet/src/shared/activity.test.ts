/** 活动范围边界的单测：区域是否装得下宠物、身体贴边边界、退化区域（比宠物还小）的夹取。 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { activityBounds, areaFitsPet, clampBoxToBounds } from './activity.ts';

/** 一定的宠物宽度：视频高按 16:9 由 size 推出。 */
const SIZE = 400;
/** 左右透明边：与桌面端的 HIT_BOX 同量级（约 0.31×size）。 */
const SIDE = 124;

describe('areaFitsPet —— 区域至少装得下一整只宠物', () => {
  test('恰好等于宠物宽高视为可装下（贴边不动也算一种合法范围）', () => {
    assert.equal(areaFitsPet({ x: 0, y: 0, width: SIZE, height: (SIZE * 9) / 16 }, SIZE), true);
  });

  test('宽或高差一像素都装不下', () => {
    assert.equal(areaFitsPet({ x: 0, y: 0, width: SIZE - 1, height: (SIZE * 9) / 16 }, SIZE), false);
    assert.equal(areaFitsPet({ x: 0, y: 0, width: SIZE, height: (SIZE * 9) / 16 - 1 }, SIZE), false);
  });

  test('高度按 16:9 视频算，不按含脚底垫的整高算', () => {
    // 视频高 = 225；整高会含 bottomPad（约 +18.75），用整高判定会把 226~243 的窄条误判成装得下
    assert.equal(areaFitsPet({ x: 0, y: 0, width: SIZE, height: 225 }, SIZE), true);
    assert.equal(areaFitsPet({ x: 0, y: 0, width: SIZE, height: 224 }, SIZE), false);
  });
});

describe('activityBounds —— 身体贴边的允许范围', () => {
  test('左右让出透明边：身体贴住区域边缘时盒子仍有一截在区域内', () => {
    const b = activityBounds({ x: 100, y: 50, width: 800, height: 600 }, SIZE, SIDE);
    // 盒子到 minX 时身体左缘 = minX + sideAllow = 区域左缘
    assert.equal(b.minX + SIDE, 100);
    // 盒子到 maxX 时身体右缘 = maxX + size - sideAllow = 区域右缘
    assert.equal(b.maxX + SIZE - SIDE, 900);
    // 垂直方向不留透明边：盒子顶对齐区域顶，底按视频高贴区域底
    assert.equal(b.minY, 50);
    assert.equal(b.maxY + (SIZE * 9) / 16, 650);
  });

  test('区域原点不在 (0,0) 时全部边界跟着平移', () => {
    const a = activityBounds({ x: 0, y: 0, width: 800, height: 600 }, SIZE, SIDE);
    const b = activityBounds({ x: 320, y: -80, width: 800, height: 600 }, SIZE, SIDE);
    assert.deepEqual(b, { minX: a.minX + 320, minY: a.minY - 80, maxX: a.maxX + 320, maxY: a.maxY - 80 });
  });
});

describe('clampBoxToBounds —— 包围盒夹进允许范围', () => {
  const bounds = activityBounds({ x: 100, y: 50, width: 800, height: 600 }, SIZE, SIDE);

  test('范围内的位置原样返回', () => {
    assert.deepEqual(clampBoxToBounds(300, 200, bounds), { x: 300, y: 200 });
  });

  test('越界分别贴住四条边', () => {
    assert.deepEqual(clampBoxToBounds(-1000, 200, bounds), { x: bounds.minX, y: 200 });
    assert.deepEqual(clampBoxToBounds(9999, 200, bounds), { x: bounds.maxX, y: 200 });
    assert.deepEqual(clampBoxToBounds(300, -1000, bounds), { x: 300, y: bounds.minY });
    assert.deepEqual(clampBoxToBounds(300, 9999, bounds), { x: 300, y: bounds.maxY });
  });

  test('退化成负宽的区域（比宠物还小）贴住 min，不往负方向推', () => {
    const tiny = activityBounds({ x: 10, y: 10, width: 40, height: 40 }, SIZE, SIDE);
    assert.ok(tiny.maxX < tiny.minX, '前提：区域比宠物小');
    assert.deepEqual(clampBoxToBounds(9999, 9999, tiny), { x: tiny.minX, y: tiny.minY });
    assert.deepEqual(clampBoxToBounds(-9999, -9999, tiny), { x: tiny.minX, y: tiny.minY });
  });
});
