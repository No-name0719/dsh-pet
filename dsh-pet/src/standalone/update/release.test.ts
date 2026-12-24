/**
 * 「更新版本」纯逻辑的单元测试：标签解析与比较、Atom 源解析与安装包推导、安装脚本转义。
 *
 * 不联网、不落盘；只钉住数据层面的判断，网络与安装副作用留给服务层自己。
 * @module dsh-pet/src/standalone/update/release.test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compareReleaseTags, isReleaseNewer, parseTag, releasesFromAtom } from './release.ts';
import { installScript } from './service.ts';

/** 转义成可以放进 XML 文本的形态（feed 里的标题与正文都是转义后的 HTML）。 */
function xml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 造一条 Atom 条目。 */
function entry(tag: string, extra: { title?: string; updated?: string; content?: string } = {}): string {
  return [
    '<entry>',
    `<id>tag:github.com,2008:Repository/1482935292/${tag}</id>`,
    `<updated>${extra.updated ?? '2026-12-07T08:00:00Z'}</updated>`,
    `<link rel="alternate" type="text/html" href="https://github.com/No-name0719/dsh-pet/releases/tag/${encodeURIComponent(tag)}"/>`,
    `<title>${xml(extra.title ?? tag)}</title>`,
    `<content type="html">${xml(extra.content ?? '<p>说明</p>')}</content>`,
    '</entry>',
  ].join('');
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

test('Atom 解析：跳过素材标签与坏条目，按发布时间倒序并推导安装包地址', () => {
  const parsed = releasesFromAtom(
    [
      entry('v0.4.13-2026-12-06', { updated: '2026-12-06T08:00:00Z' }),
      entry('v0.4.13-2026-12-07', {
        updated: '2026-12-07T08:00:00Z',
        content: '<ul><li>修复 A &amp; B</li><li>新增 C</li></ul>',
      }),
      entry('assets-videos', { updated: '2026-12-08T08:00:00Z' }),
      '<entry><title>坏条目</title></entry>',
    ].join(''),
  );
  assert.deepEqual(
    parsed.map((item) => item.tag),
    ['v0.4.13-2026-12-07', 'v0.4.13-2026-12-06'],
  );
  const latest = parsed[0];
  assert.ok(latest);
  assert.equal(latest.title, 'v0.4.13-2026-12-07');
  assert.equal(latest.publishedAt, '2026-12-07T08:00:00Z');
  assert.equal(latest.notes, '修复 A & B\n新增 C');
  assert.equal(latest.installer.name, 'dsh-pet-0.4.13-setup.exe');
  assert.equal(
    latest.installer.url,
    'https://github.com/No-name0719/dsh-pet/releases/download/v0.4.13-2026-12-07/dsh-pet-0.4.13-setup.exe',
  );
  assert.equal(latest.installer.size, 0);
  assert.equal(releasesFromAtom('not xml').length, 0);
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
