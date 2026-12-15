/**
 * Manifest V3 Service Worker エントリーポイント
 * - 参照系（GET_SETTINGS / GET_WORKSPACE / GET_DISPLAYS / GET_STATUS）と
 *   緊急停止系（STOP_AUTO_REFRESH）は重量処理キューを待たずに即応します。
 * - GET_STATUS は同時飛行リクエストを1つの Promise に合流（Single-flight Coalescing）させ、重複 IPC を防ぎます。
 * - 変更系（レイアウト展開・再配置・一括更新・一括終了）は直列キューと activeMutations カウンタで
 *   Lost Update や状態競合を防止しながら安全に実行します。
 * - 通常のブラウザウィンドウ／タブ閉鎖イベントは管理 ID キャッシュで即座に遮断し、無関係な起床負荷を排除します。
 */

import {
  ALARM_NAME,
  ALLOWED_REFRESH_VALUES,
  SESSION_KEYS,
} from '../shared/constants.js';
import { t } from '../shared/i18n.js';
import {
  checkAutoRefreshOwner,
  clearAutoRefresh,
  handleAutoRefreshAlarm,
  startAutoRefresh,
  syncAutoRefreshWithSettings,
} from './auto-refresh.js';
import {
  applyLayout,
  closeAllWindows,
  getAliveRecords,
  getDisplayInfo,
  getManagedRecords,
  getStatusSnapshot,
  initialPlacement,
  isManagedTabId,
  isManagedWindowId,
  openSettingsTab,
  readEffectiveLayoutContext,
  readEffectiveSettings,
  readWorkspaceWithWarnings,
  saveSettings,
  saveWorkspace,
  writeManagedRecords,
} from './window-manager.js';
import { reloadAllColumns, scrollAllColumnsToTop } from './x-actions.js';

/* ==================== 実行キュー・状態制御 ==================== */

let mutationQueue = Promise.resolve();
let activeMutations = 0;
let isOpening = false;
let isReloading = false;
let refreshEpoch = 0;
let closeEpoch = 0;

/** 同時飛行中の GET_STATUS を1回に合流させる Promise 参照 */
let inFlightStatusPromise = null;

/** 連続閉鎖イベント発生時に未開始の整理タスクが重複してキューに積まれるのを防ぐフラグ */
let removalCheckQueued = false;

/** 変更系タスクを直列実行し、実行中カウンタ（activeMutations）を管理する */
function enqueueMutation(fn) {
  activeMutations++;
  const run = async () => {
    try {
      return await fn();
    } finally {
      activeMutations--;
    }
  };
  const next = mutationQueue.then(run);
  mutationQueue = next.catch(() => {});
  return next;
}

const ok = (extra = {}) => ({ ok: true, ...extra });
const fail = (err) => ({ ok: false, error: err instanceof Error ? err.message : String(err) });

/* ==================== 共通アクション・削除イベント整理 ==================== */

/** X カラム一括更新の共通実行ラッパー（重複実行防止＋結果反映） */
async function executeReload(epoch, { isAuto = false } = {}) {
  if (isReloading) {
    return { ok: false, error: t('bg_sw_err_reload_in_progress') };
  }
  isReloading = true;
  try {
    const aliveX = (await getAliveRecords()).filter((r) => r.kind === 'x');
    const result = await reloadAllColumns(aliveX, {
      isCancelled: () => epoch !== refreshEpoch,
      isAuto,
    });
    // 更新中に変化した startupResult を session へ反映
    const all = await getManagedRecords();
    await writeManagedRecords(all.map((x) => aliveX.find((r) => r.windowId === x.windowId) || x));
    return result;
  } finally {
    isReloading = false;
  }
}

/** ウィンドウ／タブ閉鎖時の整理（X カラム全閉鎖時の残存パネル自動終了＋自動更新オーナー検証） */
async function handleManagedRemoval() {
  const alive = await getAliveRecords({ persistCleanup: true, closeOrphanPanel: true });
  await checkAutoRefreshOwner(alive);
}

/** 管理対象の閉鎖整理をキューに予約する（待機中タスクがあれば合流して過剰な直列実行を抑止） */
function scheduleManagedRemoval() {
  if (removalCheckQueued) return;
  removalCheckQueued = true;
  enqueueMutation(async () => {
    removalCheckQueued = false;
    await handleManagedRemoval();
  }).catch(console.error);
}

/**
 * 状態スナップショットを取得する（Single-flight Coalescing）。
 * - 変更実行中は Lost Update を防ぐため session 書き換えを行わず、アイドル時のみ掃除＋自己修復を行います。
 * - アイドル時に閉鎖窓または孤立パネルを掃除した場合のみ checkAutoRefreshOwner を実行します。
 */
function getCoalescedStatusSnapshot() {
  if (inFlightStatusPromise) {
    return inFlightStatusPromise;
  }
  const canPersistCleanup = () => activeMutations === 0 && !isOpening;
  inFlightStatusPromise = getStatusSnapshot({
    isOpening,
    persistCleanup: canPersistCleanup,
    closeOrphanPanel: true,
    onCleaned: async (alive) => {
      if (canPersistCleanup()) {
        await checkAutoRefreshOwner(alive);
      }
    },
  }).finally(() => {
    inFlightStatusPromise = null;
  });
  return inFlightStatusPromise;
}

/* ==================== ブラウザイベントリスナー ==================== */

chrome.runtime.onStartup?.addListener(() => {
  clearAutoRefresh().catch(console.error);
});

chrome.action.onClicked.addListener(() => {
  openSettingsTab().catch(console.error);
});

chrome.windows.onRemoved.addListener(async (windowId) => {
  try {
    // 管理外ウィンドウの閉鎖は enqueueMutation に入れず即座にスキップ
    if (!(await isManagedWindowId(windowId))) return;
    scheduleManagedRemoval();
  } catch (err) {
    console.error(err);
  }
});

chrome.tabs.onRemoved.addListener(async (tabId, removeInfo) => {
  try {
    // ウィンドウ自体の閉鎖に伴う発火は windows.onRemoved 側で処理するため二重発火を即時遮断
    if (removeInfo?.isWindowClosing) return;
    // 管理外タブの閉鎖は enqueueMutation に入れず即座にスキップ
    if (!(await isManagedTabId(tabId))) return;
    scheduleManagedRemoval();
  } catch (err) {
    console.error(err);
  }
});

chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name !== ALARM_NAME) return;
  const epoch = refreshEpoch;
  enqueueMutation(async () => {
    await handleAutoRefreshAlarm({
      readSettings: readEffectiveSettings,
      getAliveRecords: () => getAliveRecords({ persistCleanup: true, closeOrphanPanel: true }),
      runReload: () => executeReload(epoch, { isAuto: true }),
      isCancelled: () => epoch !== refreshEpoch,
    });
  }).catch((err) => {
    console.error('[Multi-Column for X] Auto refresh alarm error:', err);
  });
});

/* ==================== メッセージルーター ==================== */

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // 自拡張機能内からのメッセージのみ許可
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) {
    return false;
  }

  const type = message?.type;
  const payload = message?.payload || {};

  // 1. 読み取り系（重量キューを待たずに即応・展開中レイアウトがあれば優先返却）
  if (type === 'GET_SETTINGS') {
    readEffectiveLayoutContext()
      .then(({ settings, warnings }) => sendResponse(ok({ settings, warnings })))
      .catch((err) => sendResponse(fail(err)));
    return true;
  }

  if (type === 'GET_WORKSPACE') {
    readWorkspaceWithWarnings()
      .then(({ workspace, warnings }) => sendResponse(ok({ workspace, warnings })))
      .catch((err) => sendResponse(fail(err)));
    return true;
  }

  if (type === 'GET_DISPLAYS') {
    getDisplayInfo(sender.tab?.windowId)
      .then((info) => sendResponse(ok(info)))
      .catch((err) => sendResponse(fail(err)));
    return true;
  }

  if (type === 'GET_STATUS') {
    getCoalescedStatusSnapshot()
      .then((snapshot) => sendResponse(snapshot))
      .catch((err) => sendResponse(fail(err)));
    return true;
  }

  if (type === 'OPEN_SETTINGS') {
    openSettingsTab()
      .then(() => sendResponse(ok()))
      .catch((err) => sendResponse(fail(err)));
    return true;
  }

  // 2. 緊急停止系（重量キューを待たずに即座にキャンセル世代を進めアラームを停止）
  if (type === 'STOP_AUTO_REFRESH') {
    refreshEpoch++;
    clearAutoRefresh()
      .then(() => sendResponse(ok()))
      .catch((err) => sendResponse(fail(err)));
    return true;
  }

  if (type === 'CLOSE_ALL_COLUMNS') {
    refreshEpoch++;
    closeEpoch++;
  }

  // 3. 変更系（直列キューで整合性を保護して実行）
  const requestEpoch = refreshEpoch;
  const requestCloseEpoch = closeEpoch;

  enqueueMutation(async () => {
    switch (type) {
      case 'SAVE_SETTINGS': {
        const { settings, warnings } = await saveSettings(payload.settings);
        const sessionData = await chrome.storage.session.get(SESSION_KEYS.APPLIED);
        const applied = sessionData[SESSION_KEYS.APPLIED];
        const effective = Number.isInteger(applied?.layoutIndex)
          ? await readEffectiveSettings()
          : settings;
        if (requestEpoch === refreshEpoch) {
          await syncAutoRefreshWithSettings(effective).catch(console.error);
        }
        return ok({ settings, warnings });
      }

      case 'SAVE_WORKSPACE': {
        const sessionData = await chrome.storage.session.get(SESSION_KEYS.APPLIED);
        const applied = sessionData[SESSION_KEYS.APPLIED];
        const appliedIndex = Number.isInteger(applied?.layoutIndex) ? applied.layoutIndex : null;
        const { workspace, settings, warnings } = await saveWorkspace(payload.workspace, {
          storageLayoutIndex: appliedIndex,
        });
        if (requestEpoch === refreshEpoch) {
          const effective = await readEffectiveSettings();
          await syncAutoRefreshWithSettings(effective).catch(console.error);
        }
        return ok({ workspace, settings, warnings });
      }

      case 'SET_REFRESH': {
        const nextInterval = Number(payload.refresh);
        if (!ALLOWED_REFRESH_VALUES.includes(nextInterval)) {
          return fail(t('bg_sw_err_invalid_refresh'));
        }
        // 展開中のレイアウトがあれば applied.layoutIndex、なければ workspace.activeIndex を基準に単一 local.set で原子保存
        const { workspace, applied, targetIndex } = await readEffectiveLayoutContext();
        const targetLayout = workspace.layouts[targetIndex];
        if (targetLayout) {
          targetLayout.refresh = nextInterval;
        }
        const { settings: updatedSettings } = await saveWorkspace(workspace, {
          storageLayoutIndex: targetIndex,
        });

        // 展開中セッション（SESSION_KEYS.APPLIED）の settings.refresh も同時更新
        if (applied?.settings) {
          await chrome.storage.session.set({
            [SESSION_KEYS.APPLIED]: {
              ...applied,
              settings: {
                ...applied.settings,
                refresh: nextInterval,
              },
            },
          });
        }

        if (requestEpoch === refreshEpoch) {
          await syncAutoRefreshWithSettings(updatedSettings).catch(console.error);
        }
        return ok({ settings: updatedSettings });
      }

      case 'START_AUTO_REFRESH': {
        const isCancelled = () => requestEpoch !== refreshEpoch;
        if (isCancelled()) {
          return fail(t('bg_auto_err_stopped'));
        }
        const [effectiveSettings, alive] = await Promise.all([
          readEffectiveSettings(),
          getAliveRecords(),
        ]);
        if (isCancelled()) {
          return fail(t('bg_auto_err_stopped'));
        }
        return startAutoRefresh(sender.tab?.id, effectiveSettings, alive, { isCancelled });
      }

      case 'APPLY_LAYOUT': {
        isOpening = true;
        try {
          const layoutIndex = Number.isInteger(payload.layoutIndex) ? payload.layoutIndex : null;
          const result = await applyLayout(
            payload.settings,
            payload.displayId,
            sender.tab?.windowId,
            layoutIndex,
            { isCancelled: () => requestCloseEpoch !== closeEpoch }
          );
          const alive = await getAliveRecords();
          await checkAutoRefreshOwner(alive).catch(console.error);
          return result;
        } finally {
          isOpening = false;
        }
      }

      case 'INITIAL_PLACEMENT': {
        isOpening = true;
        try {
          const result = await initialPlacement({
            senderWindowId: sender.tab?.windowId,
            isCancelled: () => requestCloseEpoch !== closeEpoch,
          });
          const alive = await getAliveRecords();
          await checkAutoRefreshOwner(alive).catch(console.error);
          return result;
        } finally {
          isOpening = false;
        }
      }

      case 'SCROLL_TOP_ALL_COLUMNS': {
        const aliveX = (await getAliveRecords()).filter((r) => r.kind === 'x');
        return scrollAllColumnsToTop(aliveX);
      }

      case 'RELOAD_ALL_COLUMNS':
        return executeReload(requestEpoch, { isAuto: false });

      case 'CLOSE_ALL_COLUMNS': {
        await clearAutoRefresh();
        return closeAllWindows();
      }

      default:
        return fail(t('bg_sw_err_unknown_action'));
    }
  })
    .then((result) => sendResponse(result))
    .catch((err) => sendResponse(fail(err)));

  return true;
});
