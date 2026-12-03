import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_WATCH_CONFIG } from './config.ts';
import { lookInstruction, nextDelayMs, resolveTargetPet } from './policy.ts';

test('等待时长落在区间内：随机数为 0 取下限、接近 1 取上限、且永不越界', () => {
  const config = { ...DEFAULT_WATCH_CONFIG, intervalMinSec: 120, intervalMaxSec: 300 };
  assert.equal(nextDelayMs(config, 0), 120_000);
  assert.equal(nextDelayMs(config, 0.5), 210_000);
  assert.equal(nextDelayMs(config, 1), 300_000);
  // 越界的随机数被夹住，不会算出区间外的间隔
  assert.equal(nextDelayMs(config, -1), 120_000);
  assert.equal(nextDelayMs(config, 42), 300_000);
});

test('上下限相等时退化成固定周期', () => {
  const config = { ...DEFAULT_WATCH_CONFIG, intervalMinSec: 90, intervalMaxSec: 90 };
  assert.equal(nextDelayMs(config, 0.42), 90_000);
});

test('目标宠物：空 id 取第一只桌面可见的，指定 id 取那只，找不到就是 undefined', () => {
  const pets = [
    { id: 'web-only', display: 'web' },
    { id: 'main', display: 'desktop' },
    { id: 'pig', display: 'both' },
  ];
  assert.equal(resolveTargetPet(pets, '')?.id, 'main');
  assert.equal(resolveTargetPet(pets, 'pig')?.id, 'pig');
  assert.equal(resolveTargetPet(pets, 'nope'), undefined);
  // 指定了 id 就不看 display：用户点名要它，气泡该由它说
  assert.equal(resolveTargetPet(pets, 'web-only')?.id, 'web-only');
  assert.equal(resolveTargetPet([{ id: 'a', display: 'none' }], ''), undefined);
});

test('指令：内置口径包含「一句」「20 字以内」，附加要求拼在后面且空串不追加', () => {
  const base = lookInstruction('');
  assert.match(base, /一句话/);
  assert.match(base, /20 字以内/);
  assert.equal(base, lookInstruction('   '), '纯空白等同没填');
  const extra = lookInstruction('只吐槽代码');
  assert.equal(extra, base + '\n主人还要求：只吐槽代码');
});
