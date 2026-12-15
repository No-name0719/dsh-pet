/**
 * 桌面状态 IPC 契约测试：真实加载 main/ipc.js，验证同步读取与保存只认发送窗口对应的宠物。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

interface IpcEvent {
  sender: unknown;
  returnValue?: unknown;
}

type Handler = (event: IpcEvent, ...args: unknown[]) => void;

interface RegisterIpcDeps {
  ipcMain: { on: (channel: string, fn: Handler) => void; handle: (channel: string, fn: Handler) => void };
  petWindows: { state: { windows: Map<string, { isDestroyed(): boolean; webContents: unknown }> } };
  shell: object;
  openTarget: string;
  petRoute: string;
  areaSelect?: object;
  notify?: object;
  petState: { get(petId: string): unknown; save(petId: string, state: unknown): void };
}

/** 用假 electron 加载真实 IPC 注册模块，返回 registerIpc。 */
function loadRegisterIpc(): (deps: RegisterIpcDeps) => void {
  const loader = Module as unknown as { _load: (request: unknown, ...rest: unknown[]) => unknown };
  const originalLoad = loader._load;
  const fakeElectron = {
    BrowserWindow: { fromWebContents: (): null => null },
    desktopCapturer: {},
    screen: {},
  };
  loader._load = function patched(this: unknown, request: unknown, ...rest: unknown[]) {
    if (request === 'electron') return fakeElectron;
    return originalLoad.call(this, request, ...rest);
  };
  try {
    return (require('../../runtime/electron-helper/main/ipc.js') as { registerIpc: (deps: RegisterIpcDeps) => void })
      .registerIpc;
  } finally {
    loader._load = originalLoad;
  }
}

test('pet:state-load / save 只读写本窗口对应的宠物，非法发送方与错配 petId 一律忽略', () => {
  const registerIpc = loadRegisterIpc();
  const handlers = new Map<string, Handler>();
  const ipcMain = {
    on: (channel: string, fn: Handler): void => {
      handlers.set(channel, fn);
    },
    handle: (): void => undefined,
  };
  const senderMain = { id: 'main-sender' };
  const senderOther = { id: 'other-sender' };
  const windows = new Map<string, { isDestroyed(): boolean; webContents: unknown }>([
    ['main', { isDestroyed: () => false, webContents: senderMain }],
    ['other', { isDestroyed: () => false, webContents: senderOther }],
  ]);
  const state: Record<string, unknown> = {
    main: { activity: { mode: 'fixed' } },
  };
  const saved: Array<{ petId: string; state: unknown }> = [];
  const petState = {
    get: (petId: string): unknown => state[petId] ?? null,
    save: (petId: string, next: unknown): void => {
      saved.push({ petId, state: next });
    },
  };
  registerIpc({
    ipcMain,
    petWindows: { state: { windows } },
    shell: {},
    openTarget: 'web',
    petRoute: '/dsh-pet-7340',
    petState,
  });

  const load = handlers.get('pet:state-load');
  const save = handlers.get('pet:state-save');
  assert.ok(load, '必须注册 pet:state-load');
  assert.ok(save, '必须注册 pet:state-save');

  const ownLoad: IpcEvent = { sender: senderMain };
  load(ownLoad, 'main');
  assert.deepEqual(ownLoad.returnValue, { activity: { mode: 'fixed' } }, '同步读取应返回本宠状态');

  const wrongPet: IpcEvent = { sender: senderMain };
  load(wrongPet, 'other');
  assert.equal(wrongPet.returnValue, null, '不能借 petId 读别的宠物');

  const foreignSender: IpcEvent = { sender: {} };
  load(foreignSender, 'main');
  assert.equal(foreignSender.returnValue, null, '非宠物窗口发送方不返回值');

  save({ sender: senderMain }, 'main', { position: { x: 1, y: 2 } });
  assert.deepEqual(saved, [{ petId: 'main', state: { position: { x: 1, y: 2 } } }]);

  save({ sender: senderMain }, 'other', { activity: { mode: 'fixed' } });
  save({ sender: senderOther }, 'main', { activity: { mode: 'fixed' } });
  save({ sender: {} }, 'main', { activity: { mode: 'fixed' } });
  assert.equal(saved.length, 1, '错配 petId 或非宠物窗口的写入必须丢弃');
});
