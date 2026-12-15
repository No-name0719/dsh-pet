/**
 * 桌面 Helper 的会话状态存取：位置与活动限制按宠物 id 写入 pet-state.json。
 * 渲染端仍是运行时状态的唯一主人，本模块只做入口校验、去抖与原子落盘。
 * 写前重读文件并只替换本宠条目，独立 App 与 DSH Helper 并行时不会覆盖别的宠物。
 * @module dsh-pet/runtime/electron-helper/main/pet-state
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { dshHomeDir } = require('./user-data.js');

/** 状态文件版本；格式变化时递增，并在读取处迁移相邻旧版。 */
const STATE_VERSION = 1;
/** 与 main-config.jsonc 同目录，但不混进用户可编辑配置。 */
const STATE_FILE_NAME = 'pet-state.json';
/** 连续状态变化的合并窗口（ms）；位置只在落点提交时上报，不逐帧触发。 */
const SAVE_DEBOUNCE_MS = 200;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const round2 = (value) => Math.round(value * 100) / 100;

/**
 * 解析状态文件路径：独立模式跟随数据根，DSH 内 Helper 回落到 `<DSH_HOME>/dsh-pet`。
 *
 * @param {NodeJS.ProcessEnv} [env] - 环境变量，缺省 process.env。
 * @param {string} [home] - DSH 主目录，缺省按 env 推导。
 * @returns {string} 状态文件路径。
 */
function petStateFile(env = process.env, home = dshHomeDir(env)) {
  const dataRoot = env.DSH_PET_DATA_DIR || path.join(home, 'dsh-pet');
  return path.join(dataRoot, STATE_FILE_NAME);
}

/** 位置：宠物身体中心的屏幕坐标（与窗口落位同一口径）。 */
function normalizePosition(raw) {
  if (!isPlainObject(raw) || !isFiniteNumber(raw.x) || !isFiniteNumber(raw.y)) return null;
  return { x: round2(raw.x), y: round2(raw.y) };
}

/** 活动区域：屏幕坐标矩形；装不下宠物的尺寸留给渲染端结合当前尺寸判断。 */
function normalizeActivity(raw) {
  if (!isPlainObject(raw)) return null;
  if (raw.mode === 'fixed') return { mode: 'fixed' };
  if (raw.mode !== 'region' || !isPlainObject(raw.rect)) return null;
  const { x, y, width, height } = raw.rect;
  if (![x, y, width, height].every(isFiniteNumber) || width <= 0 || height <= 0) return null;
  return { mode: 'region', rect: { x: round2(x), y: round2(y), width: round2(width), height: round2(height) } };
}

/**
 * 校验并收窄单只宠物的状态；无有效字段时返回 null（表示该条目应删除）。
 *
 * @param {unknown} raw - 来自 IPC 或磁盘的对象。
 * @returns {{ position?: {x:number,y:number}, positionConfig?: string, activity?: object } | null} 合法状态。
 */
function normalizePetState(raw) {
  if (!isPlainObject(raw)) return null;
  const position = normalizePosition(raw.position);
  const positionConfig =
    typeof raw.positionConfig === 'string' && raw.positionConfig.length > 0 && raw.positionConfig.length <= 256
      ? raw.positionConfig
      : null;
  const activity = normalizeActivity(raw.activity);
  // 位置必须带配置指纹：缺指纹无法判断用户是否改过停靠配置，按不可恢复处理。
  const validPosition = position && positionConfig ? position : null;
  if (!validPosition && !activity) return null;
  const state = {};
  if (validPosition) {
    state.position = validPosition;
    state.positionConfig = positionConfig;
  }
  if (activity) state.activity = activity;
  return state;
}

/** 把文件内容收窄为当前版本的状态表；结构不符时返回 null。 */
function normalizeStateFile(raw) {
  if (!isPlainObject(raw) || raw.version !== STATE_VERSION || !isPlainObject(raw.pets)) return null;
  const pets = {};
  for (const [petId, value] of Object.entries(raw.pets)) {
    if (typeof petId !== 'string' || petId.length === 0 || petId.length > 256) continue;
    const state = normalizePetState(value);
    if (state) pets[petId] = state;
  }
  return { version: STATE_VERSION, pets };
}

function readDiskState(file, fileSystem, logger) {
  let text;
  try {
    text = fileSystem.readFileSync(file, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return { version: STATE_VERSION, pets: {} };
    logger.warn?.('[dsh-pet-desktop-helper] 读取会话状态失败:', String(error && error.message ? error.message : error));
    return { version: STATE_VERSION, pets: {} };
  }
  try {
    const parsed = normalizeStateFile(JSON.parse(text));
    if (parsed) return parsed;
    logger.warn?.('[dsh-pet-desktop-helper] 会话状态格式不符，按空状态处理');
  } catch (error) {
    logger.warn?.(
      '[dsh-pet-desktop-helper] 会话状态 JSON 损坏，按空状态处理:',
      String(error && error.message ? error.message : error),
    );
  }
  return { version: STATE_VERSION, pets: {} };
}

function writeDiskState(file, state, fileSystem) {
  fileSystem.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = file + '.' + process.pid + '.tmp';
  fileSystem.writeFileSync(temporary, JSON.stringify(state, null, 2) + '\n', 'utf8');
  try {
    fileSystem.renameSync(temporary, file);
  } catch (error) {
    try {
      fileSystem.unlinkSync(temporary);
    } catch {
      /* 临时文件删不掉时保留原始错误 */
    }
    throw error;
  }
}

/**
 * 创建状态仓库：启动时读一次供同步查询，写入经去抖后合并落盘。
 *
 * @param {object} options - 注入项。
 * @param {string} options.file - 状态文件绝对路径。
 * @param {object} [options.fs] - fs 兼容对象，测试可注入。
 * @param {{warn?: Function}} [options.logger] - 只使用 warn，避免污染正常日志。
 * @param {number} [options.debounceMs] - 写盘合并窗口（ms），缺省 200。
 * @returns {{ get: (petId: string) => object | null, save: (petId: string, state: unknown) => void, flush: () => boolean }} 仓库能力。
 */
function createPetStateStore(options) {
  if (!options || typeof options.file !== 'string' || options.file.length === 0) {
    throw new TypeError('pet-state store requires a file path');
  }
  const file = options.file;
  const fileSystem = options.fs || fs;
  const logger = options.logger || console;
  const debounceMs = Number.isFinite(options.debounceMs) ? Number(options.debounceMs) : SAVE_DEBOUNCE_MS;
  let cache = readDiskState(file, fileSystem, logger);
  /** 待落盘的本进程改动：petId → 状态（null 表示删除该条目）。 */
  const pending = new Map();
  let timer = null;

  function flush() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (pending.size === 0) return true;
    // 重读磁盘再合并：另一个 Helper 进程可能刚写过别的宠物，整份覆盖会把它们抹掉。
    const merged = readDiskState(file, fileSystem, logger);
    for (const [petId, state] of pending) {
      if (state) merged.pets[petId] = state;
      else delete merged.pets[petId];
    }
    try {
      writeDiskState(file, merged, fileSystem);
    } catch (error) {
      // 失败保留 pending，下一次状态变化或退出前 flush 再试，不能让桌宠因为写盘失败停摆。
      logger.warn?.(
        '[dsh-pet-desktop-helper] 写入会话状态失败:',
        String(error && error.message ? error.message : error),
      );
      return false;
    }
    pending.clear();
    cache = merged;
    return true;
  }

  function schedule() {
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      flush();
    }, debounceMs);
    timer.unref?.();
  }

  return {
    get(petId) {
      if (typeof petId !== 'string' || petId.length === 0) return null;
      return cache.pets[petId] || null;
    },

    save(petId, rawState) {
      if (typeof petId !== 'string' || petId.length === 0 || petId.length > 256) return;
      const state = normalizePetState(rawState);
      const current = cache.pets[petId] || null;
      if (JSON.stringify(state) === JSON.stringify(current)) return;
      if (state) cache.pets[petId] = state;
      else delete cache.pets[petId];
      pending.set(petId, state);
      schedule();
    },

    flush,
  };
}

module.exports = { STATE_VERSION, createPetStateStore, normalizePetState, petStateFile };
