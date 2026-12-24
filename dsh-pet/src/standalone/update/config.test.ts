/**
 * 「更新版本」构建元数据读取的测试：缺文件、坏形状回落到空串，合法标签原样返回。
 *
 * 每个用例自建临时包根，结束即删除，不触碰真实安装包。
 * @module dsh-pet/src/standalone/update/config.test
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { readBuildReleaseTag } from './config.ts';

test('构建标签读取：缺文件、坏形状为空串，合法标签原样返回', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-pet-build-release-'));
  try {
    assert.equal(readBuildReleaseTag(root), '');

    writeFileSync(join(root, 'build-release.json'), '{"releaseTag":"v0.4.14-2026-12-15"}', 'utf8');
    assert.equal(readBuildReleaseTag(root), 'v0.4.14-2026-12-15');

    writeFileSync(join(root, 'build-release.json'), '{"releaseTag":123}', 'utf8');
    assert.equal(readBuildReleaseTag(root), '');

    writeFileSync(join(root, 'build-release.json'), 'not json', 'utf8');
    assert.equal(readBuildReleaseTag(root), '');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
