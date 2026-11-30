/**
 * 独立模式桌宠的前置转发：DSH 宿主算出来的工作状态，推给正在运行的独立桌宠。
 *
 * 独立模式（App 或 CLI）启动时会把自己的端口与令牌写进
 * `~/.dsh/dsh-pet/standalone-runtime.json`；DSH 侧的插件读到它、确认进程还活着，
 * 就用公开的 `POST /work-status` 把当前档位转过去，自己不再拉起桌面窗口。
 * 这不是核心链路：目标缺失、文件过期、请求失败都只静默降级，不影响插件其余能力。
 *
 * 必须始终成立：只在 DSH 侧启用（独立模式自己持有 `standaloneAi`，不转发给自己）；
 * 令牌只出现在请求头里，绝不写日志。
 * @module dsh-pet/src/host/plugin/forward
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ConfigPaths } from '../config.ts';

/** 独立模式写出的运行时状态文件名（与 src/standalone/runtime-state.ts 同口径）。 */
export const RUNTIME_FILE_NAME = 'standalone-runtime.json';

/** 路由前缀（与服务端 ROUTE_SEGMENT 一致）。 */
const ROUTE_SEGMENT = '/dsh-pet-7340';

/** 转发目标：本机地址与进程令牌。 */
export interface ForwardTarget {
  /** 形如 `http://127.0.0.1:<port>`。 */
  baseUrl: string;
  /** 独立模式本次运行的访问令牌。 */
  token: string;
  /** 独立模式进程 pid，用来判断运行时状态是否过期。 */
  pid: number;
}

/** 一次工作状态快照（null = 空闲）。 */
export interface ForwardWorkStatus {
  state: string | null;
  task: string | null;
}

/** 转发器：只做工作状态镜像，失败静默。 */
export interface Forwarder {
  /** 推送一次工作状态；与上一次完全相同则跳过。 */
  workStatus(snapshot: ForwardWorkStatus): void;
}

/** 进程是否还活着（信号 0 只做存在性检查；出错按不存在处理）。 */
function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * 读取转发目标。
 * @param paths - 插件配置路径（运行时状态与用户配置同目录）。
 * @returns 独立模式还活着时返回目标；文件缺失、解析失败、进程已退出都返回 undefined。
 */
export function readForwardTarget(paths: ConfigPaths): ForwardTarget | undefined {
  const file = join(dirname(paths.userFile), RUNTIME_FILE_NAME);
  if (!existsSync(file)) return undefined;
  let parsed: { pid?: unknown; port?: unknown; token?: unknown };
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8')) as typeof parsed;
  } catch {
    return undefined;
  }
  const pid = Number(parsed.pid);
  const port = Number(parsed.port);
  const token = typeof parsed.token === 'string' ? parsed.token : '';
  // 令牌形状与服务端一致（32 字节 base64url）；不对就当过期，别发出注定 403 的请求。
  if (!isAlive(pid) || !Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return undefined;
  return { pid, token, baseUrl: `http://127.0.0.1:${port}` };
}

/** 发一次请求；不关心结果，超时 2s，任何失败都吞掉。 */
function fire(target: ForwardTarget, method: 'POST' | 'DELETE', body?: string): void {
  const headers: Record<string, string> = { 'x-dsh-pet-token': target.token };
  if (body !== undefined) headers['content-type'] = 'application/json';
  void fetch(`${target.baseUrl}${ROUTE_SEGMENT}/work-status`, {
    method,
    headers,
    ...(body === undefined ? {} : { body }),
    signal: AbortSignal.timeout(2000),
  }).catch(() => undefined);
}

/**
 * 创建转发器。
 *
 * 每次推送重新读运行时状态：独立桌宠重启会换端口和令牌，缓存旧目标只会一直 403。
 * @param paths - 插件配置路径。
 * @returns 只实现工作状态镜像的转发器。
 */
export function createForwarder(paths: ConfigPaths): Forwarder {
  let last = '\u0000';
  return {
    workStatus(snapshot: ForwardWorkStatus): void {
      const key = snapshot.state === null ? '\u0000idle' : `${snapshot.state}\u0000${snapshot.task ?? ''}`;
      if (key === last) return;
      last = key;
      const target = readForwardTarget(paths);
      if (target === undefined) return;
      if (snapshot.state === null) {
        fire(target, 'DELETE');
        return;
      }
      const payload: Record<string, string> = { state: snapshot.state };
      if (snapshot.task !== null && snapshot.task !== '') payload.task = snapshot.task;
      fire(target, 'POST', JSON.stringify(payload));
    },
  };
}
