'use strict';
/**
 * 框选层页面脚本：按下拖出矩形，松手提交；单击 / Esc / 右键取消。
 *
 * 只负责画框与采集窗口局部坐标，不做换算与尺寸判定：坐标换算在主进程，够不够装下宠物在渲染端。
 * @module dsh-pet/runtime/electron-helper/area-select-page
 */

const box = document.getElementById('box');
const hint = document.getElementById('hint');

// 界面尺寸跟着宠物窗口的页面缩放走（主进程按 petScale 注入）：125% 的屏上提示条才不会缩一圈。
// 只影响观感，坐标一律是 CSS 像素，换算不受它影响。
const uiScale = Number(new URLSearchParams(location.search).get('scale')) || 1;
document.documentElement.style.setProperty('--ui-scale', String(uiScale));

/** 当前按下的起点（窗口局部坐标）；null = 没在拖。 */
let start = null;

/** 两点归一成一个矩形（宽高恒非负）。 */
function normalize(a, b) {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}

/** 把矩形画到选框上。 */
function draw(rect) {
  box.style.left = rect.x + 'px';
  box.style.top = rect.y + 'px';
  box.style.width = rect.width + 'px';
  box.style.height = rect.height + 'px';
  box.classList.add('on');
}

/** 取消：只发意图，收场由主进程统一做（窗口销毁也只能有一处）。 */
function cancel() {
  if (!window.petAreaSelect) return;
  window.petAreaSelect.cancel();
}

window.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) {
    cancel(); // 右键 / 中键：当取消
    return;
  }
  start = { x: e.clientX, y: e.clientY };
  draw({ x: e.clientX, y: e.clientY, width: 0, height: 0 });
  hint.textContent = '松开鼠标完成框选 · 按 Esc 取消';
  try {
    document.body.setPointerCapture(e.pointerId);
  } catch {
    /* 拿不到指针捕获就按普通拖动处理 */
  }
});

window.addEventListener('pointermove', (e) => {
  if (!start) return;
  draw(normalize(start, { x: e.clientX, y: e.clientY }));
});

window.addEventListener('pointerup', (e) => {
  if (!start) return;
  const rect = normalize(start, { x: e.clientX, y: e.clientY });
  start = null;
  // 单击 / 极短拖动也提交，由主进程按最短边长当误触取消（尺寸口径只在主进程一处）
  if (window.petAreaSelect) window.petAreaSelect.finish(rect);
});

window.addEventListener('pointercancel', () => {
  start = null;
  cancel();
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') cancel();
});

window.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  cancel();
});
