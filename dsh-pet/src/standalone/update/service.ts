/**
 * 「更新版本」服务：查 fork 的最新 Release、下载安装包、静默安装并重启桌宠。
 *
 * 只做 Windows 安装版：从源码跑的实例（electron.exe lib/app.js）不该被装到用户目录，
 * 因此开发模式下 supported 为 false，页面只提示、不给按钮。
 * 必须始终成立：只下载 github.com / objects.githubusercontent.com 上的安装包；
 * 同一时刻只允许一次安装；只有安装器退出码为 0 才写入「已安装标签」。
 * @module dsh-pet/src/standalone/update/service
 */
import { spawn } from 'node:child_process';
import { createWriteStream, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { tmpdir } from 'node:os';
import { readUpdateConfig, updateConfigFile } from './config.ts';
import { isReleaseNewer, latestInstallable, releasesFromJson, RELEASES_API, type ReleaseInfo } from './release.ts';

/** 允许下载安装包的主机名：GitHub 的 Release 资产只会从这两处跳转。 */
const DOWNLOAD_HOSTS = new Set(['github.com', 'objects.githubusercontent.com']);

/** 下载超时（毫秒）：一百多兆的包，给足五分钟。 */
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;

/** 检查更新的超时（毫秒）。 */
const CHECK_TIMEOUT_MS = 15_000;

/** 服务状态：页面首帧用来决定显示什么。 */
export interface UpdateStatus {
  /** 当前环境能否一键更新。 */
  readonly supported: boolean;
  /** 不能时的原因，能时说空串。 */
  readonly reason: string;
  /** 当前包版本（package.json 的 version）。 */
  readonly currentVersion: string;
  /** 当前运行构建的 Release 标签；旧包没有注入标签时取上次成功安装记录，空串表示未知。 */
  readonly installedTag: string;
  /** 运行平台。 */
  readonly platform: string;
}

/** 一次检查的结果。 */
export interface UpdateCheck extends UpdateStatus {
  /** 远端最新可更新条目；没有时说 undefined。 */
  readonly latest?: {
    readonly tag: string;
    readonly title: string;
    readonly publishedAt: string;
    readonly notes: string;
    readonly size: number;
  };
  /** 是否比当前安装的版本更新。 */
  readonly canUpdate: boolean;
  /** 失败原因；成功时说空串。 */
  readonly error: string;
}

/** 一次安装的结果。 */
export interface UpdateApplyResult {
  /** 是否已经把安装器交给系统并安排重启。 */
  readonly started: boolean;
  /** 本次安装的标签；没开始时为空串。 */
  readonly tag: string;
  /** 失败原因；成功时说空串。 */
  readonly error: string;
}

/** 更新服务。 */
export interface UpdateService {
  /** 当前能力与版本。 */
  status(): UpdateStatus;
  /** 查一次远端最新版本。 */
  check(): Promise<UpdateCheck>;
  /** 下载并安装最新版本；成功后由安装脚本重启应用。 */
  apply(): Promise<UpdateApplyResult>;
}

/** 服务的可注入依赖。 */
export interface UpdaterDeps {
  /** DSH_HOME。 */
  readonly home: string;
  /** 当前包版本。 */
  readonly currentVersion: string;
  /** 打包时注入的当前构建 Release 标签；开发构建为空串。 */
  readonly currentTag: string;
  /** 运行平台。 */
  readonly platform: NodeJS.Platform;
  /** 是否为打包后的安装版。 */
  readonly packaged: boolean;
  /** 已打包应用的可执行文件路径（安装脚本用它重启）。 */
  readonly execPath: string;
  /** 退出当前进程（交给安装脚本重启）。 */
  quit(): void;
  /** 写日志。 */
  log(message: string): void;
  /** 取 JSON；测试可注入。 */
  fetchJson?(url: string): Promise<unknown>;
  /** 下载到文件；测试可注入。 */
  download?(url: string, file: string): Promise<void>;
  /** 拉起安装脚本；测试可注入。 */
  runScript?(scriptPath: string): void;
}

/** 支持的平台：目前只做 Windows 安装版。 */
function supportReason(platform: NodeJS.Platform, packaged: boolean): string {
  if (platform !== 'win32') return '当前系统暂不支持一键更新，请到 Release 页面手动下载。';
  if (!packaged) return '当前是源码开发模式（electron.exe lib/app.js），一键更新只对安装版生效。';
  return '';
}

/** 用 PowerShell 的单引号字符串转义一个路径。 */
function quote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * 生成静默安装脚本。
 *
 * 先等应用退出，再 `/S` 静默安装；安装器退出码为 0 才写「已安装标签」，最后重新拉起应用。
 * 应用先退出这一步是必须的：安装器要覆盖正在运行的 exe。
 *
 * @param input - 安装器路径、应用 exe、更新记录文件与标签。
 * @returns PowerShell 脚本内容。
 */
export function installScript(input: {
  readonly installerPath: string;
  readonly appExe: string;
  readonly configFile: string;
  readonly tag: string;
}): string {
  const json = JSON.stringify({ installedTag: input.tag }).replace(/'/g, "''");
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    'Start-Sleep -Seconds 3',
    `$p = Start-Process -FilePath ${quote(input.installerPath)} -ArgumentList '/S' -Wait -PassThru`,
    'if ($p.ExitCode -eq 0) {',
    `  [IO.File]::WriteAllText(${quote(input.configFile)}, '${json}')`,
    '}',
    `Start-Process -FilePath ${quote(input.appExe)}`,
    '',
  ].join('\n');
}

/** 默认的 JSON 取法：带超时与 User-Agent（GitHub API 要求 UA）。 */
async function defaultFetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'dsh-pet-updater' },
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`GitHub 返回 ${response.status}`);
  return (await response.json()) as unknown;
}

/** 默认的下载：流式写文件，拒绝非 GitHub 主机。 */
async function defaultDownload(url: string, file: string): Promise<void> {
  const host = new URL(url).hostname;
  if (!DOWNLOAD_HOSTS.has(host)) throw new Error('安装包地址不属于 GitHub，已拒绝下载。');
  const response = await fetch(url, {
    headers: { 'user-agent': 'dsh-pet-updater' },
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok || !response.body) throw new Error(`下载失败：GitHub 返回 ${response.status}`);
  const source = Readable.fromWeb(response.body as unknown as WebReadableStream<Uint8Array>);
  const out = createWriteStream(file);
  await new Promise<void>((resolvePromise, rejectPromise) => {
    out.once('finish', () => resolvePromise());
    out.once('error', rejectPromise);
    source.once('error', rejectPromise);
    source.pipe(out);
  });
}

/** 默认的脚本拉起：脱离父进程、不弹窗。 */
function defaultRunScript(scriptPath: string): void {
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath],
    {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    },
  );
  child.unref();
}

/**
 * 创建更新服务。
 *
 * @param deps - 环境与可注入的副作用。
 * @returns 供路由调用的服务。
 */
export function createUpdater(deps: UpdaterDeps): UpdateService {
  const reason = supportReason(deps.platform, deps.packaged);
  const supported = reason === '';
  const fetchJson = deps.fetchJson ?? defaultFetchJson;
  const download = deps.download ?? defaultDownload;
  const runScript = deps.runScript ?? defaultRunScript;
  /** 打包注入的构建标签；旧包没有这个字段，检查时再退回 update.json 的已装记录。 */
  const currentTag = deps.currentTag.trim();
  /** 安装进行中：重复点击直接拒绝，避免两个安装器同时跑。 */
  let installing = false;

  const status = (): UpdateStatus => {
    const installedTag = currentTag || readUpdateConfig(deps.home).installedTag;
    return {
      supported,
      reason,
      currentVersion: deps.currentVersion,
      installedTag,
      platform: deps.platform,
    };
  };

  const check = async (): Promise<UpdateCheck> => {
    const base = status();
    if (!supported) return { ...base, canUpdate: false, error: reason };
    let releases: ReleaseInfo[];
    try {
      releases = releasesFromJson(await fetchJson(RELEASES_API));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deps.log(`检查更新失败：${message}`);
      return { ...base, canUpdate: false, error: `检查更新失败：${message}` };
    }
    const latest = latestInstallable(releases);
    // 没有带安装包的发布（包括一条 Release 都没有）按「已是最新」处理：这不是错误，
    // 页面只需要显示一句「已经是最新版本」，不该把用户吓成「更新失败」。
    if (!latest?.installer) {
      return { ...base, canUpdate: false, error: '' };
    }
    return {
      ...base,
      latest: {
        tag: latest.tag,
        title: latest.title,
        publishedAt: latest.publishedAt,
        notes: latest.notes,
        size: latest.installer.size,
      },
      canUpdate: isReleaseNewer(latest.tag, { tag: base.installedTag, version: base.currentVersion }),
      error: '',
    };
  };

  const apply = async (): Promise<UpdateApplyResult> => {
    if (!supported) return { started: false, tag: '', error: reason };
    if (installing) return { started: false, tag: '', error: '已经在安装了，请稍等。' };
    const result = await check();
    if (!result.canUpdate || !result.latest) {
      return { started: false, tag: '', error: result.error || '已经是最新版本。' };
    }
    const tag = result.latest.tag;
    installing = true;
    try {
      // 再查一次拿资产地址：check() 只回展示字段，下载要完整 URL。
      const releases = releasesFromJson(await fetchJson(RELEASES_API));
      const target = latestInstallable(releases);
      if (!target?.installer) throw new Error('fork 上没有可用的安装包。');
      const file = join(tmpdir(), `dsh-pet-${Date.now()}-${basename(target.installer.name)}`);
      deps.log(`开始下载 ${target.tag} 的安装包（${target.installer.size} 字节）`);
      await download(target.installer.url, file);
      const scriptPath = join(tmpdir(), `dsh-pet-update-${Date.now()}.ps1`);
      writeFileSync(
        scriptPath,
        installScript({
          installerPath: file,
          appExe: deps.execPath,
          configFile: updateConfigFile(deps.home),
          tag,
        }),
        'utf8',
      );
      deps.log(`安装包已就绪，交给安装脚本：${scriptPath}`);
      runScript(scriptPath);
      // 给安装脚本 1.5 秒落地，然后退出；重启由脚本负责。
      setTimeout(() => deps.quit(), 1500).unref();
      return { started: true, tag, error: '' };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deps.log(`更新失败：${message}`);
      return { started: false, tag, error: `更新失败：${message}` };
    } finally {
      installing = false;
    }
  };

  return { status, check, apply };
}
