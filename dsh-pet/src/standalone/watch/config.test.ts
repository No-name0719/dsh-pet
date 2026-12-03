import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_WATCH_CONFIG,
  MAX_INTERVAL_SEC,
  MIN_INTERVAL_SEC,
  readWatchConfig,
  validateWatchConfig,
  writeWatchConfig,
} from './config.ts';

const freshHome = (): string => mkdtempSync(join(tmpdir(), 'pet-watch-'));

test('未配置时给出厂默认：关着、2–5 分钟、长边 1280', () => {
  const home = freshHome();
  try {
    assert.deepEqual(readWatchConfig(home), DEFAULT_WATCH_CONFIG);
    assert.equal(DEFAULT_WATCH_CONFIG.enable, false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('补丁只改提交的字段，其余从上一份继承', () => {
  const next = validateWatchConfig({ enable: true }, DEFAULT_WATCH_CONFIG);
  assert.equal(next.enable, true);
  assert.equal(next.intervalMinSec, DEFAULT_WATCH_CONFIG.intervalMinSec);
  assert.equal(next.intervalMaxSec, DEFAULT_WATCH_CONFIG.intervalMaxSec);
  assert.equal(next.maxSide, DEFAULT_WATCH_CONFIG.maxSide);
});

test('间隔填反时把上限抬到下限，而不是拒绝这次保存', () => {
  const next = validateWatchConfig({ intervalMinSec: 300, intervalMaxSec: 90 }, DEFAULT_WATCH_CONFIG);
  assert.equal(next.intervalMinSec, 300);
  assert.equal(next.intervalMaxSec, 300);
});

test('宠物 id 去掉首尾空白；附加要求原样保留（含换行）', () => {
  const next = validateWatchConfig({ petId: '  pig  ', prompt: '第一行\n第二行' }, DEFAULT_WATCH_CONFIG);
  assert.equal(next.petId, 'pig');
  assert.equal(next.prompt, '第一行\n第二行');
});

test('越界与未知字段一律拒绝', () => {
  for (const patch of [
    { intervalMinSec: MIN_INTERVAL_SEC - 1 },
    { intervalMaxSec: MAX_INTERVAL_SEC + 1 },
    { maxSide: 100 },
    { maxSide: 3000 },
    { enable: 'yes' },
    { intervalMinSec: 120.5 },
    { nope: 1 },
  ]) {
    assert.throws(() => validateWatchConfig(patch, DEFAULT_WATCH_CONFIG), /Invalid screen watch settings/);
  }
});

test('写盘后能原样读回；坏文件回落默认值', () => {
  const home = freshHome();
  try {
    const config = { ...DEFAULT_WATCH_CONFIG, enable: true, intervalMinSec: 180, intervalMaxSec: 240, petId: 'pig' };
    writeWatchConfig(home, config);
    assert.deepEqual(readWatchConfig(home), config);
    // 手改成坏 JSON 时必须回落默认值，而不是让应用起不来
    writeFileSync(join(home, 'dsh-pet', 'screen-watch.json'), '{ broken', 'utf8');
    assert.deepEqual(readWatchConfig(home), DEFAULT_WATCH_CONFIG);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
