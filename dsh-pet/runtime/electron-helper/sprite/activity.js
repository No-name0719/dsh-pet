/**
 * 活动范围限制：固定当前位置（只停随机链的自主走位）、把全部位移夹进用户框出的桌面矩形，
 * 或取消限制。
 *
 * PetSprite 由 sprite.js 定义，本文件只往原型上挂方法，必须在其后加载。
 * 状态由 sprite/state.js 持久化，重开应用或「重载配置」后由它恢复。
 * 框选结果由主进程的全屏框选层经 pet:activity-area 送回；屏幕坐标在这里换算成视口坐标。
 * @module dsh-pet/runtime/electron-helper/sprite-activity
 */
'use strict';

/** 设置类反馈气泡的展示时长（ms）：比默认 10s 短，看一眼就够。 */
const ACTIVITY_BUBBLE_MS = 3000;

Object.assign(PetSprite.prototype, {
  /** 当前区域限制的矩形（视口坐标）；没有区域限制时 null。 */
  activityRegion() {
    return this.activity && this.activity.mode === 'region' ? this.activity.rect : null;
  },

  /** 是否「固定当前位置」：只停随机链的自主走位，拖拽、抛掷与菜单点播照常。 */
  activityFixed() {
    return !!(this.activity && this.activity.mode === 'fixed');
  },

  /** 区域限制下包围盒左上角的允许范围；不限或固定时 null。 */
  activityBounds() {
    const rect = this.activityRegion();
    return rect ? S.activityBounds(rect, this.size, this.sideAllow) : null;
  },

  /** 设置类反馈：弹一句短气泡，不换动画（与睡觉拒绝台词同一条展示路径）。 */
  sayActivity(text) {
    this.showWhisper(text, undefined, undefined, ACTIVITY_BUBBLE_MS, false);
  },

  /**
   * 「固定当前位置」：停掉正在进行的漫游，把落点写成会话位置，让随机链不再自己走开。
   *
   * 拖拽 / 抛掷 / 菜单点播都是显式动作，不拦——「固定」只针对随机链里的「自己走开」。
   * 写成会话位置是为了让显示器热插拔触发的 relayout 按这条还原，而不是按配置角落重摆一次。
   */
  setActivityFixed() {
    this.activity = { mode: 'fixed', rect: null };
    this.stopMove();
    this.customPos = { rx: (this.pos.x + this.halfW) / VIEW.w, ry: (this.pos.y + this.halfH) / VIEW.h };
    console.log('[dsh-pet] 活动限制：固定当前位置 pet=' + this.pet.id);
    this.sayActivity('好，我就待在这儿');
    this.persistState();
  },

  /** 「取消限制」：回到按显示器工作区并集自由活动。 */
  clearActivity() {
    if (!this.activity) {
      this.sayActivity('本来就没有限制');
      return;
    }
    this.activity = null;
    console.log('[dsh-pet] 活动限制：已取消 pet=' + this.pet.id);
    this.sayActivity('活动范围不再限制');
    this.persistState();
  },

  /** 「选择活动范围」：请主进程弹出全屏框选层；矩形经 pet:activity-area 回来（见 applyActivityArea）。 */
  requestActivitySelect() {
    if (!window.petBridge || typeof window.petBridge.selectActivityArea !== 'function') {
      console.warn('[dsh-pet] 当前环境不支持框选活动范围 pet=' + this.pet.id);
      this.sayActivity('这个环境不能框选');
      return;
    }
    console.log('[dsh-pet] 活动限制：开始框选 pet=' + this.pet.id);
    window.petBridge.selectActivityArea();
  },

  /**
   * 框选结果（屏幕坐标）→ 视口坐标；字段非法时返回 null。
   *
   * 恢复保存的区域与用户新框选共用这一处换算，避免两边的原点/缩放口径写反。
   *
   * @param {unknown} raw - `{ x, y, width, height }`（屏幕坐标，CSS 像素）。
   * @returns {{ x: number, y: number, width: number, height: number } | null} 视口坐标矩形。
   */
  activityRectFromScreen(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const x = Number(raw.x);
    const y = Number(raw.y);
    const width = Number(raw.width);
    const height = Number(raw.height);
    if (![x, y, width, height].every(Number.isFinite)) return null;
    return { x: toLocal(x) - VIEW.x, y: toLocal(y) - VIEW.y, width: toLocal(width), height: toLocal(height) };
  },

  /**
   * 框选结果：屏幕坐标 → 视口坐标，校验尺寸后生效。
   *
   * 装不下宠物的区域不生效：直接说一句「太小」比默默把宠物夹成一条线好。
   * 当前落点可能不在新区里，就地夹进去，别等下一次位移才生效。
   *
   * @param payload - 主进程送来的 `{ rect: { x, y, width, height } }`（屏幕坐标，CSS 像素）。
   */
  applyActivityArea(payload) {
    // 先挡住「没有 rect」：Number(null) === 0，直接转数会把一个空载荷当成 0×0 的矩形
    const raw = payload && payload.rect && typeof payload.rect === 'object' ? payload.rect : null;
    if (!raw) return;
    // 屏幕坐标 → 与 VIEW 同系的视口坐标：与 applyDeskGeometry 导入桌面几何的换算同一口径
    const rect = this.activityRectFromScreen(raw);
    if (!rect) return;
    if (!S.areaFitsPet(rect, this.size)) {
      console.warn('[dsh-pet] 活动限制：范围装不下宠物 pet=' + this.pet.id + ' ' + JSON.stringify(rect));
      this.sayActivity('范围太小了，再圈大一点');
      return;
    }
    this.activity = { mode: 'region', rect };
    this.stopThrow();
    this.stopMove();
    this.sendBounds(this.pos.x, this.pos.y);
    console.log('[dsh-pet] 活动限制：已设定区域 pet=' + this.pet.id + ' ' + JSON.stringify(rect));
    this.sayActivity('活动范围定好了');
    this.persistState();
  },
});
