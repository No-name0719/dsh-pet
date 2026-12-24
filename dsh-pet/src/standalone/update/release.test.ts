/**
 * 「更新版本」纯逻辑的单元测试：标签解析与比较、Release 解析与安装包挑选、安装脚本转义。
 *
 * 不联网、不落盘；只钉住数据层面的判断，网络与安装副作用留给服务层自己。
 * @module dsh-pet/src/standalone/update/release.test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compareReleaseTags, isReleaseNewer, latestInstallable, parseTag, releasesFromJson } from './release.ts';
import { installScript } from './service.ts';

/** 造一条最简 Release，只填测试关心的字段。 */
function release(tag: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tag_name: tag,
    name: tag,
    body: '说明',
    published_at: '2026-12-07T08:00:00Z',
    prerelease: true,
    draft: false,
    assets: [{ name: `dsh-pet-${tag}-setup.exe`, size: 100, browser_download_url: `https://github.com/x/${tag}` }],
    ...extra,
  };
}

test('标签解析：正式版与日期构建都认', () => {
  assert.deepEqual(parseTag('v0.4.13'), { major: 0, minor: 4, patch: 13, date: '', serial: 0 });
  assert.deepEqual(parseTag('v0.4.13-2026-12-07'), { major: 0, minor: 4, patch: 13, date: '2026-12-07', serial: 0 });
  assert.deepEqual(parseTag('v0.4.13-2026-12-07.2'), { major: 0, minor: 4, patch: 13, date: '2026-12-07', serial: 2 });
  assert.equal(parseTag('nightly'), null);
  assert.equal(parseTag('v0.4'), null);
});

test('标签比较：版本号优先，其次日期，最后同一天序号', () => {
  assert.ok(compareReleaseTags('v0.4.14', 'v0.4.13') > 0);
  assert.ok(compareReleaseTags('v0.4.13', 'v0.4.14') < 0);
  // 同版本号时，带日期的构建比正式标签新
  assert.ok(compareReleaseTags('v0.4.13-2026-12-07', 'v0.4.13') > 0);
  assert.ok(compareReleaseTags('v0.4.13', 'v0.4.13-2026-12-07') < 0);
  assert.ok(compareReleaseTags('v0.4.13-2026-12-08', 'v0.4.13-2026-12-07') > 0);
  assert.ok(compareReleaseTags('v0.4.13-2026-12-07.1', 'v0.4.13-2026-12-07') > 0);
  assert.equal(compareReleaseTags('v0.4.13-2026-12-07', 'v0.4.13-2026-12-07'), 0);
  // 空标签在原始比较里仍返回正数；无标签时是否算更新由 isReleaseNewer 结合包版本决定
  assert.ok(compareReleaseTags('v0.4.13', '') > 0);
});

test('更新判定：有构建标签时按完整标签比较日期', () => {
  assert.equal(isReleaseNewer('v0.4.14-2026-12-15', { tag: 'v0.4.14-2026-12-15', version: '0.4.14' }), false);
  assert.equal(isReleaseNewer('v0.4.14-2026-12-20', { tag: 'v0.4.14-2026-12-15', version: '0.4.14' }), true);
  assert.equal(isReleaseNewer('v0.4.14-2026-12-15', { tag: 'v0.4.14-2026-12-20', version: '0.4.14' }), false);
});

test('更新判定：无构建标签与安装记录时只比基础版本，同基础版本算最新', () => {
  assert.equal(isReleaseNewer('v0.4.14-2026-12-15', { tag: '', version: '0.4.14' }), false);
  assert.equal(isReleaseNewer('v0.4.15-2026-12-16', { tag: '', version: '0.4.14' }), true);
  assert.equal(isReleaseNewer('v0.4.13-2026-12-07', { tag: '', version: '0.4.14' }), false);
});

test('Release 解析：跳过草稿与坏形状，按发布时间倒序', () => {
  const parsed = releasesFromJson([
    release('v0.4.13-2026-12-06', { published_at: '2026-12-06T08:00:00Z' }),
    release('v0.4.13-2026-12-07'),
    { tag_name: '', assets: [] },
    release('v0.4.14-2026-12-08', { draft: true, published_at: '2026-12-05T08:00:00Z' }),
    null,
  ]);
  assert.deepEqual(
    parsed.map((item) => item.tag),
    ['v0.4.13-2026-12-07', 'v0.4.13-2026-12-06', 'v0.4.14-2026-12-08'],
  );
  assert.equal(releasesFromJson('nope').length, 0);
});

test('安装包挑选：没有 setup.exe 的发布不能一键更新', () => {
  const releases = releasesFromJson([
    release('v0.4.13-2026-12-07', {
      assets: [{ name: 'dsh-pet-win-x64.zip', size: 1, browser_download_url: 'https://github.com/x/z' }],
    }),
    release('v0.4.12-2026-12-01'),
  ]);
  // 最新一条没有安装包 → 回落到有安装包的次新一条
  const picked = latestInstallable(releases);
  assert.equal(picked?.tag, 'v0.4.12-2026-12-01');
  assert.equal(picked?.installer?.name, 'dsh-pet-v0.4.12-2026-12-01-setup.exe');
});

test('安装脚本：路径里的单引号被转义，成功才写已装标签', () => {
  const script = installScript({
    installerPath: "C:\\it's\\setup.exe",
    appExe: "C:\\app's\\dsh-pet.exe",
    configFile: "C:\\cfg's\\update.json",
    tag: 'v0.4.13-2026-12-07',
  });
  assert.ok(script.includes("C:\\it''s\\setup.exe"));
  assert.ok(script.includes("C:\\app''s\\dsh-pet.exe"));
  assert.ok(script.includes('{"installedTag":"v0.4.13-2026-12-07"}'));
  assert.ok(script.includes('-ArgumentList') && script.includes("'/S'"));
});
