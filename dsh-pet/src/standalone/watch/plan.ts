/**
 * 看屏幕的宿主条件：读一次配置，给出宠物清单、模型通道与每只宠物的人设。
 *
 * 不决定调度节奏（见 ./service），也不发请求（见 ./look）。
 * 必须始终成立：读配置失败返回 undefined 并留一行日志，绝不猜一只宠物或一个模型。
 * @module dsh-pet/src/standalone/watch/plan
 */
import { findPetInstance, flattenPetList, readAllConfig } from '../../host/config.ts';
import { currentEnvironment } from '../../host/environment.ts';
import { composeSystemPrompt, petPersona } from '../../host/persona.ts';
import { type StandaloneLogger } from '../context.ts';
import { configPathsFor } from '../options.ts';
import { type WatchPlan } from './types.ts';

/** 造计划函数所需的依赖。 */
export interface WatchPlanDeps {
  /** DSH_HOME。 */
  readonly home: string;
  /** 包根：配置的三层都相对它解析。 */
  readonly root: string;
  /** 伪 ctx：模型通道与当前模型选择都挂在它上面。 */
  readonly ctx: Record<string, unknown>;
  /** 日志出口。 */
  readonly logger: StandaloneLogger;
}

/** 伪 ctx 上模型选择那条能力的最小形状。 */
interface SelectionSource {
  currentSelection(): { provider: string; model: string };
}

/**
 * 造一个「读一次生成条件」的函数。
 *
 * 每次观看都重新读：宠物是用户在配置页随时能改的，缓存会让「刚加的宠物看不见」。
 * 人设按宠物一次性算好放进 Map——它只依赖本次这份配置，没必要每只再去读一遍盘。
 *
 * @param deps - 数据目录、包根、伪 ctx 与日志。
 * @returns 每次调用返回最新条件；读不到时 undefined。
 */
export function createWatchPlan(deps: WatchPlanDeps): () => Promise<WatchPlan | undefined> {
  const paths = configPathsFor(deps.root, deps.home);
  return async () => {
    const llm = deps.ctx.llm as { stream(options: unknown): AsyncIterable<unknown> } | undefined;
    const source = deps.ctx.agentDefaultModel as SelectionSource | undefined;
    if (llm === undefined || typeof llm.stream !== 'function' || source === undefined) return undefined;
    try {
      const cfg = readAllConfig(paths);
      const pets = flattenPetList(cfg);
      // 环境（城市与天气）是网络往返，但只查一次且失败即空对象：人设里那句时间背景不该缺
      const env = await currentEnvironment();
      const systems = new Map<string, string>();
      for (const pet of pets) {
        const petId = String(pet.id ?? '');
        const found = findPetInstance(cfg, petId);
        if (!found) continue;
        systems.set(
          petId,
          composeSystemPrompt({
            prompt: petPersona(found.conf, found.pet),
            name: String(found.pet.name ?? ''),
            id: petId,
            now: new Date(),
            env,
          }),
        );
      }
      return {
        pets,
        llm,
        selection: source.currentSelection(),
        systemOf: (pet) => systems.get(String(pet.id ?? '')) ?? '',
      };
    } catch (error) {
      deps.logger.warn('看屏幕读配置失败：' + (error instanceof Error ? error.message : String(error)));
      return undefined;
    }
  };
}
