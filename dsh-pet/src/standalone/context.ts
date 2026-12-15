/**
 * 独立模式的伪 ctx：让插件的宿主半侧在 DSH 之外运行。
 *
 * 负责补齐 apply 需要的 Cordis 语义与降级替身，路由表仍由插件宿主半侧提供；
 * 不实现窗口逻辑，HTTP 边界由 ./server 提供。
 * 必须始终成立：替身只显式失败，effect 单项失败不拖垮整个插件。
 * @module dsh-pet/src/standalone/context
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

import {
  createLlmFacade,
  createOfflineLlm,
  type LocalImageResolver,
  type StandaloneModelService,
} from './llm-facade.ts';
import { createStandaloneAttachments, type StandaloneAttachments } from './attachments.ts';

/** 独立模式下余额路由报出的未登记服务商 id。 */
export const STANDALONE_PROVIDER = 'standalone';

/** 独立模式的日志接口，与插件对 ctx.logger 的使用面一致。 */
export interface StandaloneLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  debug(message: string): void;
}

/** 插件注册到 ctx.webServer 的一条路由。 */
export interface RegisteredRoute {
  /** prefix 或 exact，原样透传。 */
  kind: string;
  /** 路由路径；独立模式按它匹配，不硬编码前缀。 */
  path: string;
  /** 真实 Node HTTP handler，自行写响应头与正文。 */
  handler: (req: IncomingMessage, res: ServerResponse) => unknown;
}

/** 创建伪 ctx 的选项。 */
export interface StandaloneContextOptions {
  /** 端口或端口取值函数，用于拼桌面 Helper 的配置地址。 */
  port: number | (() => number);
  /** 日志出口。 */
  logger: StandaloneLogger;
  /** 路由收集数组；服务与 apply 共用同一个数组。 */
  routes?: RegisteredRoute[];
  /** 可选的 AI 服务，缺失时模型能力明确不可用。 */
  ai?: StandaloneModelService;
  /** 本地图片附件目录；缺省表示当前模式不支持对话发图（不提供 attachments 服务）。 */
  attachmentsRoot?: string;
  /** 给地址附加访问凭据的包装。 */
  authenticatedUrl?: (baseUrl: string) => string;
  /**
   * 关掉整个独立模式进程的能力（桌面 Helper 托盘的「退出」）。
   *
   * 只有独立模式提供：DSH 内的桌面模式不挂这个字段，关掉整个 DSH 不该由一只宠物决定。
   */
  shutdown?: (reason: string) => void;
}

/** 伪 ctx 与它的生命周期。 */
export interface StandaloneContext {
  /** 交给 apply 的伪 ctx。 */
  ctx: Record<string, unknown>;
  /** apply 期间注册的路由，按注册顺序。 */
  routes: RegisteredRoute[];
  /** 初始化期间被记录下来的异常，每项都已打日志。 */
  failures: string[];
  /** 向伪 ctx 上注册的本地监听器分发事件。 */
  emit(event: string, ...args: unknown[]): void;
  /** 释放全部 effect：停桌面 Helper、清周期定时器。 */
  dispose(): Promise<void>;
}

/**
 * webServer 替身：插件按前缀注册路由，独立模式的 server 再按同一份数组匹配。
 *
 * 端口用 getter 读取：服务先监听、端口确定之后才 apply，构造时取值会固定成 0。
 */
function createWebServer(routes: RegisteredRoute[], portOf: () => number) {
  return {
    get port(): number {
      return portOf();
    },
    register(spec: RegisteredRoute): () => void {
      routes.push({ kind: spec.kind, path: spec.path, handler: spec.handler });
      return () => {
        const index = routes.findIndex((route) => route.handler === spec.handler);
        if (index >= 0) routes.splice(index, 1);
      };
    },
  };
}

/**
 * Cordis 的 effect 语义：跑一次注册函数并收集它返回的释放函数。
 * 单项失败只记录并打日志，不让整个插件起不来。
 */
function createEffectRunner(
  disposers: Array<() => unknown>,
  failures: string[],
  logger: StandaloneLogger,
): (fn: () => unknown) => unknown {
  return (fn) => {
    try {
      const dispose = fn();
      if (typeof dispose === 'function') disposers.push(dispose as () => unknown);
      return dispose;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(message);
      logger.error(`初始化某项失败（已跳过）：${message}`);
      return undefined;
    }
  };
}

/**
 * Cordis 的 provide / get 语义：先查注册表，再回落到伪 ctx 自身的属性。
 * 独立模式把可选能力直接挂在伪 ctx 上，不回落会把本来就有的能力判成没有。
 */
function createServiceRegistry(services: Map<string, unknown>, attrs: () => Record<string, unknown>) {
  return {
    provide(name: string, value: unknown): () => void {
      services.set(name, value);
      return () => {
        if (services.get(name) === value) services.delete(name);
      };
    },
    get(name: string): unknown {
      const registered = services.get(name);
      if (registered !== undefined) return registered;
      return attrs()[name];
    },
  };
}

/**
 * 附件库 → 模型通道的图片解析器：读回字节并转成 base64。
 * 图片不在了就返回 `undefined`，由 llm-facade 报错——不能让模型对着空气回答。
 */
function localImageResolver(attachments: StandaloneAttachments): LocalImageResolver {
  return (attachmentId) => {
    const image = attachments.load(attachmentId);
    return image === undefined ? undefined : { mediaType: image.mediaType, data: image.bytes.toString('base64') };
  };
}

/**
 * 创建独立模式的伪 ctx。
 * @param options - 端口、日志器与可选的路由收集数组。
 * @returns 伪 ctx、路由列表、初始化失败记录与释放函数。
 */
export function createStandaloneContext(options: StandaloneContextOptions): StandaloneContext {
  const { logger, ai } = options;
  // 附件库只在给了目录时才挂：没有它时对话发图照旧报「当前模式不支持图片」。
  const attachments =
    options.attachmentsRoot === undefined ? undefined : createStandaloneAttachments(options.attachmentsRoot);
  const routes = options.routes ?? [];
  const failures: string[] = [];
  /** effect 释放函数，后注册先释放。 */
  const disposers: Array<() => unknown> = [];
  /** 通过 provide 挂出去的服务。 */
  const services = new Map<string, unknown>();
  /** 本地事件总线：DSH 宿主里由 Cordis 提供，独立模式用最小实现撑起 session/event。 */
  const listeners = new Map<string, Set<(...args: unknown[]) => unknown>>();
  let disposed = false;

  const portOf = (): number => (typeof options.port === 'function' ? options.port() : options.port);
  const webServer = createWebServer(routes, portOf);

  /** 注册本地事件监听；缺少监听器时返回空释放函数，兼容旧的无参调用。 */
  const on = (event?: unknown, listener?: unknown): (() => void) => {
    if (typeof event !== 'string' || typeof listener !== 'function') return () => {};
    const callback = listener as (...args: unknown[]) => unknown;
    let handlers = listeners.get(event);
    if (handlers === undefined) {
      handlers = new Set();
      listeners.set(event, handlers);
    }
    handlers.add(callback);
    return () => {
      handlers.delete(callback);
      if (handlers.size === 0) listeners.delete(event);
    };
  };

  /** 同步分发本地事件；单个监听器抛错只留日志，不影响其余监听器。 */
  const emit = (event: string, ...args: unknown[]): void => {
    const handlers = listeners.get(event);
    if (handlers === undefined) return;
    for (const handler of [...handlers]) {
      try {
        handler(...args);
      } catch (error) {
        logger.error(`事件监听失败（${event}）：${error instanceof Error ? error.message : String(error)}`);
      }
    }
  };

  const context: Record<string, unknown> = {
    effect: createEffectRunner(disposers, failures, logger),
    ...createServiceRegistry(services, () => context),
    /** 独立模式的 session/event 由 ./dsh-sessions 观察器经 emit 送入。 */
    on,
    emit,
    logger,
    webServer,
    connection: { authenticatedUrl: options.authenticatedUrl ?? ((baseUrl: string): string => baseUrl) },
    ...(ai
      ? {
          standaloneAi: {
            isReady: () => ai.isReady(),
            // 余额走独立模式自己的服务商与密钥：DSH 的 credential store 与账号服务在这里都不在场。
            balanceAuth: (provider?: string) => ai.balanceAuth(provider),
            // 语音专用密钥单独存：对话密钥属于用户选的任意服务商，不一定能用来调 DeepSeek 语音。
            deepseekKey: () => ai.deepseekKey(),
          },
        }
      : {}),
    // 托盘退出的能力开关：宿主路由只看这个字段在不在，停机实现由 cli.ts 提供。
    ...(options.shutdown ? { shutdownApp: options.shutdown } : {}),
    commands: { register: (): (() => void) => () => {} },
    agentDefaultModel: {
      currentSelection: (): { provider: string; model: string } =>
        ai?.currentSelection() ?? { provider: STANDALONE_PROVIDER, model: '' },
    },
    credentials: { resolve: async (): Promise<undefined> => undefined },
    // DSH 的附件服务在独立模式不在场，用本地图片库补上它的 PetImageSink 那一面。
    ...(attachments === undefined ? {} : { attachments }),
    llm: ai
      ? createLlmFacade(ai, attachments === undefined ? undefined : localImageResolver(attachments))
      : createOfflineLlm(),
  };

  return {
    ctx: context,
    routes,
    failures,
    emit,
    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      ai?.dispose();
      for (const dispose of disposers.splice(0).reverse()) {
        try {
          await dispose();
        } catch (error) {
          logger.warn(`释放某项失败：${error instanceof Error ? error.message : String(error)}`);
        }
      }
    },
  };
}
