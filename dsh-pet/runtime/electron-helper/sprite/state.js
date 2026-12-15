/**
 * 桌面宠物的会话状态持久化：位置与活动限制的序列化、恢复与落盘触发。
 * 渲染端仍是唯一状态主人，主进程只按宠物 id 保存；恢复必须在首次 position() 之前完成，避免首帧闪回角落。
 * 位置按屏幕绝对坐标存，显示器布局变化时不会因虚拟桌面外接矩形变化而静默换屏；
 * 停靠配置（角落/边距）改过后，保存的位置按指纹判为过期并丢弃。
 * @module dsh-pet/runtime/electron-helper/sprite-state
 */
'use strict';

const round2 = (value) => Math.round(value * 100) / 100;

Object.assign(PetSprite.prototype, {
  /** 当前配置位置指纹：角落与边距；变化即视为用户要求重置保存位置。 */
  statePositionConfig() {
    const position = this.pet && this.pet.position;
    if (!position) return '';
    return [position.corner, position.marginX, position.marginY].join(':');
  },

  /** 保存位置的屏幕中心是否仍与某块工作区相交：允许半挂在屏边，整块屏被拔掉则放弃。 */
  statePositionVisible(center) {
    if (!Array.isArray(AREAS) || AREAS.length === 0) return true;
    return AREAS.some(
      (area) =>
        center.x + this.halfW > area.x &&
        center.x - this.halfW < area.x + area.width &&
        center.y + this.halfH > area.y &&
        center.y - this.halfH < area.y + area.height,
    );
  },

  /**
   * 启动时恢复保存的状态；必须在首次 position() 之前调用。
   *
   * @param {unknown} saved - 主进程读出的单宠状态（`{ position, positionConfig, activity }`）。
   */
  restoreState(saved) {
    this.stateNeedsCleanup = false;
    if (!saved || typeof saved !== 'object') return;
    if (saved.position && typeof saved.position === 'object') {
      const center = {
        x: toLocal(Number(saved.position.x)) - VIEW.x,
        y: toLocal(Number(saved.position.y)) - VIEW.y,
      };
      const sameConfig = saved.positionConfig === this.statePositionConfig();
      if (sameConfig && Number.isFinite(center.x) && Number.isFinite(center.y) && this.statePositionVisible(center)) {
        this.customPos = { rx: center.x / VIEW.w, ry: center.y / VIEW.h };
      } else {
        console.warn('[dsh-pet] 忽略不可用的保存位置 pet=' + this.pet.id);
        this.stateNeedsCleanup = true;
      }
    }
    if (saved.activity && typeof saved.activity === 'object') {
      const activity = saved.activity;
      if (activity.mode === 'fixed') {
        this.activity = { mode: 'fixed', rect: null };
      } else if (activity.mode === 'region' && activity.rect && typeof activity.rect === 'object') {
        const rect = this.activityRectFromScreen(activity.rect);
        const centerX = rect ? rect.x + rect.width / 2 : 0;
        const centerY = rect ? rect.y + rect.height / 2 : 0;
        // 区域中心都不在现有显示器上（副屏被拔掉）就丢弃，免得宠物被限制在看不见的地方。
        const stillDisplayed =
          rect && S.areaFitsPet(rect, this.size) && S.rectAtPoint(AREAS, centerX, centerY) !== null;
        if (stillDisplayed) {
          this.activity = { mode: 'region', rect };
        } else {
          console.warn('[dsh-pet] 忽略不可用的保存活动区域 pet=' + this.pet.id);
          this.stateNeedsCleanup = true;
        }
      } else {
        this.stateNeedsCleanup = true;
      }
    }
  },

  /** 生成主进程格式的快照：位置为身体中心屏幕坐标，区域为屏幕坐标矩形。 */
  stateSnapshot() {
    const snapshot = {
      position: {
        x: round2(toScreen(this.pos.x + this.halfW + VIEW.x)),
        y: round2(toScreen(this.pos.y + this.halfH + VIEW.y)),
      },
      positionConfig: this.statePositionConfig(),
      activity: null,
    };
    if (this.activity && this.activity.mode === 'fixed') {
      snapshot.activity = { mode: 'fixed' };
    } else if (this.activity && this.activity.mode === 'region' && this.activity.rect) {
      const rect = this.activity.rect;
      snapshot.activity = {
        mode: 'region',
        rect: {
          x: round2(toScreen(rect.x + VIEW.x)),
          y: round2(toScreen(rect.y + VIEW.y)),
          width: round2(toScreen(rect.width)),
          height: round2(toScreen(rect.height)),
        },
      };
    }
    return snapshot;
  },

  /**
   * 把当前状态交给主进程落盘。
   *
   * @param {{ position?: boolean }} [options] - position=false 表示删除保存的位置，只保留活动限制。
   */
  persistState(options = {}) {
    if (!window.petBridge || typeof window.petBridge.savePetState !== 'function') return;
    const snapshot = this.stateSnapshot();
    if (options.position === false) {
      delete snapshot.position;
      delete snapshot.positionConfig;
    }
    window.petBridge.savePetState(this.pet.id, snapshot);
  },

  /** 恢复阶段丢过无效字段时，等首次落位后写回清理后的状态，避免旧值以后复活。 */
  flushRestoreCleanup() {
    if (!this.stateNeedsCleanup) return;
    this.stateNeedsCleanup = false;
    this.persistState({ position: this.customPos !== null });
  },
});
