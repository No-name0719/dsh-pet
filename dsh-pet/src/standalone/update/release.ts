/**
 * 「更新版本」的纯逻辑：fork 的仓库坐标、Release JSON 解析、安装包挑选与标签比较。
 *
 * 只处理数据，不发请求、不碰磁盘；服务层（./service）负责网络与安装。
 * 必须始终成立：只认本仓库（UPDATE_REPO_OWNER/NAME）发布的 Release，未知形状一律忽略而不是抛错。
 * @module dsh-pet/src/standalone/update/release
 */

/** 自动更新只认这个 fork 发布的 Release。 */
export const UPDATE_REPO_OWNER = 'No-name0719';

/** 自动更新只认这个仓库名。 */
export const UPDATE_REPO_NAME = 'dsh-pet';

/** Release 列表接口：一次取最近的若干条，按发布时间倒序。 */
export const RELEASES_API = `https://api.github.com/repos/${UPDATE_REPO_OWNER}/${UPDATE_REPO_NAME}/releases?per_page=20`;

/** Release 里的一个资产。 */
export interface ReleaseAsset {
  /** 资产文件名，例如 `dsh-pet-0.4.13-setup.exe`。 */
  readonly name: string;
  /** 字节数；解析不到时为 0。 */
  readonly size: number;
  /** 浏览器可直接下载的地址。 */
  readonly url: string;
}

/** 一条可用的 Release。 */
export interface ReleaseInfo {
  /** 标签名，例如 `v0.4.13-2026-12-07`。 */
  readonly tag: string;
  /** 标题（发布时填的名字）；空时回落到标签。 */
  readonly title: string;
  /** 发布时间（ISO 字符串）；解析不到时为空串。 */
  readonly publishedAt: string;
  /** 更新说明正文；可能为空。 */
  readonly notes: string;
  /** 是否为预发布（日期后缀的构建都会标成预发布）。 */
  readonly prerelease: boolean;
  /** 是否为草稿。 */
  readonly draft: boolean;
  /** Windows 安装包；没有就表示这条 Release 不能一键更新。 */
  readonly installer?: ReleaseAsset;
}

/** 标签的结构化形态：`v<主>.<次>.<修订>[-<年-月-日>[.<序号>]]`。 */
export interface ParsedTag {
  /** 主版本。 */
  readonly major: number;
  /** 次版本。 */
  readonly minor: number;
  /** 修订号。 */
  readonly patch: number;
  /** 构建日期（YYYY-MM-DD）；正式版为空串。 */
  readonly date: string;
  /** 同一天的第几次构建，从 1 开始。 */
  readonly serial: number;
}

/** 标签解析：不合约时返回 null，调用方按「无法比较」处理。 */
const TAG_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-(\d{4}-\d{2}-\d{2})(?:\.(\d+))?)?$/;

/** Windows 安装包的文件名特征：electron-builder 的 nsis 产物统一以 `-setup.exe` 结尾。 */
const INSTALLER_PATTERN = /^dsh-pet-.*-setup\.exe$/i;

/**
 * 解析标签。
 *
 * @param tag - 形如 `v0.4.13` 或 `v0.4.13-2026-12-07.2` 的标签。
 * @returns 结构化结果；格式不合约时 null。
 */
export function parseTag(tag: string): ParsedTag | null {
  const match = TAG_PATTERN.exec(tag.trim());
  if (!match) return null;
  const [, major, minor, patch, date, serial] = match;
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    date: date ?? '',
    serial: serial === undefined ? 0 : Number(serial),
  };
}

/**
 * 比较两个标签的新旧。
 *
 * 先比主/次/修订；同版本时带日期的（fork 的构建）比不带日期的新；日期更晚的更新；
 * 同一天按序号比。任一侧解析不了时按字符串相等比较，相等返回 0、否则视为候选更新。
 *
 * @param candidate - 待判断的标签（通常是远端最新）。
 * @param installed - 已安装的标签；空串表示没有记录。
 * @returns 正数表示 candidate 更新，0 表示相同，负数表示更旧。
 */
export function compareReleaseTags(candidate: string, installed: string): number {
  if (installed === '') return 1;
  const left = parseTag(candidate);
  const right = parseTag(installed);
  if (!left || !right) return candidate === installed ? 0 : 1;
  if (left.major !== right.major) return left.major - right.major;
  if (left.minor !== right.minor) return left.minor - right.minor;
  if (left.patch !== right.patch) return left.patch - right.patch;
  // 同版本号：有日期的一方是 fork 的后续构建，比正式标签新。
  if (left.date !== right.date) {
    if (left.date === '') return -1;
    if (right.date === '') return 1;
    return left.date < right.date ? -1 : 1;
  }
  return left.serial - right.serial;
}

/** 判断远端 Release 是否更新的输入：完整标签优先，缺失时退回包版本号。 */
export interface InstalledRelease {
  /** 当前运行的完整 Release 标签；未知时为空串。 */
  readonly tag: string;
  /** package.json 里的基础版本号（如 `0.4.14`）。 */
  readonly version: string;
}

/**
 * 判断远端 Release 是否比当前安装的更新。
 *
 * 有完整标签时按标签精确比较（含日期与序号）；没有完整标签时只能比较基础版本，
 * 同基础版本的不同日期构建无法区分，按已是最新处理。
 *
 * @param latestTag - 远端候选 Release 的标签。
 * @param installed - 当前安装的标签与包版本。
 * @returns 远端是否更新。
 */
export function isReleaseNewer(latestTag: string, installed: InstalledRelease): boolean {
  if (installed.tag) return compareReleaseTags(latestTag, installed.tag) > 0;
  const remote = parseTag(latestTag);
  const local = parseTag(`v${installed.version}`);
  if (!remote || !local) return compareReleaseTags(latestTag, '') > 0;
  if (remote.major !== local.major) return remote.major > local.major;
  if (remote.minor !== local.minor) return remote.minor > local.minor;
  return remote.patch > local.patch;
}

/** 判断资产能否当 Windows 安装包用。 */
function isInstaller(name: string): boolean {
  return INSTALLER_PATTERN.test(name);
}

/** 把一个未知的资产对象收成 ReleaseAsset；缺字段的丢弃。 */
function toAsset(value: unknown): ReleaseAsset | null {
  if (value === null || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const name = typeof record.name === 'string' ? record.name : '';
  const url = typeof record.browser_download_url === 'string' ? record.browser_download_url : '';
  if (!name || !url) return null;
  return { name, size: typeof record.size === 'number' ? record.size : 0, url };
}

/**
 * 把 GitHub 的 Release 列表 JSON 收成可用的条目。
 *
 * 只保留有标签、非草稿的条目，按发布时间倒序；单条形状不对就跳过，不让整次检查失败。
 *
 * @param json - `/releases` 接口的响应体。
 * @returns 解析出的 Release 列表；不是数组时为空。
 */
export function releasesFromJson(json: unknown): ReleaseInfo[] {
  if (!Array.isArray(json)) return [];
  const releases: ReleaseInfo[] = [];
  for (const entry of json) {
    if (entry === null || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const tag = typeof record.tag_name === 'string' ? record.tag_name : '';
    if (!tag) continue;
    const assets = Array.isArray(record.assets) ? record.assets.map(toAsset).filter((asset) => asset !== null) : [];
    const installer = assets.find((asset) => isInstaller(asset.name));
    releases.push({
      tag,
      title: typeof record.name === 'string' && record.name ? record.name : tag,
      publishedAt: typeof record.published_at === 'string' ? record.published_at : '',
      notes: typeof record.body === 'string' ? record.body : '',
      prerelease: record.prerelease === true,
      draft: record.draft === true,
      ...(installer ? { installer } : {}),
    });
  }
  return releases.sort((a, b) => (a.publishedAt < b.publishedAt ? 1 : a.publishedAt > b.publishedAt ? -1 : 0));
}

/**
 * 从 Release 列表里挑出可以一键更新的最新一条。
 *
 * 跳过草稿与没有 Windows 安装包的条目：没有安装包就没法「点一下就更新」。
 *
 * @param releases - 已解析的 Release 列表。
 * @returns 最新可更新条目；没有时 null。
 */
export function latestInstallable(releases: readonly ReleaseInfo[]): ReleaseInfo | null {
  for (const release of releases) {
    if (release.draft) continue;
    if (release.installer) return release;
  }
  return null;
}
