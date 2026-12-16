/**
 * 独立操作パネル UI ロジック（ES Modules）
 *
 * 主な安全設計:
 * - 初期化完了前およびコマンド実行中は全操作コントロールを無効化して誤操作・競合を防止
 * - カウントダウン期限超過時は時刻スロットリング（5000ms間隔）で再同期し、無限ループと永久固着を両方解消
 * - applySettings では並び順が実際に変わった場合のみ DOM を移動し、<select> 等のフォーカス飛びを防止
 * - intervalSelect の連打レース保護および自動更新フィードバックのタイムスタンプ判定に対応
 */

import {
  DEFAULT_REFRESH_SEC,
  PANEL_ACTIONS,
  REFRESH_OPTIONS,
  SESSION_KEYS,
  STORAGE_KEY,
  getPanelActionDesc,
  getPanelActionLabel,
  getRefreshOptionLabel,
  isRequiredPanelAction,
} from '../shared/constants.js';
import { applyDocumentI18n, t } from '../shared/i18n.js';
import { escapeHtml, renderIcon } from '../shared/icons.js';
import { parseSettingsWithReport } from '../shared/settings.js';

applyDocumentI18n(document, 'panel_page_title');

/** カウントダウン超過中のステータス再同期スロットル間隔（ミリ秒） */
const OVERDUE_SYNC_INTERVAL_MS = 5000;

/** パネル起動時刻（再起動前の古い自動更新フィードバックを誤表示しないための基準時刻） */
const panelBootAt = Date.now();

const $ = (sel) => document.querySelector(sel);
const container = $('#panelContainer');
const feedbackEl = $('#feedback');
const emptyEl = $('#empty');
const emptyOpenSettingsBtn = $('#emptyOpenSettingsBtn');
const panelStatusEl = $('#panelStatus');
const statusDotEl = $('#statusDot');

/** バックグラウンド（Service Worker）へ安全にメッセージを送信する */
const sendMessage = (type, payload = {}) =>
  chrome.runtime
    .sendMessage({ type, payload })
    .then((r) => r || { ok: false, error: t('panel_err_no_response') })
    .catch((err) => ({ ok: false, error: err.message }));

/** ステータスメッセージを表示し、エラー時は赤文字クラスを切り替える */
function setFeedback(text, isError = false) {
  const msg = text || '';
  feedbackEl.textContent = msg;
  feedbackEl.classList.toggle('is-error', Boolean(isError && msg));
}

let countdownTimer = null;
let deadline = 0;
let nextOverdueSyncAt = 0;
let currentInterval = DEFAULT_REFRESH_SEC;
let committedInterval = DEFAULT_REFRESH_SEC;
let intervalReqSeq = 0;
let intervalUpdating = false;
let initializing = true;
let inFlight = false;
let isLaunching = false;
let lastOpenCount = 0;
let autoRequestSeq = 0;
let autoPending = false;
let lastAutoFeedback = '';
let lastAutoFeedbackAt = 0;
let lastRenderedAutoText = t('panel_auto_state_paused');
let statusRefreshPromise = null;
let pendingStatusRefresh = false;
let statusDebounceTimer = null;
let openingPollTimer = null;

const actionNodes = new Map();

/* ==================== 操作パネル要素の構築 ==================== */
for (const action of PANEL_ACTIONS) {
  const actionLabel = getPanelActionLabel(action);
  const actionDesc = getPanelActionDesc(action);
  if (action.id === 'autoRefresh') {
    const section = document.createElement('section');
    section.className = 'auto-box';
    section.title = actionDesc;
    section.innerHTML = `
      <div class="auto-head">
        ${renderIcon(action.icon)}
        <strong>${escapeHtml(actionLabel)}</strong>
        <label class="switch">
          <input type="checkbox" id="autoToggle" aria-label="${escapeHtml(t('panel_auto_toggle_aria'))}">
          <span></span>
        </label>
      </div>
      <select id="intervalSelect" aria-label="${escapeHtml(t('panel_auto_interval_aria'))}">
        ${REFRESH_OPTIONS.map((o) => `<option value="${o.value}">${escapeHtml(getRefreshOptionLabel(o))}</option>`).join('')}
      </select>
      <small id="autoState" class="auto-state">${escapeHtml(t('panel_auto_state_paused'))}</small>
      <small id="shortWarn" class="short-warn" hidden>${escapeHtml(t('panel_auto_short_warn'))}</small>
    `;
    actionNodes.set(action.id, section);
    container.append(section);
  } else {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `command${action.id === 'closeAll' ? ' danger' : ''}`;
    btn.title = actionDesc;
    btn.innerHTML = renderIcon(action.icon);
    const span = document.createElement('span');
    span.textContent = actionLabel;
    btn.append(span);
    actionNodes.set(action.id, btn);
    container.append(btn);
  }
}

const autoToggle = $('#autoToggle');
const intervalSelect = $('#intervalSelect');
const autoStateEl = $('#autoState');
const shortWarnEl = $('#shortWarn');
const autoBoxEl = actionNodes.get('autoRefresh');

/** 自動更新ステータス文字列を差分比較付きで描画する（同一テキスト時の再レイアウトを抑止） */
function renderAutoStateText(nextText) {
  if (nextText === lastRenderedAutoText) return;
  lastRenderedAutoText = nextText;
  autoStateEl.textContent = nextText;
}

/** 短い更新間隔（1分・3分）の注意表示を更新する */
function updateShortWarn() {
  const opt = REFRESH_OPTIONS.find((o) => o.value === currentInterval);
  if (shortWarnEl) {
    shortWarnEl.hidden = !opt?.shortWarn;
  }
}

/** パネル内の全操作コントロールの有効・無効を一括で切り替える */
function setControlsDisabled(disabled) {
  for (const node of actionNodes.values()) {
    if (node.tagName === 'BUTTON') node.disabled = disabled;
  }
  autoToggle.disabled = disabled;
  intervalSelect.disabled = disabled;
  if (emptyOpenSettingsBtn) {
    emptyOpenSettingsBtn.disabled = disabled;
  }
}

/** 初期化中・コマンド実行中・マルチカラム起動中のいずれかで操作不可か判定する */
function isPanelBusy() {
  return initializing || inFlight || isLaunching;
}

/** 現在の状態に応じて操作コントロール全体の有効・無効を同期する */
function syncControlsDisabled() {
  setControlsDisabled(isPanelBusy());
}

// 初期化（GET_SETTINGS + refreshStatus）が完了するまで誤操作を防止する
setControlsDisabled(true);

/** 自動更新カウントダウン表示を停止し、必要に応じてバックグラウンドへ停止を通知する */
function stopCountdownUi(notifyWorker = true) {
  const reqId = ++autoRequestSeq;
  const shouldNotify =
    notifyWorker && (countdownTimer !== null || deadline > 0 || autoToggle.checked || autoPending);
  autoPending = Boolean(shouldNotify);

  if (shouldNotify) {
    sendMessage('STOP_AUTO_REFRESH').then((res) => {
      if (reqId !== autoRequestSeq) return;
      autoPending = false;
      if (!res.ok) setFeedback(res.error || t('panel_err_stop_auto_failed'), true);
      refreshStatus();
    });
  }

  if (countdownTimer !== null) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
  deadline = 0;
  nextOverdueSyncAt = 0;
  autoToggle.checked = false;
  autoBoxEl?.classList.remove('active');
  renderAutoStateText(t('panel_auto_state_paused'));
}

/** 1秒ごとのカウントダウン描画と期限超過時のスロットル付き再同期 */
function updateTick() {
  const now = Date.now();
  const diffSec = Math.ceil((deadline - now) / 1000);
  if (diffSec > 0) {
    nextOverdueSyncAt = 0;
    const mins = Math.floor(diffSec / 60);
    const secs = String(diffSec % 60).padStart(2, '0');
    renderAutoStateText(t('panel_auto_state_next', [`${mins}:${secs}`]));
  } else {
    renderAutoStateText(t('panel_auto_state_refreshing'));
    // deadline を 3 秒以上超過している間は 5000ms 間隔で再同期を試行（無限高速ループと永久固着を両方防止）
    if (diffSec <= -3 && now >= nextOverdueSyncAt) {
      nextOverdueSyncAt = now + OVERDUE_SYNC_INTERVAL_MS;
      refreshStatus();
    }
  }
}

/** 次回更新予定時刻（nextAt）に基づいてカウントダウン表示を開始・更新する */
function showCountdownUi(nextAt) {
  if (countdownTimer !== null) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
  autoToggle.checked = true;
  autoBoxEl?.classList.add('active');
  if (nextAt !== deadline) {
    deadline = nextAt;
    nextOverdueSyncAt = 0;
  }
  // 最小化・非表示中は1秒タイマーを動かさず、表示復帰時（visibilitychange）に即時描画＋再開する
  if (!document.hidden) {
    updateTick();
    countdownTimer = setInterval(updateTick, 1000);
  }
}

/** 自動更新を開始する */
async function startAutoRefresh() {
  if (isPanelBusy()) return;
  if (!lastOpenCount) {
    stopCountdownUi(false);
    setFeedback(t('panel_err_no_columns_to_refresh'), true);
    return;
  }

  const reqId = ++autoRequestSeq;
  autoPending = true;
  showCountdownUi(Date.now() + currentInterval * 1000);

  const res = await sendMessage('START_AUTO_REFRESH');
  if (reqId !== autoRequestSeq) return;
  autoPending = false;

  if (!res.ok) {
    stopCountdownUi(false);
    setFeedback(res.error || t('panel_err_start_auto_failed'), true);
  } else if (res.autoRefresh?.nextAt) {
    showCountdownUi(res.autoRefresh.nextAt);
    setFeedback(t('panel_msg_auto_started'), false);
  }
}

/** 単発コマンドを実行する（実行中は全コントロールをロックして競合を防止） */
async function runCommand(messageType) {
  if (isPanelBusy()) return;
  inFlight = true;
  syncControlsDisabled();

  try {
    const res = await sendMessage(messageType);
    if (!res.ok) {
      setFeedback(res.error || t('panel_err_action_failed'), true);
    } else if (res.warning) {
      setFeedback(res.warning, false);
    } else {
      const count = res.count ?? 0;
      const doneText =
        messageType === 'INITIAL_PLACEMENT'
          ? t('panel_done_initial_placement')
          : messageType === 'OPEN_SETTINGS'
            ? t('panel_done_open_settings')
            : messageType === 'CLOSE_ALL_COLUMNS'
              ? t('panel_done_close_all')
              : messageType === 'SCROLL_TOP_ALL_COLUMNS'
                ? t('panel_done_scroll_top', [count])
                : t('panel_done_reload', [count]);
      setFeedback(doneText, false);
    }
  } finally {
    inFlight = false;
    await refreshStatus();
    syncControlsDisabled();
  }
}

/* ==================== イベント接続 ==================== */
const COMMAND_BINDINGS = [
  ['scrollTop', 'SCROLL_TOP_ALL_COLUMNS'],
  ['reload', 'RELOAD_ALL_COLUMNS'],
  ['initialPlacement', 'INITIAL_PLACEMENT'],
  ['settings', 'OPEN_SETTINGS'],
  ['closeAll', 'CLOSE_ALL_COLUMNS'],
];

for (const [id, msgType] of COMMAND_BINDINGS) {
  actionNodes.get(id)?.addEventListener('click', () => {
    if (isPanelBusy()) return;
    // CLOSE_ALL_COLUMNS 側でアラーム停止・世代更新されるため二重 STOP_AUTO_REFRESH 送信を防止
    if (id === 'closeAll') stopCountdownUi(false);
    runCommand(msgType);
  });
}

// 全6ボタン OFF（#empty 表示）時の設定画面復帰ボタン
emptyOpenSettingsBtn?.addEventListener('click', () => {
  runCommand('OPEN_SETTINGS');
});

autoToggle.addEventListener('change', () => {
  if (isPanelBusy()) {
    autoToggle.checked = Boolean(countdownTimer !== null || deadline > 0);
    return;
  }
  if (autoToggle.checked) startAutoRefresh();
  else stopCountdownUi(true);
});

intervalSelect.addEventListener('change', async () => {
  if (isPanelBusy()) {
    intervalSelect.value = String(currentInterval);
    return;
  }
  const requested = Number(intervalSelect.value);
  const reqId = ++intervalReqSeq;
  intervalUpdating = true;
  currentInterval = requested;
  updateShortWarn();

  const res = await sendMessage('SET_REFRESH', { refresh: requested });
  if (reqId !== intervalReqSeq) return;
  intervalUpdating = false;

  if (!res.ok) {
    currentInterval = committedInterval;
    intervalSelect.value = String(committedInterval);
    updateShortWarn();
    setFeedback(res.error || t('panel_err_save_interval_failed'), true);
    return;
  }

  committedInterval = res.settings?.refresh ?? requested;
  currentInterval = committedInterval;
  if (intervalSelect.value !== String(currentInterval)) {
    intervalSelect.value = String(currentInterval);
  }
  updateShortWarn();

  if (autoToggle.checked) {
    await refreshStatus();
  }
});

/* ==================== 設定・ステータス同期 ==================== */

/**
 * 設定を UI へ反映する。
 * DOM の並び順が実際に変わった場合のみ append を行い、<select> 操作中のフォーカス喪失を防ぎます。
 */
function applySettings(settings) {
  const isDark = settings.theme === 'dark';
  document.body.classList.toggle('dark', isDark);
  document.documentElement.dataset.theme = isDark ? 'dark' : 'light';

  const prevInterval = currentInterval;
  committedInterval = settings.refresh;
  if (!intervalUpdating) {
    currentInterval = settings.refresh;
    if (intervalSelect.value !== String(currentInterval)) {
      intervalSelect.value = String(currentInterval);
    }
    updateShortWarn();
  }

  const orderedNodes = [];
  for (const item of settings.panelItems) {
    const node = actionNodes.get(item.id);
    if (!node) continue;
    const nextHidden = isRequiredPanelAction(item.id) ? false : !item.enabled;
    if (node.hidden !== nextHidden) {
      node.hidden = nextHidden;
    }
    orderedNodes.push(node);
  }

  // DOM 上の並び順が実際に変化したときだけ並び替える（フォーカス維持）
  const currentChildren = Array.from(container.children);
  const orderChanged =
    currentChildren.length !== orderedNodes.length ||
    orderedNodes.some((node, idx) => currentChildren[idx] !== node);

  if (orderChanged) {
    for (const node of orderedNodes) {
      container.append(node);
    }
  }

  // 表示中の先頭要素をマークし、「すべて閉じる」先頭配置時の二重区切り線を防ぐ
  let foundFirstVisible = false;
  for (const node of orderedNodes) {
    const isFirst = !node.hidden && !foundFirstVisible;
    node.classList.toggle('is-first-visible', isFirst);
    if (isFirst) foundFirstVisible = true;
  }

  if (emptyEl) {
    emptyEl.hidden = foundFirstVisible;
  }

  const autoEnabled = settings.panelItems.some((x) => x.id === 'autoRefresh' && x.enabled);
  const panelEnabled = settings.items.some((x) => x.type === 'panel' && x.enabled !== false);
  if (!autoEnabled || !panelEnabled) {
    stopCountdownUi(true);
  } else if (!intervalUpdating && prevInterval !== currentInterval && autoToggle.checked) {
    refreshStatus();
  }
}

/** 予約済みのステータス取得デバウンスタイマーを解除する */
function clearScheduledRefreshStatus() {
  if (statusDebounceTimer !== null) {
    clearTimeout(statusDebounceTimer);
    statusDebounceTimer = null;
  }
}

/**
 * session ストレージ連続変更時の通信ストームを抑止するデバウンス付きステータス同期予約。
 * 展開中の連続 session.set を 80ms 単位で 1〜2 回の GET_STATUS にまとめます。
 */
function scheduleRefreshStatus(delayMs = 80) {
  if (statusDebounceTimer !== null) {
    clearTimeout(statusDebounceTimer);
  }
  statusDebounceTimer = setTimeout(() => {
    statusDebounceTimer = null;
    refreshStatus();
  }, delayMs);
}

/** 起動中完了待ちポーリングタイマーを解除する */
function clearOpeningPollTimer() {
  if (openingPollTimer !== null) {
    clearTimeout(openingPollTimer);
    openingPollTimer = null;
  }
}

/** バックグラウンドから展開状態・自動更新状態を1回取得して UI へ反映する内部処理 */
async function fetchAndApplyStatus() {
  const res = await sendMessage('GET_STATUS');
  if (!res.ok) {
    // 起動中ポーリング時の通信失敗で操作ロックが永久固着しないようフェイルセーフ解除する
    if (isLaunching) {
      isLaunching = false;
      clearOpeningPollTimer();
      syncControlsDisabled();
    }
    return;
  }

  isLaunching = Boolean(res.isOpening);
  syncControlsDisabled();
  clearOpeningPollTimer();
  if (isLaunching) {
    openingPollTimer = setTimeout(() => {
      openingPollTimer = null;
      refreshStatus();
    }, 250);
  }

  const openCount = res.openCount || 0;
  lastOpenCount = openCount;
  // パネル自身を除いた X カラム数を基準に表示（「N カラムを更新しました」等の件数と統一）
  if (panelStatusEl) {
    panelStatusEl.textContent = isLaunching
      ? t('editor_btn_launching')
      : openCount > 0
        ? t('panel_status_open_count', [openCount])
        : t('panel_status_idle');
  }
  statusDotEl?.classList.toggle('running', !isLaunching && openCount > 0);

  if (!lastOpenCount) {
    stopCountdownUi(false);
  } else if (!autoPending && Object.hasOwn(res, 'autoRefresh')) {
    if (res.autoRefresh?.nextAt) showCountdownUi(res.autoRefresh.nextAt);
    else stopCountdownUi(false);
  }

  // 自動更新フィードバックの表示（数値タイムスタンプ＆構造化エラーフラグ優先）
  const feedbackText = typeof res.autoRefreshFeedback === 'string' ? res.autoRefreshFeedback : '';
  const feedbackIsError = Boolean(res.autoRefreshFeedbackIsError);
  const feedbackAt =
    typeof res.autoRefreshFeedbackAt === 'number' &&
    Number.isFinite(res.autoRefreshFeedbackAt) &&
    res.autoRefreshFeedbackAt > 0
      ? res.autoRefreshFeedbackAt
      : null;

  if (!feedbackText) {
    lastAutoFeedback = '';
  } else if (feedbackAt !== null) {
    if (feedbackAt >= panelBootAt && feedbackAt > lastAutoFeedbackAt) {
      lastAutoFeedbackAt = feedbackAt;
      lastAutoFeedback = feedbackText;
      setFeedback(feedbackText, feedbackIsError);
    }
  } else if (feedbackText !== lastAutoFeedback) {
    lastAutoFeedback = feedbackText;
    setFeedback(feedbackText, feedbackIsError);
  }
}

/**
 * バックグラウンドから展開状態・自動更新状態を同期する（Single-flight + Coalescing）。
 * - 明示的呼び出し時は未発火のデバウンスタイマーをクリアして即座に実行します。
 * - 実行中に再要求された場合は pendingStatusRefresh を立て、完了直後に最新状態を1回だけ再取得することで
 *   GET_STATUS の並列競合や古い応答による表示巻き戻りを根絶します。
 */
function refreshStatus() {
  clearScheduledRefreshStatus();

  if (statusRefreshPromise) {
    pendingStatusRefresh = true;
    return statusRefreshPromise;
  }

  statusRefreshPromise = (async () => {
    try {
      do {
        pendingStatusRefresh = false;
        await fetchAndApplyStatus();
      } while (pendingStatusRefresh);
    } finally {
      statusRefreshPromise = null;
    }
  })();

  return statusRefreshPromise;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[STORAGE_KEY]) {
    const { settings } = parseSettingsWithReport(changes[STORAGE_KEY].newValue);
    if (settings) applySettings(settings);
  }
  if (area === 'session') {
    if (changes[SESSION_KEYS.APPLIED]?.newValue?.settings) {
      const { settings } = parseSettingsWithReport(changes[SESSION_KEYS.APPLIED].newValue.settings);
      if (settings) applySettings(settings);
    }
    if (
      changes[SESSION_KEYS.RECORDS] ||
      changes[SESSION_KEYS.APPLIED] ||
      changes[SESSION_KEYS.AUTO_REFRESH] ||
      changes[SESSION_KEYS.AUTO_FEEDBACK]
    ) {
      scheduleRefreshStatus(80);
    }
  }
});

window.addEventListener('pagehide', () => {
  if (countdownTimer !== null) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
  clearScheduledRefreshStatus();
  clearOpeningPollTimer();
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    // 最小化・背面隠蔽中は毎秒タイマーを休止してアイドル CPU 消費をゼロにする
    if (countdownTimer !== null) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
  } else if (deadline > 0) {
    // 表示復帰した瞬間に最新残り時間を即時描画し、1秒タイマーを再開する
    updateTick();
    if (countdownTimer === null && deadline > 0) {
      countdownTimer = setInterval(updateTick, 1000);
    }
  }
});

/* ==================== 初期ロード ==================== */
(async () => {
  try {
    const res = await sendMessage('GET_SETTINGS');
    if (res.ok && res.settings) {
      applySettings(res.settings);
    } else {
      setFeedback(res.error || t('panel_err_load_settings_failed'), true);
    }
    await refreshStatus();
  } finally {
    initializing = false;
    syncControlsDisabled();
  }
})();
