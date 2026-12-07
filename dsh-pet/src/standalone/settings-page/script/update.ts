/**
 * 「更新版本」卡片：显示当前版本与已装标签，点「检查更新」才去查 fork 的 Release，
 * 发现新版本后可以一键下载、静默安装并重启桌宠。
 *
 * 只读写 /standalone-ai/update（GET 本地状态、POST 查远端）与 /standalone-ai/update/apply。
 * 卡片建一次、之后只改文本与可见性；所有文本都走 textContent。
 * 开发模式（源码跑）不提供安装按钮，只显示 why。
 * @module dsh-pet/src/standalone/settings-page/script/update
 */

/** 生成「更新版本」面板片段。 */
export function updateScript(): string {
  return `
const UPDATE_URL = '/standalone-ai/update';
const UPDATE_APPLY_URL = '/standalone-ai/update/apply';
const updateState = { status: null, check: null, busy: false };

async function updateRequest(method, path) {
  const response = await fetch(path, {
    method: method,
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: { 'X-DSH-Pet-Token': TOKEN },
  });
  if (!response.ok) {
    if (response.status === 403) throw new Error('打开凭据已失效。请从桌宠菜单重新打开设置。');
    if (response.status === 429) throw new Error('操作过于频繁，请稍等再试。');
    if (response.status === 503) throw new Error('当前模式不支持更新。');
    throw new Error('更新服务暂时不可用，请稍后重试。');
  }
  return response.json();
}

function formatSize(bytes) {
  if (!bytes || bytes <= 0) return '';
  const mb = bytes / 1048576;
  if (mb >= 1) return mb.toFixed(1) + ' MB';
  return Math.max(1, Math.round(bytes / 1024)) + ' KB';
}

function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

function formatDay(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (!isFinite(date.getTime())) return '';
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
}

/** 状态行：本地状态与最近一次检查的结论。 */
function paintUpdate() {
  const status = updateState.status;
  const line = byId('update-current');
  if (!status || !line) return;
  const installed = status.installedTag ? '已安装 ' + status.installedTag : '还没有安装记录';
  line.textContent = '当前版本 ' + status.currentVersion + '（' + installed + '）';
  const button = byId('update-check');
  button.disabled = updateState.busy || status.supported !== true;
  const install = byId('update-install');
  install.hidden = true;
  const detail = byId('update-detail');
  detail.hidden = true;
  const check = updateState.check;
  if (!check) {
    if (status.supported !== true) setStatus(byId('update-result'), status.reason, '');
    return;
  }
  if (check.error) {
    setStatus(byId('update-result'), check.error, 'error');
    return;
  }
  if (check.canUpdate && check.latest) {
    const size = check.latest.size ? '，' + formatSize(check.latest.size) : '';
    const day = formatDay(check.latest.publishedAt);
    setStatus(byId('update-result'), '发现新版本 ' + check.latest.tag + (day ? '（' + day + '）' : '') + size, 'ok');
    byId('update-version').textContent = check.latest.title || check.latest.tag;
    byId('update-notes').textContent = check.latest.notes || '（这次发布没有写更新说明）';
    detail.hidden = false;
    install.hidden = false;
    install.disabled = updateState.busy;
    return;
  }
  setStatus(byId('update-result'), '已经是最新版本。', 'ok');
}

async function checkUpdate() {
  if (updateState.busy) return;
  updateState.busy = true;
  paintUpdate();
  setStatus(byId('update-result'), '正在检查（GitHub 需要能直连或走代理）…');
  try {
    updateState.check = await updateRequest('POST', UPDATE_URL);
  } catch (error) {
    updateState.check = null;
    setStatus(byId('update-result'), (error && error.message) || String(error), 'error');
  } finally {
    updateState.busy = false;
    paintUpdate();
  }
}

async function applyUpdate() {
  if (updateState.busy) return;
  updateState.busy = true;
  const install = byId('update-install');
  install.disabled = true;
  byId('update-check').disabled = true;
  setStatus(byId('update-result'), '正在下载安装包，完成后会自动安装并重启桌宠…');
  try {
    const result = await updateRequest('POST', UPDATE_APPLY_URL);
    if (result && result.started === true) {
      setStatus(byId('update-result'), '开始安装 ' + result.tag + '，桌宠会在安装完成后自动重启，这一步别关进程。', 'ok');
      return;
    }
    setStatus(byId('update-result'), (result && result.error) || '更新没有开始，请稍后重试。', 'error');
  } catch (error) {
    setStatus(byId('update-result'), (error && error.message) || String(error), 'error');
  } finally {
    updateState.busy = false;
    install.disabled = false;
    byId('update-check').disabled = false;
  }
}

/** 建卡片：只建一次。 */
function buildUpdateCard() {
  const host = byId('update-card');
  if (!host) return;
  const checkButton = make('button', { type: 'button', class: 'btn', id: 'update-check', text: '检查更新' });
  checkButton.addEventListener('click', function () { void checkUpdate(); });
  const installButton = make('button', { type: 'button', class: 'btn primary', id: 'update-install', text: '下载并安装' });
  installButton.hidden = true;
  installButton.addEventListener('click', function () { void applyUpdate(); });
  host.append(
    card(
      '更新版本',
      '从 No-name0719/dsh-pet 的 Release 里取最新一版：下载安装包、静默安装后自动重启桌宠。检查会访问 GitHub，网络不通时会提示失败。',
      [
        make('p', { class: 'fieldHint', id: 'update-current', text: '正在读取当前版本…' }),
        make('div', { class: 'testRow' }, [checkButton, installButton]),
        make('div', { class: 'fieldHint', id: 'update-detail', hidden: true }, [
          make('p', { class: 'fieldHint' }, [
            make('strong', { text: '最新发布：' }),
            make('span', { id: 'update-version' }),
          ]),
          make('pre', { class: 'updateNotes', id: 'update-notes' }),
        ]),
        make('div', { class: 'footer' }, [
          make('p', { class: 'status', id: 'update-result', role: 'status', 'aria-live': 'polite' }),
        ]),
        make('p', {
          class: 'fineprint',
          text: '安装包来自 GitHub Release，只在下单后才会下载；安装脚本会在本轮进程退出后运行，装好再把你拉起来。',
        }),
      ],
    ),
  );
}

/** 面板接线：建卡片后读一次本地状态（不出网）。 */
function wireUpdateCard() {
  buildUpdateCard();
  updateRequest('GET', UPDATE_URL)
    .then(function (body) { updateState.status = body; paintUpdate(); })
    .catch(function (error) {
      const node = byId('update-result');
      if (node) setStatus(node, (error && error.message) || String(error), 'error');
    });
}
`;
}
