/**
 * 「更新版本」服务的判定测试：构建标签优先，旧包无标签无记录时按基础版本兜底。
 *
 * 不联网、不写真实数据目录：releases.atom 文本由注入的 fetchText 提供，home 是每个用例自建的空临时目录。
 * @module dsh-pet/src/standalone/update/service.test
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { createUpdater, type UpdateService } from './service.ts';

/** 造一条只含单个 Release 的 Atom 源文本。 */
function atomFeed(tag: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    '<entry>',
    `<link rel="alternate" type="text/html" href="https://github.com/No-name0719/dsh-pet/releases/tag/${encodeURIComponent(tag)}"/>`,
    `<title>${tag}</title>`,
    '<updated>2026-12-15T09:38:03Z</updated>',
    '<content type="html">&lt;p&gt;说明&lt;/p&gt;</content>',
    '</entry>',
    '</feed>',
  ].join('');
}

/** 造一个安装版更新服务；home 为空临时目录，等价于没有任何安装记录。 */
function updaterIn(home: string, input: { currentTag: string; fetchTag: string }): UpdateService {
  return createUpdater({
    home,
    currentVersion: '0.4.14',
    currentTag: input.currentTag,
    platform: 'win32',
    packaged: true,
    execPath: 'C:\\app\\dsh-pet.exe',
    quit: () => undefined,
    log: () => undefined,
    fetchText: async () => atomFeed(input.fetchTag),
  });
}

test('更新检查：构建标签等于最新标签 → 已是最新，不提示更新', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-pet-update-service-'));
  try {
    const updater = updaterIn(home, {
      currentTag: 'v0.4.14-2026-12-15',
      fetchTag: 'v0.4.14-2026-12-15',
    });
    assert.equal(updater.status().installedTag, 'v0.4.14-2026-12-15');
    const result = await updater.check();
    assert.equal(result.canUpdate, false);
    assert.equal(result.error, '');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('更新检查：构建标签早于最新日期构建 → 仍提示更新', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-pet-update-service-'));
  try {
    const updater = updaterIn(home, {
      currentTag: 'v0.4.14-2026-12-15',
      fetchTag: 'v0.4.14-2026-12-20',
    });
    const result = await updater.check();
    assert.equal(result.canUpdate, true);
    assert.equal(result.latest?.tag, 'v0.4.14-2026-12-20');
    assert.equal(
      result.latest?.installerUrl,
      'https://github.com/No-name0719/dsh-pet/releases/download/v0.4.14-2026-12-20/dsh-pet-0.4.14-setup.exe',
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('更新检查：旧包无构建标签且无安装记录 → 同基础版本视为已是最新', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-pet-update-service-'));
  try {
    const updater = updaterIn(home, { currentTag: '', fetchTag: 'v0.4.14-2026-12-15' });
    assert.equal(updater.status().installedTag, '');
    const result = await updater.check();
    assert.equal(result.canUpdate, false);
    assert.equal(result.error, '');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('更新检查：旧包无构建标签且无安装记录 → 远端基础版本更高时提示更新', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-pet-update-service-'));
  try {
    const updater = updaterIn(home, { currentTag: '', fetchTag: 'v0.4.15-2026-12-16' });
    const result = await updater.check();
    assert.equal(result.canUpdate, true);
    assert.equal(result.latest?.tag, 'v0.4.15-2026-12-16');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('更新检查：更新源返回 403 → 失败原因随结果返回而不是抛出', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-pet-update-service-'));
  try {
    const updater = createUpdater({
      home,
      currentVersion: '0.4.14',
      currentTag: '',
      platform: 'win32',
      packaged: true,
      execPath: 'C:\\app\\dsh-pet.exe',
      quit: () => undefined,
      log: () => undefined,
      fetchText: async () => {
        throw new Error('GitHub 返回 403');
      },
    });
    const result = await updater.check();
    assert.equal(result.canUpdate, false);
    assert.match(result.error, /GitHub 返回 403/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
