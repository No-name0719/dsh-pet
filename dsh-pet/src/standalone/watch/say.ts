/**
 * 让桌宠说一句话：走本机 `/broadcast` 路由，和第三方投喂共用同一条写叶子链路。
 *
 * 不生成文案（由 ./look 给），不重试也不吞错（失败由调用方记进状态）。
 * 必须始终成立：只连回环地址、只带进程令牌，请求体里只有一句文本，不含任何屏幕内容。
 * @module dsh-pet/src/standalone/watch/say
 */
import { ROUTE_SEGMENT } from '../../shared/constants.ts';

/** 造投喂函数所需的依赖。 */
export interface BroadcastSayDeps {
  /** 本机服务的源地址（`http://127.0.0.1:<port>`）；服务就绪前返回空串。 */
  readonly origin: () => string;
  /** 进程令牌：写入端点必须带。 */
  readonly token: () => string;
}

/** 投喂失败时回给调用方的最短原因长度上限（防止把整段 HTML 塞进状态）。 */
const MAX_REASON_CHARS = 200;

/**
 * 造一个把文本投进指定宠物气泡的函数。
 *
 * `surface=any` 是刻意的：这一步只负责把话写进状态，念不念、显示在哪一端由配置决定，
 * 本函数不该因为「宠物只显示在浏览器」而被拒绝。
 *
 * @param deps - 地址与令牌来源。
 * @returns 发送成功返回，失败抛出可读错误。
 */
export function createBroadcastSay(deps: BroadcastSayDeps): (petId: string, text: string) => Promise<void> {
  return async (petId, text) => {
    const origin = deps.origin();
    if (origin === '') throw new Error('本机服务还没就绪');
    const url = `${origin}${ROUTE_SEGMENT}/broadcast?pet=${encodeURIComponent(petId)}&surface=any`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'x-dsh-pet-token': deps.token(), 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await response.json().catch(() => null)) as { ok?: unknown; message?: unknown } | null;
    if (response.ok && body?.ok === true) return;
    const reason = typeof body?.message === 'string' ? body.message : `HTTP ${response.status}`;
    throw new Error('投喂被拒绝：' + reason.slice(0, MAX_REASON_CHARS));
  };
}
