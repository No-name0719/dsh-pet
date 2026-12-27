/**
 * Windows 全屏应用探测子进程：随桌宠启动一个隐藏的 PowerShell，定时输出前台窗口、显示器与系统
 * 通知状态样本；主进程只读最近一次样本，不阻塞点击判定。
 * 探测失败、样本超时或子进程退出按「未全屏」降级（fail-open），并在稍后重启；stop() 后不再启动。
 * @module dsh-pet/runtime/electron-helper/win-fullscreen-watch
 */

'use strict';

const { spawn } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { fullscreenBlocksPoint } = require('./fullscreen-guard.js');

/** 最近一次样本超过这么久未更新即视为失效（ms）：子进程卡死时不能让宠物永久穿透。 */
const SAMPLE_STALE_MS = 3000;

/** 子进程意外退出后的重启延迟（ms）。 */
const RESTART_DELAY_MS = 5000;

/** 探测脚本相对本模块的文件名。 */
const PROBE_SCRIPT_NAME = 'win-fullscreen-probe.ps1';

/** 默认的 Windows PowerShell 路径；用绝对路径避免受 PATH 影响。 */
function defaultPowershellPath() {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  return join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/**
 * 读取探测脚本并编码成 PowerShell 的 `-EncodedCommand` 载荷。
 * 编码让 asar 打包后也能直接把脚本交给 PowerShell，不依赖外部文件路径；脚本保持纯 ASCII，
 * 因为 Windows PowerShell 5.1 会把无 BOM 的 UTF-8 注释按 ANSI 解码，可能吞掉换行。
 *
 * @param scriptPath - 探测脚本绝对路径。
 * @returns base64 编码的 UTF-16LE 脚本。
 */
function encodeProbeScript(scriptPath) {
  return Buffer.from(readFileSync(scriptPath, 'utf8'), 'utf16le').toString('base64');
}

/**
 * 创建 Windows 全屏探测提供者；start() 前不产生子进程，stop() 后不可复用。
 *
 * @param options.parentPid - 桌宠 helper 的 pid；脚本每几拍检查它，父进程消失后自行退出。
 * @param options.platform - 运行平台；非 win32 时 start() 不做任何事。
 * @param options.spawnImpl - 创建子进程的函数；测试注入。
 * @param options.now - 毫秒时钟；测试注入。
 * @param options.scriptPath - 探测脚本路径。
 * @param options.powershellPath - PowerShell 可执行文件路径。
 * @returns `{ start, stop, isBlocked }`：启动/停止探测与判定某个宠物中心点是否让位。
 */
function createWindowsFullscreenWatch(options = {}) {
  const parentPid = options.parentPid ?? process.pid;
  const platform = options.platform ?? process.platform;
  const spawnImpl = options.spawnImpl ?? spawn;
  const now = options.now ?? Date.now;
  const scriptPath = options.scriptPath ?? join(__dirname, PROBE_SCRIPT_NAME);
  const powershellPath = options.powershellPath ?? defaultPowershellPath();

  /** 当前探测子进程；null 表示未启动或已退出。 */
  let child = null;
  /** stop() 后永久停止；迟到的子进程事件据此自弃。 */
  let stopped = false;
  /** 子进程退出后的重启定时器。 */
  let restartTimer = null;
  /** stdout 行缓冲：JSON 行可能跨 chunk。 */
  let lineBuffer = '';
  /** 最近一次成功解析的样本与时间。 */
  let lastSample = null;
  let lastSampleAt = 0;
  /** 上次错误日志的时间与内容：重启失败不能无限刷日志。 */
  let lastFailureAt = 0;
  let lastFailureText = '';

  /** 同一错误 60 秒内只打一次；子进程反复重启时不刷屏。 */
  function reportFailure(text) {
    const current = now();
    if (text === lastFailureText && current - lastFailureAt < 60000) return;
    lastFailureText = text;
    lastFailureAt = current;
    console.error('[dsh-pet-desktop-helper] fullscreen-watch: ' + text);
  }

  /** 解析一行样本；非 JSON 行（PowerShell 编译告警等）直接忽略。 */
  function consumeLine(line) {
    const text = line.trim();
    if (!text) return;
    try {
      const sample = JSON.parse(text);
      if (!sample || typeof sample !== 'object' || typeof sample.state !== 'number') return;
      lastSample = sample;
      lastSampleAt = now();
    } catch {
      // 子进程 stdout 可能混入非样本行；保留上一份有效样本，直到它过期。
    }
  }

  /** 接收 stdout 的一段数据，按行交给解析器。 */
  function consumeStdout(chunk) {
    lineBuffer += chunk.toString('utf8');
    if (lineBuffer.length > 65536) lineBuffer = lineBuffer.slice(-65536);
    const lines = lineBuffer.split(/\r?\n/);
    lineBuffer = lines.pop() ?? '';
    for (const line of lines) consumeLine(line);
  }

  /** 清掉待执行的重启。 */
  function clearRestartTimer() {
    if (restartTimer === null) return;
    clearTimeout(restartTimer);
    restartTimer = null;
  }

  /** 子进程退出后的延迟重启；stop() 后不排程。 */
  function scheduleRestart() {
    if (stopped || restartTimer !== null) return;
    restartTimer = setTimeout(() => {
      restartTimer = null;
      spawnChild();
    }, RESTART_DELAY_MS);
    restartTimer.unref?.();
  }

  /** 子进程结束后的统一收尾：只处理当前子进程，旧事件的迟到通知忽略。 */
  function childGone(which, message) {
    if (which !== child) return;
    child = null;
    lastSample = null;
    lastSampleAt = 0;
    lineBuffer = '';
    if (message) reportFailure(message);
    scheduleRestart();
  }

  /** 拉起 PowerShell；脚本与父进程 pid 的传递方式见 win-fullscreen-probe.ps1。 */
  function spawnChild() {
    if (stopped || child || platform !== 'win32') return;
    let encoded;
    try {
      encoded = encodeProbeScript(scriptPath);
    } catch (error) {
      reportFailure('读取探测脚本失败: ' + (error && error.message ? error.message : String(error)));
      scheduleRestart();
      return;
    }
    let spawned;
    try {
      spawned = spawnImpl(
        powershellPath,
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, DSH_PET_FULLSCREEN_PARENT_PID: String(parentPid) },
        },
      );
    } catch (error) {
      reportFailure('启动探测子进程失败: ' + (error && error.message ? error.message : String(error)));
      scheduleRestart();
      return;
    }
    child = spawned;
    lineBuffer = '';
    spawned.stdout?.on('data', consumeStdout);
    spawned.stderr?.on('data', (chunk) => {
      const text = String(chunk).trim();
      if (text) reportFailure('探测脚本错误: ' + text.slice(0, 300));
    });
    spawned.on('error', (error) => {
      childGone(spawned, '探测子进程错误: ' + (error && error.message ? error.message : String(error)));
    });
    spawned.on('close', (code) => {
      childGone(spawned, code && code !== 0 ? '探测子进程退出 code=' + code : '探测子进程已退出');
    });
  }

  /** 开始探测；重复调用无副作用。 */
  function start() {
    if (stopped || child || restartTimer !== null) return;
    spawnChild();
  }

  /** 停止探测并终止子进程；之后 start() 无效。 */
  function stop() {
    if (stopped) return;
    stopped = true;
    clearRestartTimer();
    const running = child;
    child = null;
    lastSample = null;
    lastSampleAt = 0;
    lineBuffer = '';
    if (!running) return;
    try {
      running.kill();
    } catch {
      // 子进程已经退出；脚本也会在父进程消失后自行退出。
    }
  }

  /** 最近样本判定宠物中心是否需要让位；未启动、无样本或样本过期时返回 false。 */
  function isBlocked(point) {
    if (stopped || !lastSample) return false;
    if (now() - lastSampleAt > SAMPLE_STALE_MS) return false;
    return fullscreenBlocksPoint(lastSample, point, parentPid);
  }

  return { isBlocked, start, stop };
}

module.exports = {
  RESTART_DELAY_MS,
  SAMPLE_STALE_MS,
  createWindowsFullscreenWatch,
};
