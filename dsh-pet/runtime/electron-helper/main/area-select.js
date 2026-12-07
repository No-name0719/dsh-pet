'use strict';
/**
 * 「选择活动范围」的全屏框选层：临时开一个覆盖全部显示器外接矩形的透明窗口，
 * 让用户拖出矩形，把屏幕坐标回传给发起请求的宠物窗口。
 *
 * 只负责窗口生命周期与一层坐标换算（窗口局部 → 屏幕）；矩形够不够装下宠物由渲染端按宠物尺寸现判，
 * 主进程手里没有尺寸的权威值。取消、误触与发起方先消失都回 `{ cancelled: true }`，调用方据此静默。
 * @module dsh-pet/runtime/electron-helper/main/area-select
 */
const path = require('node:path');

/** 拖动短于这个边长按误触处理（CSS px）：单击不该选中一个 0×0 的区域。 */
const MIN_DRAG_PX = 24;

/**
 * 造框选层能力。
 *
 * @param deps.BrowserWindow - Electron BrowserWindow 构造器。
 * @param deps.screen - Electron screen（逐屏几何）。
 * @param deps.buildDeskGeometry - desktop-geometry.js 的纯函数（屏幕列表 → 几何）。
 * @param deps.helperDir - runtime/electron-helper 的绝对目录（页面与 preload 都在里面）。
 * @param deps.topmostLevel - 平台对应的置顶层级（与宠物窗口同一档）。
 * @param deps.scale - 渲染端的页面缩放（与宠物窗口同一个 petScale）：只用于把提示条与边框放大到
 *   与用户桌面一致的观感，不影响坐标换算。
 */
function createAreaSelect({ BrowserWindow, screen, buildDeskGeometry, helperDir, topmostLevel, scale = 1 }) {
  /** 当前框选会话；null = 没开。 */
  let session = null;

  /** 收场：把结果发回发起方，摘掉监听并销毁框选层（幂等）。 */
  function settle(payload) {
    const s = session;
    if (!s) return;
    session = null;
    s.cleanup();
    const sender = s.requester;
    if (sender && !sender.isDestroyed()) sender.send('pet:activity-area', payload);
    try {
      s.win.destroy();
    } catch (error) {
      console.error('[dsh-pet-desktop-helper] area-select destroy failed:', String(error && error.message));
    }
  }

  /**
   * 打开框选层。
   *
   * @param requester - 发起请求的宠物窗口 webContents：结果只回给它。
   */
  function begin(requester) {
    if (!requester || requester.isDestroyed()) return;
    // 已经开着：把焦点叫回去，不叠第二个全屏层（叠了会分不清结果该回哪一次）
    if (session) {
      try {
        session.win.focus();
      } catch {
        /* 窗口正被销毁：忽略 */
      }
      return;
    }
    const geo = buildDeskGeometry(screen.getAllDisplays(), screen.getPrimaryDisplay().id, process.platform);
    const hull = geo.hull;
    const win = new BrowserWindow({
      x: hull.x,
      y: hull.y,
      width: hull.width,
      height: hull.height,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      hasShadow: false,
      enableLargerThanScreen: true,
      focusable: true,
      useContentSize: true,
      // Windows 同宠物窗口：tool 窗口不带任务栏按钮，框选层不该在任务栏留一格
      ...(process.platform === 'win32' ? { type: 'toolbar' } : {}),
      webPreferences: {
        preload: path.join(helperDir, 'area-select-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        spellcheck: false,
      },
    });
    win.setAlwaysOnTop(true, topmostLevel(process.platform));
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.webContents.on('context-menu', (event) => event.preventDefault());

    const onClosed = () => {
      // 没走 settle 就被关掉（系统关闭 / 页面崩溃）：按取消回给发起方
      if (session && session.win === win) settle({ cancelled: true, reason: 'closed' });
    };
    const onRequesterGone = () => settle({ cancelled: true, reason: 'requester-gone' });
    win.on('closed', onClosed);
    requester.once('destroyed', onRequesterGone);
    const cleanup = () => {
      win.removeListener('closed', onClosed);
      if (!requester.isDestroyed()) requester.removeListener('destroyed', onRequesterGone);
    };
    session = { win, requester, cleanup };

    win.loadFile(path.join(helperDir, 'area-select.html'), { query: { scale: String(scale) } }).catch((error) => {
      console.error('[dsh-pet-desktop-helper] area-select page load failed:', error);
      settle({ cancelled: true, reason: 'load-failed' });
    });
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      win.show();
      win.focus();
      // 与宠物窗口同为置顶层：显式再钉一次同档位，新窗口才会落在置顶带最上面（moveTop 的 HWND_TOP 不落带）
      win.setAlwaysOnTop(true, topmostLevel(process.platform));
    });
    // 兜底显示：与宠物窗口同一条规矩，极端情况下 ready-to-show 可能不触发
    win.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        if (!win.isDestroyed() && !win.isVisible()) {
          win.show();
          win.focus();
        }
      }, 400);
    });
  }

  /**
   * 框选层报回一个矩形：换到屏幕坐标后交给发起方。
   *
   * @param sender - 发来消息的 webContents（必须就是当前框选层）。
   * @param rect - 窗口局部坐标下的矩形（CSS px）。
   */
  function finish(sender, rect) {
    const s = session;
    if (!s || sender !== s.win.webContents || !rect || typeof rect !== 'object') return;
    const width = Number(rect.width);
    const height = Number(rect.height);
    const x = Number(rect.x);
    const y = Number(rect.y);
    if (![x, y, width, height].every(Number.isFinite)) return;
    if (width < MIN_DRAG_PX || height < MIN_DRAG_PX) {
      settle({ cancelled: true, reason: 'too-small' });
      return;
    }
    // 内容区原点就是全屏层的屏幕原点：局部坐标加回去就是屏幕坐标（与宠物窗口上报同一套单位）。
    // 先夹进内容区：拖动时指针捕获会把坐标带到窗口之外（任务栏条带等），区域不该伸到那里去。
    const bounds = s.win.getContentBounds();
    const left = Math.min(Math.max(x, 0), bounds.width);
    const top = Math.min(Math.max(y, 0), bounds.height);
    const right = Math.min(Math.max(x + width, 0), bounds.width);
    const bottom = Math.min(Math.max(y + height, 0), bounds.height);
    if (right - left < MIN_DRAG_PX || bottom - top < MIN_DRAG_PX) {
      settle({ cancelled: true, reason: 'too-small' });
      return;
    }
    settle({
      rect: {
        x: Math.round(bounds.x + left),
        y: Math.round(bounds.y + top),
        width: Math.round(right - left),
        height: Math.round(bottom - top),
      },
    });
  }

  /**
   * 框选层请求取消。
   *
   * @param sender - 发来消息的 webContents（必须就是当前框选层）。
   */
  function cancel(sender) {
    const s = session;
    if (!s || sender !== s.win.webContents) return;
    settle({ cancelled: true, reason: 'user' });
  }

  /** 退出 / 重建窗口前强制收场（不打扰发起方：窗口正被换掉）。 */
  function dispose() {
    const s = session;
    if (!s) return;
    session = null;
    s.cleanup();
    try {
      s.win.destroy();
    } catch {
      /* 已经在销毁中：忽略 */
    }
  }

  return { begin, finish, cancel, dispose };
}

module.exports = { createAreaSelect, MIN_DRAG_PX };
