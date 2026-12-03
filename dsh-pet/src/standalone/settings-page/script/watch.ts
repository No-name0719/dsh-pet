/**
 * 「看屏幕」卡片：独立应用自己的抓屏开关、间隔区间与手动触发。
 *
 * 只读写 /standalone-ai/watch 这一条本机接口；不抓屏、不生成，也不碰 AI 服务商的配置
 * （模型就用「模型连接」里那一份）。
 * 卡片建一次、之后只改值：重建会把用户正在输入的焦点丢掉。
 * 所有文本都走 textContent，配置值不会被当成标记执行。
 * @module dsh-pet/src/standalone/settings-page/script/watch
 */

/** 卡片需要的边界与默认值，全部由装配入口从源码常量注入。 */
export interface WatchScriptConsts {
  /** 间隔下限（秒）。 */
  readonly minIntervalSec: number;
  /** 间隔上限（秒）。 */
  readonly maxIntervalSec: number;
  /** 截图长边下限（像素）。 */
  readonly minSide: number;
  /** 截图长边上限（像素）。 */
  readonly maxSide: number;
  /** 出厂默认值（用于首帧与非法输入的兜底）。 */
  readonly defaults: {
    readonly enable: boolean;
    readonly intervalMinSec: number;
    readonly intervalMaxSec: number;
    readonly petId: string;
    readonly prompt: string;
    readonly maxSide: number;
  };
}

/** 生成「看屏幕」面板片段。 */
export function watchScript(consts: WatchScriptConsts): string {
  return `
const WATCH_URL = '/standalone-ai/watch';
const WATCH_LOOK_URL = '/standalone-ai/watch/look';
const WATCH_BOUNDS = ${JSON.stringify({
    minIntervalSec: consts.minIntervalSec,
    maxIntervalSec: consts.maxIntervalSec,
    minSide: consts.minSide,
    maxSide: consts.maxSide,
  })};
const WATCH_DEFAULTS = ${JSON.stringify(consts.defaults)};

/** 服务端回的最新配置（草稿）与运行状态。 */
const watch = { draft: null, status: null };

async function watchRequest(method, path, body) {
  const response = await fetch(path, {
    method: method,
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: body
      ? { 'X-DSH-Pet-Token': TOKEN, 'Content-Type': 'application/json' }
      : { 'X-DSH-Pet-Token': TOKEN },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    if (response.status === 403) throw new Error('打开凭据已失效。请从桌宠菜单重新打开设置。');
    if (response.status === 429) throw new Error('保存过于频繁，请稍等一分钟再试。');
    if (response.status === 503) throw new Error('当前模式不支持看屏幕。');
    throw new Error('看屏幕设置未能保存，请稍后重试。');
  }
  return response.json();
}

/** 把毫秒时刻写成 HH:MM；取不到就画一个破折号。 */
function clockText(ms) {
  const date = new Date(ms);
  if (!isFinite(date.getTime())) return '—';
  const pad = function (n) { return n < 10 ? '0' + n : String(n); };
  return pad(date.getHours()) + ':' + pad(date.getMinutes());
}

/** 状态行文案：开关、下一拍、最近一次的结果或失败原因。 */
function describeWatchStatus(status) {
  if (!status) return '';
  if (status.supported !== true) return '当前模式没有屏幕可看：抓屏只在桌面应用里可用。';
  const parts = [];
  if (status.enabled !== true) parts.push('已关闭');
  else if (status.scheduled === true && status.nextAt) parts.push('下一拍 ' + clockText(status.nextAt));
  else parts.push('已开启');
  if (status.lastError) parts.push('上次失败：' + status.lastError);
  else if (status.lastText) parts.push('上次 ' + clockText(status.lastAt) + '：' + status.lastText);
  return parts.join(' · ');
}

function paintWatchStatus() {
  const node = byId('watch-status');
  if (!node) return;
  setStatus(node, describeWatchStatus(watch.status), watch.status && watch.status.lastError ? 'error' : '');
}

/** 把配置值写进控件（只在首次加载与保存成功后调用，避免打断输入）。 */
function paintWatchValues() {
  const draft = watch.draft;
  if (!draft) return;
  byId('watch-enable').checked = draft.enable === true;
  byId('watch-min').value = String(draft.intervalMinSec);
  byId('watch-max').value = String(draft.intervalMaxSec);
  byId('watch-side').value = String(draft.maxSide);
  byId('watch-pet').value = draft.petId || '';
  byId('watch-prompt').value = draft.prompt || '';
}

/** 收集控件里的值：越界一律夹回区间，间隔反过来时把上限抬到下限。 */
function collectWatch() {
  const min = Math.round(
    clampNumber(byId('watch-min').value, WATCH_BOUNDS.minIntervalSec, WATCH_BOUNDS.maxIntervalSec, WATCH_DEFAULTS.intervalMinSec),
  );
  const max = Math.max(
    min,
    Math.round(
      clampNumber(byId('watch-max').value, WATCH_BOUNDS.minIntervalSec, WATCH_BOUNDS.maxIntervalSec, WATCH_DEFAULTS.intervalMaxSec),
    ),
  );
  return {
    enable: byId('watch-enable').checked === true,
    intervalMinSec: min,
    intervalMaxSec: max,
    petId: byId('watch-pet').value.trim(),
    prompt: byId('watch-prompt').value,
    maxSide: Math.round(
      clampNumber(byId('watch-side').value, WATCH_BOUNDS.minSide, WATCH_BOUNDS.maxSide, WATCH_DEFAULTS.maxSide),
    ),
  };
}

/** 用一份响应刷新草稿、状态与界面。 */
function applyWatch(body) {
  if (!body) return;
  if (body.config) watch.draft = body.config;
  if (body.status !== undefined) watch.status = body.status;
  paintWatchValues();
  paintWatchStatus();
}

async function saveWatch() {
  const button = byId('watch-save');
  const status = byId('watch-status');
  button.disabled = true;
  setStatus(status, '正在保存到本机…');
  try {
    applyWatch(await watchRequest('POST', WATCH_URL, collectWatch()));
    setStatus(status, describeWatchStatus(watch.status), 'ok');
    markDirty(false);
  } catch (error) {
    setStatus(status, error && error.message ? error.message : String(error), 'error');
  } finally {
    button.disabled = false;
  }
}

async function lookNow() {
  const button = byId('watch-look');
  const buttonResult = byId('watch-look-result');
  button.disabled = true;
  setStatus(buttonResult, '正在看一眼，稍等…');
  try {
    const body = await watchRequest('POST', WATCH_LOOK_URL);
    if (body && body.ok === true) {
      setStatus(buttonResult, '✓ ' + body.text, 'ok');
      watch.status = body.status || watch.status;
    } else {
      setStatus(buttonResult, '✗ ' + ((body && (body.message || body.reason)) || '没看到什么'), 'error');
      watch.status = (body && body.status) || watch.status;
    }
    paintWatchStatus();
  } catch (error) {
    setStatus(buttonResult, '✗ ' + (error && error.message ? error.message : String(error)), 'error');
  } finally {
    button.disabled = false;
  }
}

/** 建卡片：只建一次，之后靠 paintWatchValues / paintWatchStatus 改值。 */
function buildWatchCard() {
  const host = byId('watch-card');
  if (!host) return;
  const lookResult = make('span', { class: 'status', id: 'watch-look-result', role: 'status', 'aria-live': 'polite' });
  const lookButton = make('button', { type: 'button', class: 'btn', id: 'watch-look', text: '立即看一次' });
  lookButton.addEventListener('click', function () { void lookNow(); });
  const saveButton = make('button', { type: 'button', class: 'btn primary', id: 'watch-save', text: '保存' });
  saveButton.addEventListener('click', function () { void saveWatch(); });
  host.append(
    card(
      '看屏幕',
      '每隔一段随机时间看一眼屏幕，让桌宠就着主人正在做的事说一句。关掉时一个请求都不发。',
      [
        toggleRow(
          'watch-enable',
          '看屏幕',
          '打开后才会抓屏；抓到的画面只在内存里交给「模型连接」里配置的那家服务商。',
          WATCH_DEFAULTS.enable,
          function (value) { if (watch.draft) watch.draft.enable = value; },
        ),
        numberField(
          'watch-min',
          '间隔下限（秒）',
          WATCH_DEFAULTS.intervalMinSec,
          function (value) { if (watch.draft) watch.draft.intervalMinSec = value; },
          { min: WATCH_BOUNDS.minIntervalSec, max: WATCH_BOUNDS.maxIntervalSec, step: 30, hint: '每一拍在下限与上限之间随机取一个间隔，不是固定周期。' },
        ),
        numberField(
          'watch-max',
          '间隔上限（秒）',
          WATCH_DEFAULTS.intervalMaxSec,
          function (value) { if (watch.draft) watch.draft.intervalMaxSec = value; },
          { min: WATCH_BOUNDS.minIntervalSec, max: WATCH_BOUNDS.maxIntervalSec, step: 30 },
        ),
        textField(
          'watch-pet',
          '说给哪只宠物',
          WATCH_DEFAULTS.petId,
          function (value) { if (watch.draft) watch.draft.petId = value; },
          { maxLength: 120, placeholder: '留空 = 第一只出现在桌面的宠物' },
        ),
        textField(
          'watch-prompt',
          '附加要求',
          WATCH_DEFAULTS.prompt,
          function (value) { if (watch.draft) watch.draft.prompt = value; },
          { maxLength: 1000, placeholder: '留空 = 只看一眼、随口一句（20 字以内）', hint: '会拼在内置指令之后，例如「只吐槽代码，不要说别的」。' },
        ),
        numberField(
          'watch-side',
          '截图长边（像素）',
          WATCH_DEFAULTS.maxSide,
          function (value) { if (watch.draft) watch.draft.maxSide = value; },
          { min: WATCH_BOUNDS.minSide, max: WATCH_BOUNDS.maxSide, step: 64, hint: '越小越省流量，屏幕上的小字也越糊。' },
        ),
        make('div', { class: 'testRow' }, [lookButton, lookResult]),
        make('p', {
          class: 'fineprint',
          text: '开启后每一拍都会把当时的整屏画面（缩到上面那个长边）发给「模型连接」里选定的服务商；画面不写文件、也不经过任何中转。',
        }),
        make('div', { class: 'footer' }, [
          make('p', { class: 'status', id: 'watch-status', role: 'status', 'aria-live': 'polite' }),
          saveButton,
        ]),
      ],
    ),
  );
}

/** 面板接线：建卡片后读一次配置。 */
function wireWatchPanel() {
  buildWatchCard();
  watchRequest('GET', WATCH_URL)
    .then(function (body) { applyWatch(body); })
    .catch(function (error) {
      const node = byId('watch-status');
      setStatus(node, (error && error.message) || String(error), 'error');
    });
}
`;
}
