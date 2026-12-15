'use strict';
/**
 * 独立模式的系统通知：把渲染端解析好的标题、正文与图标交给 Electron Notification。
 *
 * 不负责通知帧的解析、开关与去重（在渲染端）；只接受主进程校验过的窗口 IPC 载荷。
 * @module dsh-pet/runtime/electron-helper/main/notify
 */
const MAX_TITLE_LENGTH = 200;
const MAX_BODY_LENGTH = 500;
const MAX_ICON_DATA_URL_LENGTH = 256 * 1024;

/**
 * 创建系统通知发送器。
 *
 * @param options.Notification - Electron Notification 类。
 * @param options.nativeImage - Electron nativeImage。
 * @param options.log - 失败日志出口；缺省用 console.error。
 * @returns 接收 `{ title, body, iconDataUrl }` 的发送函数；不支持的平台或载荷无标题时返回 false。
 */
function createNotifier({ Notification, nativeImage, log }) {
  const report = typeof log === 'function' ? log : (...args) => console.error(...args);

  return function notify(payload) {
    if (typeof Notification !== 'function') return false;
    try {
      if (typeof Notification.isSupported === 'function' && !Notification.isSupported()) return false;
      const title = payload && typeof payload.title === 'string' ? payload.title.trim().slice(0, MAX_TITLE_LENGTH) : '';
      if (!title) return false;
      const body = payload && typeof payload.body === 'string' ? payload.body.trim().slice(0, MAX_BODY_LENGTH) : '';
      let icon;
      const iconDataUrl =
        payload && typeof payload.iconDataUrl === 'string' && payload.iconDataUrl.length <= MAX_ICON_DATA_URL_LENGTH
          ? payload.iconDataUrl
          : '';
      if (iconDataUrl.startsWith('data:image/') && nativeImage && typeof nativeImage.createFromDataURL === 'function') {
        try {
          const image = nativeImage.createFromDataURL(iconDataUrl);
          if (image && typeof image.isEmpty === 'function' && !image.isEmpty()) icon = image;
        } catch {
          /* 图标坏了只降级为无图标通知，不该让通知整体失败 */
        }
      }
      const options = { title, ...(body ? { body } : {}), ...(icon ? { icon } : {}) };
      const notification = new Notification(options);
      notification.show();
      return true;
    } catch (error) {
      report('[dsh-pet-desktop-helper] 系统通知失败:', error);
      return false;
    }
  };
}

module.exports = { createNotifier };
