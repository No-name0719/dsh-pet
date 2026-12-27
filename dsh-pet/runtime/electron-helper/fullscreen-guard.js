/**
 * 全屏应用期间点击让位的纯判定（不 require electron，可被 node:test 直接加载）。
 * 样本由 win-fullscreen-watch 的 PowerShell 探测子进程产出：系统通知状态 + 前台窗口与显示器矩形。
 * 只决定是否让位，不隐藏窗口、不改动画与气泡；坐标一律物理像素。
 * @module dsh-pet/runtime/electron-helper/fullscreen-guard
 */

'use strict';

/** SHQueryUserNotificationState 中表示全屏/演示占用的返回值：BUSY / D3D 全屏 / 演示模式 */
const FULLSCREEN_NOTIFICATION_STATES = new Set([2, 3, 4]);

/** 窗口矩形覆盖显示器的容差（像素）：GetWindowRect 与显示器原点可能差几个像素 */
const FULLSCREEN_TOLERANCE_PX = 2;

/** 矩形字段是否都是有限数。 */
function isRect(value) {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    ['left', 'top', 'right', 'bottom'].every((key) => Number.isFinite(value[key]))
  );
}

/** outer 是否覆盖 inner（允许容差）。 */
function coversRect(outer, inner) {
  return (
    outer.left <= inner.left + FULLSCREEN_TOLERANCE_PX &&
    outer.top <= inner.top + FULLSCREEN_TOLERANCE_PX &&
    outer.right >= inner.right - FULLSCREEN_TOLERANCE_PX &&
    outer.bottom >= inner.bottom - FULLSCREEN_TOLERANCE_PX
  );
}

/** 前台窗口是否可参与全屏判定；壳层桌面、最小化/最大化窗口与桌宠自身窗口都不算。 */
function isFullscreenWindow(window, selfPid) {
  if (!isRect(window)) return false;
  if (window.shell === true || window.zoomed === true || window.iconic === true) return false;
  if (window.visible === false) return false;
  return !(Number.isFinite(selfPid) && selfPid > 0 && window.pid === selfPid);
}

/**
 * 当前全屏应用占用的区域。
 *
 * 前台窗口覆盖自己所在显示器时只返回该窗口矩形（多屏时另一块屏不受影响）；系统报告全屏但拿不到
 * 可用窗口几何（演示模式等）时返回 global，所有宠物一起让位。
 *
 * @param sample - 探测样本 `{ state, window, monitor }`。
 * @param selfPid - 桌宠 helper 的进程 id；它自己的全屏框选层不算别的应用。
 * @returns `{ global: false, rect }`、`{ global: true }`，没有全屏占用时为 null。
 */
function fullscreenCoverage(sample, selfPid) {
  if (!sample || typeof sample !== 'object') return null;
  const monitor = isRect(sample.monitor) ? sample.monitor : null;
  const window = sample.window;
  if (monitor && isFullscreenWindow(window, selfPid) && coversRect(window, monitor)) {
    return {
      global: false,
      rect: { left: window.left, top: window.top, right: window.right, bottom: window.bottom },
    };
  }
  if (FULLSCREEN_NOTIFICATION_STATES.has(sample.state)) return { global: true };
  return null;
}

/**
 * 宠物身体中心点这一拍是否必须让位给全屏应用。
 *
 * @param sample - 探测样本。
 * @param point - 宠物身体命中区中心（屏幕物理像素）。
 * @param selfPid - 桌宠 helper 的进程 id。
 * @returns 必须穿透时为 true。
 */
function fullscreenBlocksPoint(sample, point, selfPid) {
  const coverage = fullscreenCoverage(sample, selfPid);
  if (!coverage) return false;
  if (coverage.global) return true;
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return false;
  const rect = coverage.rect;
  return point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;
}

module.exports = {
  FULLSCREEN_NOTIFICATION_STATES,
  FULLSCREEN_TOLERANCE_PX,
  fullscreenCoverage,
  fullscreenBlocksPoint,
};
