/**
 * 桌面会话状态仓库测试：路径、输入校验、落盘、跨实例合并、损坏与写盘失败。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

interface Position {
  x: number;
  y: number;
}

type Activity = { mode: 'fixed' } | { mode: 'region'; rect: { x: number; y: number; width: number; height: number } };

interface PetState {
  position?: Position;
  positionConfig?: string;
  activity?: Activity;
}

interface Store {
  get(petId: string): PetState | null;
  save(petId: string, state: unknown): void;
  flush(): boolean;
}

interface PetStateModule {
  STATE_VERSION: number;
  createPetStateStore(options: {
    file: string;
    debounceMs?: number;
    logger?: { warn?: (...args: unknown[]) => void };
  }): Store;
  normalizePetState(raw: unknown): PetState | null;
  petStateFile(env?: NodeJS.ProcessEnv, home?: string): string;
}

const require = createRequire(import.meta.url);
const petState = require('../../runtime/electron-helper/main/pet-state.js') as PetStateModule;

const makeDir = (): string => mkdtempSync(join(tmpdir(), 'dsh-pet-state-'));
const quietLogger = { warn: (): void => undefined };

describe('petStateFile —— 状态文件路径', () => {
  test('独立模式设置了数据根时跟随 DSH_PET_DATA_DIR', () => {
    const dir = makeDir();
    try {
      const env = { DSH_PET_DATA_DIR: dir } as NodeJS.ProcessEnv;
      assert.equal(petState.petStateFile(env, join(dir, 'home')), join(dir, 'pet-state.json'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('没有数据根覆盖时落到 <DSH_HOME>/dsh-pet', () => {
    const dir = makeDir();
    try {
      const home = join(dir, 'home');
      assert.equal(petState.petStateFile({} as NodeJS.ProcessEnv, home), join(home, 'dsh-pet', 'pet-state.json'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('normalizePetState —— 输入收窄', () => {
  test('位置、配置指纹与活动区域都合法时保留并取两位小数', () => {
    assert.deepEqual(
      petState.normalizePetState({
        position: { x: 10.126, y: 20 },
        positionConfig: 'top-right:24:100',
        activity: { mode: 'region', rect: { x: 1, y: 2, width: 300, height: 400 } },
      }),
      {
        position: { x: 10.13, y: 20 },
        positionConfig: 'top-right:24:100',
        activity: { mode: 'region', rect: { x: 1, y: 2, width: 300, height: 400 } },
      },
    );
  });

  test('位置缺少配置指纹时丢弃位置，但不能连活动限制一起丢', () => {
    assert.equal(petState.normalizePetState({ position: { x: 1, y: 2 } }), null);
    assert.deepEqual(petState.normalizePetState({ position: { x: 1, y: 2 }, activity: { mode: 'fixed' } }), {
      activity: { mode: 'fixed' },
    });
  });

  test('非有限位置丢弃但保留固定模式；非正尺寸的区域整体判无效', () => {
    assert.deepEqual(petState.normalizePetState({ position: { x: Number.NaN, y: 1 }, activity: { mode: 'fixed' } }), {
      activity: { mode: 'fixed' },
    });
    assert.equal(
      petState.normalizePetState({ activity: { mode: 'region', rect: { x: 0, y: 0, width: 0, height: 500 } } }),
      null,
    );
    assert.equal(petState.normalizePetState({ activity: { mode: 'unknown' } }), null);
  });
});

describe('createPetStateStore —— 写入、读取与合并', () => {
  test('保存后 flush 写出文件，新实例能读回同一份状态', () => {
    const dir = makeDir();
    try {
      const file = join(dir, 'nested', 'pet-state.json');
      const store = petState.createPetStateStore({ file, debounceMs: 60_000, logger: quietLogger });
      assert.equal(store.get('main'), null, '文件不存在时按空状态处理');
      store.save('main', {
        position: { x: 100, y: 200 },
        positionConfig: 'top-right:24:100',
        activity: { mode: 'fixed' },
      });
      assert.deepEqual(store.get('main'), {
        position: { x: 100, y: 200 },
        positionConfig: 'top-right:24:100',
        activity: { mode: 'fixed' },
      });
      assert.equal(store.flush(), true);
      const raw = JSON.parse(readFileSync(file, 'utf8')) as { version: number; pets: Record<string, PetState> };
      assert.equal(raw.version, petState.STATE_VERSION);
      assert.deepEqual(raw.pets.main, store.get('main'));

      const reopened = petState.createPetStateStore({ file, logger: quietLogger });
      assert.deepEqual(reopened.get('main'), store.get('main'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('两个实例先后写入不同宠物时合并保留两条，删除只影响本条', () => {
    const dir = makeDir();
    try {
      const file = join(dir, 'pet-state.json');
      const first = petState.createPetStateStore({ file, logger: quietLogger });
      first.save('a', { position: { x: 1, y: 2 }, positionConfig: 'c:0:0' });
      assert.equal(first.flush(), true);

      const second = petState.createPetStateStore({ file, logger: quietLogger });
      second.save('b', { activity: { mode: 'fixed' } });
      assert.equal(second.flush(), true);

      const readPets = (): Record<string, PetState> =>
        (JSON.parse(readFileSync(file, 'utf8')) as { pets: Record<string, PetState> }).pets;
      assert.deepEqual(Object.keys(readPets()).sort(), ['a', 'b']);

      second.save('a', { activity: null });
      assert.equal(second.flush(), true);
      assert.deepEqual(Object.keys(readPets()), ['b']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('损坏的 JSON 按空状态启动并留警告，下一次写入能覆盖成合法文件', () => {
    const dir = makeDir();
    try {
      const file = join(dir, 'pet-state.json');
      writeFileSync(file, '{bad json', 'utf8');
      const warnings: string[] = [];
      const store = petState.createPetStateStore({
        file,
        debounceMs: 60_000,
        logger: { warn: (...args: unknown[]) => warnings.push(args.map(String).join(' ')) },
      });
      assert.equal(store.get('main'), null);
      assert.ok(
        warnings.some((message) => message.includes('JSON')),
        '损坏文件应留下可定位的警告',
      );
      store.save('main', { activity: { mode: 'fixed' } });
      assert.equal(store.flush(), true);
      const raw = JSON.parse(readFileSync(file, 'utf8')) as { pets: Record<string, PetState> };
      assert.deepEqual(raw.pets.main, { activity: { mode: 'fixed' } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('目录不可写时 flush 返回 false 且不抛错', () => {
    const dir = makeDir();
    try {
      const blocked = join(dir, 'blocked');
      writeFileSync(blocked, '', 'utf8');
      const store = petState.createPetStateStore({
        file: join(blocked, 'pet-state.json'),
        debounceMs: 60_000,
        logger: quietLogger,
      });
      store.save('main', { activity: { mode: 'fixed' } });
      assert.equal(store.flush(), false);
      assert.deepEqual(store.get('main'), { activity: { mode: 'fixed' } }, '写盘失败不影响内存状态');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
