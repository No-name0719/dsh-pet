/**
 * 内置路由处理器：设置页、连通性自检与模型清单。
 *
 * 不负责分发与监听；请求体已由上层解析并限长。
 * 必须始终成立：设置页只回本机数据，绝不回显凭据。
 * @module dsh-pet/src/standalone/server/handlers
 */
import { publicSettings, validateSettings, type StandaloneSettingsService } from '../settings.ts';
import { type IncomingMessage, type ServerResponse } from 'node:http';
import { rejectRequest } from '../request-security.ts';
import type { ModelDiscoveryInput } from '../ai-provider/types.ts';
import type { ScreenWatchService } from '../watch/service.ts';
import type { UpdateService } from '../update/service.ts';
import { sendJson } from './respond.ts';

/** 写操作的一分钟窗口上限：设置保存与看屏幕配置共用同一条口径。 */
const WRITES_PER_MINUTE = 20;

/** 读完请求体并解析成 JSON；空体当作空对象。 */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    req.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
    req.once('end', resolve);
    req.once('error', reject);
  });
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

/** 只接受对象形态的草稿；数组、标量与 null 一律当未填。 */
function asDraft(body: unknown): ModelDiscoveryInput {
  return body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as ModelDiscoveryInput) : {};
}

/**
 * 创建设置读写处理器（GET 读，POST 存）。
 * @param ai - 设置服务。
 * @returns 处理请求的异步函数。
 */
export function settingsHandler(
  ai: StandaloneSettingsService | undefined,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  let windowStart = Date.now();
  let count = 0;
  return async (req, res) => {
    if (!ai) {
      rejectRequest(res, 503, '本机 AI 设置尚未就绪');
      return;
    }
    if (req.method === 'GET') {
      sendJson(res, 200, publicSettings(ai.getSettings()));
      return;
    }
    if (req.method !== 'POST') {
      rejectRequest(res, 405, '仅支持 GET 或 POST');
      return;
    }
    if (Date.now() - windowStart >= 60000) {
      windowStart = Date.now();
      count = 0;
    }
    count += 1;
    // 保存是重操作，按一分钟窗口限流，避免设置页反复重试打爆磁盘。
    if (count > WRITES_PER_MINUTE) {
      rejectRequest(res, 429, '保存过于频繁，请稍后再试');
      return;
    }
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      rejectRequest(res, 415, '请使用 JSON 保存设置');
      return;
    }
    try {
      const input = validateSettings(await readJsonBody(req));
      sendJson(res, 200, publicSettings(await ai.saveSettings(input)));
    } catch {
      rejectRequest(res, 400, '设置未保存：请检查接口地址、模型名称、密钥和数值范围');
    }
  };
}

/**
 * 创建连通性测试处理器（POST）。
 * @param ai - 设置服务。
 * @returns 处理请求的异步函数。
 */
export function testHandler(
  ai: StandaloneSettingsService | undefined,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    if (req.method !== 'POST') {
      rejectRequest(res, 405, '仅支持 POST');
      return;
    }
    try {
      const input = asDraft(await readJsonBody(req));
      if (ai?.testConnection) sendJson(res, 200, await ai.testConnection(input));
      else sendJson(res, 200, { ok: false, message: '当前环境未配置测试能力' });
    } catch {
      sendJson(res, 400, { ok: false, message: '请求格式无效' });
    }
  };
}

/**
 * 创建模型清单处理器（POST）。
 * @param ai - 设置服务。
 * @returns 处理请求的异步函数。
 */
export function modelsHandler(
  ai: StandaloneSettingsService | undefined,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    if (req.method !== 'POST') {
      rejectRequest(res, 405, '仅支持 POST');
      return;
    }
    if (!ai?.discoverModels) {
      sendJson(res, 200, { ok: false, code: 'input', message: '当前环境未配置模型清单能力' });
      return;
    }
    try {
      sendJson(res, 200, await ai.discoverModels(asDraft(await readJsonBody(req))));
    } catch {
      sendJson(res, 400, { ok: false, code: 'input', message: '请求格式无效' });
    }
  };
}

/**
 * 创建余额查询处理器（POST）。
 *
 * 服务商与密钥都取自已保存的设置，请求体不参与：避免调用方把密钥经查询接口再传一遍。
 * @param ai - 设置服务。
 * @returns 处理请求的异步函数。
 */
export function balanceHandler(
  ai: StandaloneSettingsService | undefined,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    if (req.method !== 'POST') {
      rejectRequest(res, 405, '仅支持 POST');
      return;
    }
    if (!ai?.queryBalance) {
      sendJson(res, 200, { ok: false, provider: '', reason: 'unsupported' });
      return;
    }
    try {
      sendJson(res, 200, await ai.queryBalance());
    } catch {
      sendJson(res, 200, { ok: false, provider: '', reason: 'fetch-error', message: '余额查询失败' });
    }
  };
}

/**
 * 创建看屏幕配置的处理器（GET 读配置与状态，POST 存配置）。
 *
 * 配置里没有任何秘密，所以响应原样回整份配置；状态只含时刻、宠物 id 与最近那句话。
 * @param watch - 看屏幕服务；缺省表示当前模式没有这项能力。
 * @returns 处理请求的异步函数。
 */
export function watchHandler(
  watch: ScreenWatchService | undefined,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  let windowStart = Date.now();
  let count = 0;
  return async (req, res) => {
    if (!watch) {
      rejectRequest(res, 503, '当前模式不支持看屏幕');
      return;
    }
    if (req.method === 'GET') {
      sendJson(res, 200, { ok: true, config: watch.getConfig(), status: watch.status() });
      return;
    }
    if (req.method !== 'POST') {
      rejectRequest(res, 405, '仅支持 GET 或 POST');
      return;
    }
    if (Date.now() - windowStart >= 60000) {
      windowStart = Date.now();
      count = 0;
    }
    count += 1;
    if (count > WRITES_PER_MINUTE) {
      rejectRequest(res, 429, '保存过于频繁，请稍后再试');
      return;
    }
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      rejectRequest(res, 415, '请使用 JSON 保存配置');
      return;
    }
    try {
      const config = watch.saveConfig(await readJsonBody(req));
      sendJson(res, 200, { ok: true, config, status: watch.status() });
    } catch {
      rejectRequest(res, 400, '配置未保存：请检查间隔（60 秒–1 天）与截图长边（320–2560）');
    }
  };
}

/**
 * 创建「立刻看一眼」的处理器（POST，无请求体）。
 *
 * 失败也回 200：结论里的 ok / reason 才是结果，HTTP 状态只表达「请求能不能处理」。
 * @param watch - 看屏幕服务；缺省表示当前模式没有这项能力。
 * @returns 处理请求的异步函数。
 */
export function watchLookHandler(
  watch: ScreenWatchService | undefined,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    if (req.method !== 'POST') {
      rejectRequest(res, 405, '仅支持 POST');
      return;
    }
    if (!watch) {
      sendJson(res, 200, { ok: false, reason: 'unsupported', message: '当前模式不支持看屏幕' });
      return;
    }
    try {
      sendJson(res, 200, { ...(await watch.lookNow()), status: watch.status() });
    } catch {
      sendJson(res, 200, { ok: false, reason: 'generate-error', message: '看屏幕失败', status: watch.status() });
    }
  };
}

/** 检查更新的出网请求上限：一分钟十次，够手动连点，又不至于把 GitHub 打爆。 */
const UPDATE_CHECKS_PER_MINUTE = 10;

/** 两次安装之间的最小间隔（毫秒）：安装要退出进程，短时间重复请求只该被拒。 */
const UPDATE_APPLY_COOLDOWN_MS = 30_000;

/**
 * 创建「更新版本」的处理器：GET 只回本地状态（不发网络），POST 才去查远端。
 *
 * 页面打开时不自动出网，符合「点检查更新才查」的约定；失败也回 200，
 * 能不能更新写在 canUpdate / error 里，HTTP 状态只表达请求本身能不能处理。
 * @param update - 更新服务；缺省表示当前模式没有这项能力。
 * @returns 处理请求的异步函数。
 */
export function updateHandler(
  update: UpdateService | undefined,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  let windowStart = Date.now();
  let count = 0;
  return async (req, res) => {
    if (!update) {
      rejectRequest(res, 503, '当前模式不支持更新检查');
      return;
    }
    if (req.method === 'GET') {
      sendJson(res, 200, update.status());
      return;
    }
    if (req.method !== 'POST') {
      rejectRequest(res, 405, '仅支持 GET 或 POST');
      return;
    }
    if (Date.now() - windowStart >= 60000) {
      windowStart = Date.now();
      count = 0;
    }
    count += 1;
    if (count > UPDATE_CHECKS_PER_MINUTE) {
      rejectRequest(res, 429, '检查过于频繁，请稍后再试');
      return;
    }
    try {
      sendJson(res, 200, await update.check());
    } catch {
      const status = update.status();
      sendJson(res, 200, { ...status, canUpdate: false, error: '检查更新失败，请稍后重试。' });
    }
  };
}

/**
 * 创建「下载并安装」的处理器（POST，无请求体）。
 *
 * 成功后应用会在约 1.5 秒后退出、由安装脚本重启；响应必须先发出再退出。
 * @param update - 更新服务；缺省表示当前模式没有这项能力。
 * @returns 处理请求的异步函数。
 */
export function updateApplyHandler(
  update: UpdateService | undefined,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  let lastApply = 0;
  return async (req, res) => {
    if (!update) {
      rejectRequest(res, 503, '当前模式不支持更新');
      return;
    }
    if (req.method !== 'POST') {
      rejectRequest(res, 405, '仅支持 POST');
      return;
    }
    const now = Date.now();
    if (now - lastApply < UPDATE_APPLY_COOLDOWN_MS) {
      sendJson(res, 200, { started: false, tag: '', error: '刚刚已经点过一次了，等安装结束再试。' });
      return;
    }
    lastApply = now;
    try {
      sendJson(res, 200, await update.apply());
    } catch {
      sendJson(res, 200, { started: false, tag: '', error: '更新失败，请稍后重试。' });
    }
  };
}
