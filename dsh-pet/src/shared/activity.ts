/**
 * 活动范围限制：把「固定 / 矩形区域 / 不限」里的矩形翻译成宠物的移动边界。
 *
 * 只做纯计算，不碰 DOM 与窗口；坐标与调用方同一套（桌面端是视口 CSS 像素，网页端是页面视口）。
 * 桌面端所有位移都收口在 sendBounds，区域边界在这一层夹一次即可覆盖漫游 / 拖拽 / 抛掷 / 位置指令。
 * @module dsh-pet/src/shared/activity
 */
import { type Rect } from './types.ts';
import { throwBoundsIn, type ThrowBounds } from './physics/throw.ts';

/** 该矩形是否装得下一只 size 宽的宠物：宽不小于宠物宽、高不小于视频高（16:9）。 */
export const areaFitsPet = (rect: Rect, size: number): boolean => rect.width >= size && rect.height >= (size * 9) / 16;

/**
 * 区域限制下包围盒左上角的允许范围。
 *
 * 身体贴边语义与抛掷边界同源（左右各让出 sideAllow 的透明边）：身体贴住区域边缘时盒子仍留一点余量。
 *
 * @param rect - 活动区域（调用方坐标系）。
 * @param size - 宠物宽度。
 * @param sideAllow - 身体相对视频盒左右各留的透明边。
 * @returns 与 {@link throwBoundsIn} 同一套边界；区域比宠物小时 max < min，交给 {@link clampBoxToBounds} 贴住 min。
 */
export const activityBounds = (rect: Rect, size: number, sideAllow: number): ThrowBounds =>
  throwBoundsIn(rect, size, sideAllow);

/**
 * 把包围盒左上角夹进允许范围。
 *
 * max < min（区域比宠物还小）时贴住 min：与窗口落位的 clampAxis 同一口径，不把宠物推到负方向。
 *
 * @param x - 包围盒左上角 x。
 * @param y - 包围盒左上角 y。
 * @param bounds - {@link activityBounds} 的输出。
 * @returns 夹取后的左上角。
 */
export const clampBoxToBounds = (x: number, y: number, bounds: ThrowBounds): { x: number; y: number } => ({
  x: Math.min(Math.max(x, bounds.minX), Math.max(bounds.minX, bounds.maxX)),
  y: Math.min(Math.max(y, bounds.minY), Math.max(bounds.minY, bounds.maxY)),
});
