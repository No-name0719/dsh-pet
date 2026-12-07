/**
 * 框选层的 preload：只暴露两个动作（提交矩形 / 取消），不做坐标换算与判定。
 * 频道名必须与 main/ipc.js 逐字一致。
 * @module dsh-pet/runtime/electron-helper/area-select-preload
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('petAreaSelect', {
  /** 提交框选矩形（窗口局部 CSS 像素）；主进程补上窗口原点换算成屏幕坐标。 */
  finish(rect) {
    if (!rect) return;
    ipcRenderer.send('pet:area-select-done', {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    });
  },
  /** 取消本次框选（Esc / 右键 / 误触）。 */
  cancel() {
    ipcRenderer.send('pet:area-select-cancel');
  },
});
