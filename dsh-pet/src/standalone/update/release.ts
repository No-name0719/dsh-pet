/**
 * 「更新版本」的纯逻辑：fork 的仓库坐标、Release Atom 源解析、安装包地址推导与标签比较。
 *
 * 只处理数据，不发请求、不碰磁盘；服务层（./service）负责网络与安装。
 * 更新源用 github.com 的 releases.atom 而不是 api.github.com：未登录的 REST 接口按出口 IP
 * 限 60 次/小时，共享代理出口会经常 403；Atom 源不占这份配额，也保留带日期的预发布构建。
 * 必须始终成立：只认本仓库（UPDATE_REPO_OWNER/NAME）发布的 Release，未知形状一律忽略而不是抛错。
 * @module dsh-pet/src/standalone/update/release
 */

/** 自动更新只认这个 fork 发布的 Release。 */
export const UPDATE_REPO_OWNER = 'No-name0719';

/** 自动更新只认这个仓库名。 */
export const UPDATE_REPO_NAME = 'dsh-pet';

/** Release 的 Atom 源：github.com 网页端点，不消耗 REST API 配额。 */
export const RELEASES_FEED_URL = `https://github.com/${UPDATE_REPO_OWNER}/${UPDATE_REPO_NAME}/releases.atom`;

/** 安装包的下载根地址；具体包的地址由标签与基础版本拼出。 */
const RELEASES_DOWNLOAD_URL = `https://github.com/${UPDATE_REPO_OWNER}/${UPDATE_REPO_NAME}/releases/download`;

/** Release 里的一个资产。 */
export interface ReleaseAsset {
  /** 资产文件名，例如 `dsh-pet-0.4.13-setup.exe`。 */
  readonly name: string;
  /** 字节数；Atom 源不提供，固定为 0。 */
  readonly size: number;
  /** 浏览器可直接下载的地址。 */
  readonly url: string;
}

/** 一条可用的 Release。 */
export interface ReleaseInfo {
  /** 标签名，例如 `v0.4.14-2026-12-15`。 */
  readonly tag: string;
  /** 标题（发布时填的名字）；空时回落到标签。 */
  readonly title: string;
  /** 发布时间（ISO 字符串）；解析不到时为空串。 */
  readonly publishedAt: string;
  /** 更新说明正文（纯文本）；可能为空。 */
  readonly notes: string;
  /** Windows 安装包；按发版命名规则推导。 */
  readonly installer: ReleaseAsset;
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

/** 按发版命名规则推导安装包文件名；流水线保证其与标签的基础版本一致。 */
function installerName(parsed: ParsedTag): string {
  return `dsh-pet-${parsed.major}.${parsed.minor}.${parsed.patch}-setup.exe`;
}

/** 解开 XML/HTML 实体；`&amp;` 放最后，避免二次解码。 */
function decodeEntities(text: string): string {
  const codePoint = (value: number): string =>
    Number.isInteger(value) && value >= 0 && value <= 0x10ffff ? String.fromCodePoint(value) : '';
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => codePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => codePoint(Number.parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** 取条目里某个元素的内文；缺失时返回空串，CDATA 包裹时去掉外壳。 */
function elementText(entry: string, name: string): string {
  const match = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(entry);
  const raw = (match?.[1] ?? '').trim();
  const cdata = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(raw);
  return cdata ? (cdata[1] ?? '') : raw;
}

/** 从条目的 release 标签链接取标签；解不出时为 null。 */
function entryTag(entry: string): string | null {
  const link = /<link\b[^>]*\bhref="([^"]*\/releases\/tag\/[^"]+)"/i.exec(entry);
  if (!link) return null;
  const href = decodeEntities(link[1] ?? '');
  const marker = '/releases/tag/';
  const at = href.lastIndexOf(marker);
  if (at < 0) return null;
  try {
    return decodeURIComponent(href.slice(at + marker.length)).trim() || null;
  } catch {
    return null;
  }
}

/** 把 GitHub 的 HTML 更新说明收成纯文本：保留块级换行，去掉其余标签与多余空行。 */
function htmlToText(html: string): string {
  const text = decodeEntities(html)
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(?:p|li|div|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '');
  // 正文在 Atom 里先被 XML 转义一层，HTML 自己还可能带实体，去标签后再解一层。
  return decodeEntities(text)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 把 GitHub 的 releases.atom 收成可用的条目。
 *
 * 只保留标签能解析成版本号的条目（过滤 assets-mov 之类的素材标签），按发布时间倒序；
 * 单条形状不对就跳过，不让整次检查失败。更新说明从转义后的 HTML 收成纯文本。
 *
 * @param feed - releases.atom 的响应文本。
 * @returns 解析出的 Release 列表；不是 feed 时为空。
 */
export function releasesFromAtom(feed: string): ReleaseInfo[] {
  const releases: ReleaseInfo[] = [];
  for (const match of feed.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)) {
    const entry = match[1] ?? '';
    const tag = entryTag(entry);
    if (!tag) continue;
    const parsed = parseTag(tag);
    if (!parsed) continue;
    const name = installerName(parsed);
    releases.push({
      tag,
      title: decodeEntities(elementText(entry, 'title')).trim() || tag,
      publishedAt: elementText(entry, 'updated'),
      notes: htmlToText(elementText(entry, 'content')),
      installer: {
        name,
        size: 0,
        url: `${RELEASES_DOWNLOAD_URL}/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`,
      },
    });
  }
  return releases.sort((a, b) => (a.publishedAt < b.publishedAt ? 1 : a.publishedAt > b.publishedAt ? -1 : 0));
}
