/**
 * 独立模式的 DSH 会话日志观察器：不装 DSH 插件，只读会话日志旁路获取工作状态。
 *
 * 只把解析出的事件按 `session/event` 形状交给独立模式 ctx 的事件总线，状态机与渲染端都不感知来源；
 * 不写文件，不调用模型。DSH 没在运行或日志缺失时保持空闲。
 * @module dsh-pet/src/standalone/dsh-sessions/service
 */
import { readdirSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import type { StandaloneLogger } from '../context.ts';
import { SessionLogTail, type SessionEvent, type SessionHeader } from './session-log.ts';
import { isZstdSupported } from './zstd-frames.ts';

const SESSION_LOG_FILE = /^session\.v\d+\.jsonl\.zstd$/;
const DEFAULT_POLL_INTERVAL_MS = 400;
const DEFAULT_DISCOVERY_INTERVAL_MS = 2000;
const DEFAULT_BASELINE_WINDOW_MS = 30 * 60_000;
const DEFAULT_STALE_TURN_MS = 30 * 60_000;

/** 观察服务的依赖。 */
export interface DshSessionWatchDeps {
  /** 独立模式伪 ctx 的事件分发入口，形状为 emit(event, ...args)。 */
  readonly emit: (event: string, ...args: unknown[]) => void;
  /** DSH 主目录；会话日志位于 <home>/sessions。 */
  readonly home: string;
  readonly logger: StandaloneLogger;
  /** 当前时间，测试注入。 */
  readonly now?: () => number;
  /** 增量轮询间隔，毫秒；<=0 表示不自动起定时器。 */
  readonly pollIntervalMs?: number;
  /** 会话文件发现间隔，毫秒。 */
  readonly discoveryIntervalMs?: number;
  /** 启动基线只回放最近这段时间内活跃的未结束 turn。 */
  readonly baselineWindowMs?: number;
  /** 未结束 turn 超过这段时间且没有活跃后台任务时清掉残留状态。 */
  readonly staleTurnMs?: number;
}

/** 观察服务状态，供日志与测试观测。 */
export interface DshSessionWatchStatus {
  readonly sessionsRoot: string;
  readonly sessionCount: number;
  readonly openTurns: number;
  readonly lastError: string | null;
}

/** 观察服务：start 后开始旁路读取，stop 停止全部定时器。 */
export interface DshSessionWatchService {
  start(): void;
  stop(): void;
  /** 执行启动基线（只回放未结束 turn）；重复调用无副作用。 */
  baselineNow(): void;
  /** 立即执行一次轮询；供定时器与测试调用。 */
  pollNow(): void;
  status(): DshSessionWatchStatus;
}

interface TrackedSession {
  readonly filePath: string;
  readonly tail: SessionLogTail;
  header: SessionHeader | undefined;
  lastEventTime: number;
  lastSeq: number;
  openTurn: boolean;
  readonly activeJobs: Set<string>;
}

interface BaselineEntry {
  readonly session: TrackedSession;
  readonly event: SessionEvent;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function eventTime(event: SessionEvent, fallback: number): number {
  return typeof event.time === 'number' && Number.isFinite(event.time) && event.time > 0 ? event.time : fallback;
}

function jobIdOf(event: SessionEvent): string | undefined {
  const raw = event.data?.jobId;
  return typeof raw === 'string' && raw !== '' ? raw : undefined;
}

/** 列出会话日志；根目录读不了返回 undefined，避免被当成"全部会话被删"。 */
function listSessionLogFiles(root: string): string[] | undefined {
  const files: string[] = [];
  const visit = (dir: string, isRoot: boolean): boolean => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return !isRoot;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) visit(full, false);
      else if (entry.isFile() && SESSION_LOG_FILE.test(entry.name)) files.push(full);
    }
    return true;
  };
  return visit(root, true) ? files : undefined;
}

function compareBaselineEntries(left: BaselineEntry, right: BaselineEntry): number {
  const byTime = eventTime(left.event, 0) - eventTime(right.event, 0);
  if (byTime !== 0) return byTime;
  const bySeq = (left.event.seq ?? 0) - (right.event.seq ?? 0);
  if (bySeq !== 0) return bySeq;
  return left.session.filePath.localeCompare(right.session.filePath);
}

/**
 * 创建 DSH 会话日志观察器。
 *
 * @param deps - 事件出口、DSH 主目录、日志与可选时钟参数。
 * @returns 可启动、停止与手动轮询的观察服务。
 */
export function createDshSessionWatch(deps: DshSessionWatchDeps): DshSessionWatchService {
  const { emit, home, logger } = deps;
  const now = deps.now ?? ((): number => Date.now());
  const pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const discoveryIntervalMs = deps.discoveryIntervalMs ?? DEFAULT_DISCOVERY_INTERVAL_MS;
  const baselineWindowMs = deps.baselineWindowMs ?? DEFAULT_BASELINE_WINDOW_MS;
  const staleTurnMs = deps.staleTurnMs ?? DEFAULT_STALE_TURN_MS;
  const sessionsRoot = join(home, 'sessions');
  const zstdAvailable = isZstdSupported();
  const sessions = new Map<string, TrackedSession>();
  const warned = new Set<string>();
  const startedAtMs = now();
  let timer: ReturnType<typeof setInterval> | null = null;
  let baselineDone = false;
  let lastDiscoveryAt = Number.NEGATIVE_INFINITY;
  let lastError: string | null = null;

  const warnOnce = (key: string, message: string): void => {
    if (warned.has(key)) return;
    warned.add(key);
    lastError = message;
    logger.warn(message);
  };

  const statusOf = (session: TrackedSession): { id: string; header: SessionHeader } => {
    let header = session.header;
    if (header === undefined) {
      try {
        header = session.tail.ensureHeader();
      } catch (error) {
        warnOnce(`header:${session.filePath}`, `读取 DSH 会话日志头失败：${describeError(error)}`);
      }
    }
    const fallbackId = basename(dirname(session.filePath));
    header ??= { id: fallbackId };
    session.header = header;
    const id = typeof header.id === 'string' && header.id !== '' ? header.id : fallbackId;
    return { id, header };
  };

  const trackState = (session: TrackedSession, event: SessionEvent): void => {
    if (typeof event.time === 'number' && Number.isFinite(event.time) && event.time > 0) {
      session.lastEventTime = event.time;
    }
    if (typeof event.seq === 'number' && Number.isFinite(event.seq) && event.seq > session.lastSeq) {
      session.lastSeq = event.seq;
    }
    if (event.type === 'turn/start') {
      session.openTurn = true;
      session.activeJobs.clear();
      return;
    }
    if (event.type === 'turn/end') {
      session.openTurn = false;
      return;
    }
    if (event.type === 'job/registered') {
      const jobId = jobIdOf(event);
      if (jobId !== undefined) session.activeJobs.add(jobId);
      return;
    }
    if (event.type === 'job/settled') {
      const jobId = jobIdOf(event);
      if (jobId !== undefined) session.activeJobs.delete(jobId);
    }
  };

  const emitSessionEvent = (session: TrackedSession, event: SessionEvent): void => {
    const { id, header } = statusOf(session);
    trackState(session, event);
    emit('session/event', { id, header }, event);
  };

  const collectOpenTurn = (session: TrackedSession): SessionEvent[] => {
    let open = false;
    let lastEventTime = session.lastEventTime;
    let lastSeq = session.lastSeq;
    let activeJobs = new Set<string>();
    let currentTurn: SessionEvent[] = [];
    session.tail.readAll({
      onHeader: (header) => {
        session.header = header;
      },
      onEvent: (event) => {
        const time = eventTime(event, lastEventTime);
        if (time > lastEventTime) lastEventTime = time;
        if (typeof event.seq === 'number' && Number.isFinite(event.seq) && event.seq > lastSeq) lastSeq = event.seq;
        if (event.type === 'turn/start') {
          open = true;
          currentTurn = [event];
          activeJobs = new Set();
          return;
        }
        if (!open) return;
        currentTurn.push(event);
        if (event.type === 'turn/end') {
          open = false;
          currentTurn = [];
          return;
        }
        if (event.type === 'job/registered') {
          const jobId = jobIdOf(event);
          if (jobId !== undefined) activeJobs.add(jobId);
        } else if (event.type === 'job/settled') {
          const jobId = jobIdOf(event);
          if (jobId !== undefined) activeJobs.delete(jobId);
        }
      },
    });
    session.lastEventTime = lastEventTime;
    session.lastSeq = lastSeq;
    session.activeJobs.clear();
    for (const jobId of activeJobs) session.activeJobs.add(jobId);
    session.openTurn = open;
    if (!open || currentTurn.length === 0) return [];
    if (now() - lastEventTime > baselineWindowMs) return [];
    return currentTurn;
  };

  const emitBaselineEntries = (entries: BaselineEntry[]): void => {
    entries.sort(compareBaselineEntries);
    for (const entry of entries) emitSessionEvent(entry.session, entry.event);
  };

  const readInitialSession = (filePath: string): { entry: TrackedSession; baseline: SessionEvent[] } | undefined => {
    let stat;
    try {
      stat = statSync(filePath);
    } catch {
      return undefined;
    }
    const tail = new SessionLogTail(filePath);
    const entry: TrackedSession = {
      filePath,
      tail,
      header: undefined,
      lastEventTime: stat.mtimeMs,
      lastSeq: 0,
      openTurn: false,
      activeJobs: new Set(),
    };
    if (stat.mtimeMs < now() - baselineWindowMs) {
      try {
        tail.skipToEnd();
      } catch {
        return undefined;
      }
      sessions.set(filePath, entry);
      return { entry, baseline: [] };
    }
    const baseline = collectOpenTurn(entry);
    if (baseline.length === 0) entry.openTurn = false;
    sessions.set(filePath, entry);
    return { entry, baseline };
  };

  const addRuntimeSession = (filePath: string): void => {
    let stat;
    try {
      stat = statSync(filePath);
    } catch {
      return;
    }
    const entry: TrackedSession = {
      filePath,
      tail: new SessionLogTail(filePath),
      header: undefined,
      lastEventTime: stat.mtimeMs,
      lastSeq: 0,
      openTurn: false,
      activeJobs: new Set(),
    };
    sessions.set(filePath, entry);
    if (stat.mtimeMs >= startedAtMs) {
      // 观察器启动后新建的会话：文件里全是新事件，按实时事件直接交付。
      entry.tail.readAll({
        onHeader: (header) => {
          entry.header = header;
        },
        onEvent: (event) => emitSessionEvent(entry, event),
      });
      return;
    }
    const baseline = collectOpenTurn(entry);
    if (baseline.length === 0) entry.openTurn = false;
    emitBaselineEntries(baseline.map((event) => ({ session: entry, event })));
  };

  const discoverRuntimeSessions = (): void => {
    const files = listSessionLogFiles(sessionsRoot);
    if (files === undefined) {
      lastDiscoveryAt = now();
      return;
    }
    const current = new Set(files);
    for (const filePath of files) {
      if (sessions.has(filePath)) continue;
      try {
        addRuntimeSession(filePath);
      } catch (error) {
        warnOnce(`discover:${filePath}`, `接入 DSH 会话日志失败：${describeError(error)}`);
      }
    }
    for (const [filePath, entry] of [...sessions]) {
      if (current.has(filePath)) continue;
      sessions.delete(filePath);
      try {
        emitSessionEvent(entry, {
          type: 'turn/end',
          seq: entry.lastSeq + 1,
          time: now(),
          data: { reason: { kind: 'aborted' } },
        });
      } catch (error) {
        warnOnce(`remove:${filePath}`, `清理已删除会话失败：${describeError(error)}`);
      }
    }
    lastDiscoveryAt = now();
  };

  const cleanupStaleSessions = (): void => {
    const currentTime = now();
    for (const entry of sessions.values()) {
      if (!entry.openTurn || entry.activeJobs.size > 0) continue;
      if (currentTime - entry.lastEventTime <= staleTurnMs) continue;
      try {
        emitSessionEvent(entry, {
          type: 'turn/end',
          seq: entry.lastSeq + 1,
          time: currentTime,
          data: { reason: { kind: 'aborted' } },
        });
      } catch (error) {
        warnOnce(`stale:${entry.filePath}`, `清理陈旧工作状态失败：${describeError(error)}`);
      }
    }
  };

  const baselineNow = (): void => {
    if (!zstdAvailable || baselineDone) return;
    baselineDone = true;
    lastDiscoveryAt = now();
    const files = listSessionLogFiles(sessionsRoot) ?? [];
    const entries: BaselineEntry[] = [];
    for (const filePath of files) {
      try {
        const initial = readInitialSession(filePath);
        if (initial === undefined) continue;
        for (const event of initial.baseline) entries.push({ session: initial.entry, event });
      } catch (error) {
        warnOnce(`baseline:${filePath}`, `读取 DSH 会话日志失败：${describeError(error)}`);
      }
    }
    emitBaselineEntries(entries);
    if (sessions.size > 0) {
      logger.info(`会话工作状态：已接入 ${sessions.size} 个 DSH 会话日志，回放 ${entries.length} 条进行中事件`);
    }
  };

  const pollNow = (): void => {
    if (!zstdAvailable) return;
    if (!baselineDone) baselineNow();
    try {
      if (now() - lastDiscoveryAt >= discoveryIntervalMs) discoverRuntimeSessions();
      for (const entry of [...sessions.values()]) {
        try {
          entry.tail.poll({
            onHeader: (header) => {
              entry.header = header;
            },
            onEvent: (event) => emitSessionEvent(entry, event),
          });
        } catch (error) {
          warnOnce(`poll:${entry.filePath}`, `读取 DSH 会话日志失败：${describeError(error)}`);
        }
      }
      cleanupStaleSessions();
    } catch (error) {
      warnOnce('poll', `轮询 DSH 会话日志失败：${describeError(error)}`);
    }
  };

  const start = (): void => {
    if (!zstdAvailable) {
      logger.warn('会话工作状态：当前 Node 运行时不支持 zstd，无法读取 DSH 会话日志');
      return;
    }
    baselineNow();
    if (timer === null && pollIntervalMs > 0) {
      const handle = setInterval(pollNow, pollIntervalMs) as ReturnType<typeof setInterval> & {
        unref?: () => void;
      };
      handle.unref?.();
      timer = handle;
    }
  };

  const stop = (): void => {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };

  return {
    start,
    stop,
    baselineNow,
    pollNow,
    status: () => ({
      sessionsRoot,
      sessionCount: sessions.size,
      openTurns: [...sessions.values()].filter((entry) => entry.openTurn).length,
      lastError,
    }),
  };
}
