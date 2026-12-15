/**
 * 独立模式系统通知转换的契约测试（runtime/electron-helper/main/notify.js）。
 *
 * 渲染端负责帧到文案，主进程只负责把标题/正文/图标交给 Electron Notification；
 * 这里钉住长度兜底、图标降级与不支持平台时的静默失败。
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, test } from 'node:test';

interface NotifierModule {
  createNotifier(deps: {
    Notification?: unknown;
    nativeImage?: unknown;
    log?: (...args: unknown[]) => void;
  }): (payload: unknown) => boolean;
}

const { createNotifier } = createRequire(import.meta.url)(
  '../../runtime/electron-helper/main/notify.js',
) as NotifierModule;

describe('桌面系统通知转换', () => {
  test('标题与正文去空白，图标 data URL 转成 nativeImage 后一起交给 Notification', () => {
    const shown: Array<Record<string, unknown>> = [];
    const iconUrls: string[] = [];
    const icon = { isEmpty: () => false };

    class FakeNotification {
      static isSupported(): boolean {
        return true;
      }

      private readonly options: Record<string, unknown>;

      constructor(options: Record<string, unknown>) {
        this.options = options;
      }

      show(): void {
        shown.push(this.options);
      }
    }

    const notify = createNotifier({
      Notification: FakeNotification,
      nativeImage: {
        createFromDataURL: (url: string) => {
          iconUrls.push(url);
          return icon;
        },
      },
    });

    assert.equal(notify({ title: ' 完成 ', body: ' 内容 ', iconDataUrl: 'data:image/png;base64,AAA' }), true);
    assert.deepEqual(shown, [{ title: '完成', body: '内容', icon }]);
    assert.deepEqual(iconUrls, ['data:image/png;base64,AAA']);
  });

  test('无标题、平台不支持或图标损坏都不抛错：图标损坏时降级为无图标通知', () => {
    const shown: Array<Record<string, unknown>> = [];
    let constructed = 0;

    class UnsupportedNotification {
      static isSupported(): boolean {
        return false;
      }

      constructor() {
        constructed += 1;
      }

      show(): void {}
    }

    const unsupported = createNotifier({ Notification: UnsupportedNotification });
    assert.equal(unsupported({ title: '完成' }), false);
    assert.equal(constructed, 0);

    class FakeNotification {
      static isSupported(): boolean {
        return true;
      }

      private readonly options: Record<string, unknown>;

      constructor(options: Record<string, unknown>) {
        this.options = options;
      }

      show(): void {
        shown.push(this.options);
      }
    }

    const notify = createNotifier({
      Notification: FakeNotification,
      nativeImage: {
        createFromDataURL: () => {
          throw new Error('坏图标');
        },
      },
    });
    assert.equal(notify({ title: 'ok', iconDataUrl: 'data:image/png;base64,AAA' }), true);
    assert.deepEqual(shown, [{ title: 'ok' }]);
    assert.equal(notify({ title: '   ' }), false);
    assert.equal(notify(null), false);
    assert.equal(createNotifier({ Notification: undefined })({ title: 'x' }), false);
  });
});
