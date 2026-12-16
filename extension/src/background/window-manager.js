/**
 * 独立ポップアップウィンドウの展開・再利用・OS 実測幅補正・再配置・一括終了管理
 * - ポップアップウィンドウの一括取得（fetchPopupWindowMap）により N+1 IPC を解消します。
 * - メモリ上の管理 ID キャッシュ（Set）により無関係なタブ／ウィンドウ閉鎖イベントを 0 IPC で即時判定します。
 */

import { SESSION_KEYS, STORAGE_KEY, WORKSPACE_STORAGE_KEY } from '../shared/constants.js';
import { t } from '../shared/i18n.js';
import {
  buildLayoutPlan,
  computeIndividualShrinkWidths,
  computeWaterFillWidths,
  rebalanceWithObservedWidths,
} from '../shared/geometry.js';
import {
  createDefaultSettings,
  createDefaultWorkspace,
  getStartupTab,
  layoutSignature,
  parseSettingsWithReport,
  parseWorkspaceWithReport,
  safeXUrl,
} from '../shared/settings.js';
import { getAutoRefreshState } from './auto-refresh.js';
import { formatStartupTabWarning, selectHomeStartupTab } from './x-actions.js';

/* ==================== 定数・URLヘルパー ==================== */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 高DPI（125% / 150% 等）でのサブピクセル丸め誤差（+1〜2px）を許容する閾値 */
const DPI_EPSILON = 2;

/** Windows 最小化ウィンドウ特有の退避座標（-32000 付近）判定閾値 */
const MINIMIZED_COORD_THRESHOLD = -16000;

/** 自動更新アラーム期限切れ判定の猶予ミリ秒（auto-refresh.js と同一の 60 秒） */
const AUTO_REFRESH_EXPIRED_GRACE_MS = 60000;

/** 拡張機能内のページ URL を取得するヘルパー */
export const getEditorUrl = () => chrome.runtime.getURL('src/editor/editor.html');
export const getPanelUrl = () => chrome.runtime.getURL('src/panel/panel.html');

/* ==================== 設定・ワークスペース永続化 ==================== */

/**
 * 保存済み設定を読み込む。
 * 部分的に破損していても救出可能な項目を保持して返し、完全に壊れている場合のみ初期設定へフォールバックします。
 */
export async function readSettingsWithWarnings() {
  const data = await chrome.storage.local.get(STORAGE_KEY);
  const raw = data[STORAGE_KEY];
  if (raw === undefined) {
    return { settings: createDefaultSettings(), warnings: [] };
  }
  const { settings, warnings } = parseSettingsWithReport(raw);
  if (!settings) {
    return {
      settings: createDefaultSettings(),
      warnings: [t('bg_wm_warn_corrupt_settings_reset')],
    };
  }
  return { settings, warnings };
}

export async function readSettings() {
  const { settings } = await readSettingsWithWarnings();
  return settings;
}

/** 設定を検証して local ストレージへ保存する（読み込みエラーでロックされない安全設計） */
export async function saveSettings(rawSettings) {
  const { settings, warnings } = parseSettingsWithReport(rawSettings);
  if (!settings) {
    throw new Error(t('bg_wm_err_save_settings_invalid'));
  }
  await chrome.storage.local.set({ [STORAGE_KEY]: settings });
  return { settings, warnings };
}

/**
 * 3レイアウトワークスペースを読み込む。
 * 新キーに未保存かつ旧キー（xMultiColumnSettings）が存在する場合はレイアウト1へ自動移行します。
 */
export async function readWorkspaceWithWarnings() {
  const data = await chrome.storage.local.get([WORKSPACE_STORAGE_KEY, STORAGE_KEY]);
  const rawWs = data[WORKSPACE_STORAGE_KEY];
  if (rawWs !== undefined) {
    const { workspace, warnings } = parseWorkspaceWithReport(rawWs);
    if (workspace) return { workspace, warnings };
    return {
      workspace: createDefaultWorkspace(),
      warnings: [t('bg_wm_warn_corrupt_ws_reset')],
    };
  }

  const rawLegacy = data[STORAGE_KEY];
  if (rawLegacy !== undefined) {
    const { workspace, warnings } = parseWorkspaceWithReport(rawLegacy);
    if (workspace) return { workspace, warnings };
  }

  return { workspace: createDefaultWorkspace(), warnings: [] };
}

/**
 * 3レイアウトワークスペースを検証して保存し、
 * 指定スロット（未指定時は現在選択中のアクティブレイアウト）を互換キー（STORAGE_KEY）へ単一 local.set で原子的に同期保存する。
 */
export async function saveWorkspace(rawWorkspace, { storageLayoutIndex = null } = {}) {
  const { workspace, warnings } = parseWorkspaceWithReport(rawWorkspace);
  if (!workspace) {
    throw new Error(t('bg_wm_err_save_ws_invalid'));
  }
  const syncIndex =
    Number.isInteger(storageLayoutIndex) &&
    storageLayoutIndex >= 0 &&
    storageLayoutIndex < workspace.layouts.length
      ? storageLayoutIndex
      : workspace.activeIndex;
  const syncedSettings =
    workspace.layouts[syncIndex] || workspace.layouts[workspace.activeIndex] || workspace.layouts[0];
  await chrome.storage.local.set({
    [WORKSPACE_STORAGE_KEY]: workspace,
    [STORAGE_KEY]: syncedSettings,
  });
  return { workspace, settings: syncedSettings, warnings };
}

/**
 * 展開中のレイアウト（SESSION_KEYS.APPLIED.layoutIndex）があればそれを優先し、
 * なければ workspace.activeIndex のレイアウトを基準とする実効コンテキストを取得する。
 */
export async function readEffectiveLayoutContext() {
  const [{ workspace, warnings }, sessionData] = await Promise.all([
    readWorkspaceWithWarnings(),
    chrome.storage.session.get(SESSION_KEYS.APPLIED),
  ]);
  const applied = sessionData[SESSION_KEYS.APPLIED] || null;
  const targetIndex =
    applied &&
    Number.isInteger(applied.layoutIndex) &&
    applied.layoutIndex >= 0 &&
    applied.layoutIndex < workspace.layouts.length
      ? applied.layoutIndex
      : workspace.activeIndex;
  const settings = workspace.layouts[targetIndex] || workspace.layouts[0];
  return { workspace, warnings, applied, targetIndex, settings };
}

/** 展開中レイアウト優先で現在有効な単一レイアウト設定オブジェクトを取得する */
export async function readEffectiveSettings() {
  const { settings } = await readEffectiveLayoutContext();
  return settings;
}

/* ==================== 管理ウィンドウ ID キャッシュ ＆ セッション管理 ==================== */

/**
 * 管理中の windowId / tabId を保持するオンメモリキャッシュ。
 * - Service Worker のウォーム稼働中は 0 IPC（Set.has のみ）で無関係イベントを即時遮断します。
 * - Service Worker のコールド起床後初回のみ session.get(RECORDS) 1回でキャッシュを復元します。
 */
const managedWindowIds = new Set();
const managedTabIds = new Set();
let idCacheHydrated = false;
let idCacheHydratingPromise = null;
let cachedSessionStorageRef = null;

/** 単体テスト等で globalThis.chrome.storage.session が差し替えられた場合にキャッシュを自動リセットする */
function checkStorageRefConsistency() {
  const currentRef = globalThis.chrome?.storage?.session || null;
  if (currentRef !== cachedSessionStorageRef) {
    cachedSessionStorageRef = currentRef;
    managedWindowIds.clear();
    managedTabIds.clear();
    idCacheHydrated = false;
    idCacheHydratingPromise = null;
  }
}

/** 管理レコード配列からオンメモリ ID キャッシュを同期更新する */
function syncManagedIdCache(records) {
  checkStorageRefConsistency();
  managedWindowIds.clear();
  managedTabIds.clear();
  if (Array.isArray(records)) {
    for (const r of records) {
      if (Number.isInteger(r?.windowId)) managedWindowIds.add(r.windowId);
      if (Number.isInteger(r?.tabId)) managedTabIds.add(r.tabId);
    }
  }
  idCacheHydrated = true;
}

/** コールド起床後の初回のみ session ストレージから ID キャッシュを復元する（同時呼び出しは1回に合流） */
async function ensureIdCacheHydrated() {
  checkStorageRefConsistency();
  if (idCacheHydrated) return;
  if (!idCacheHydratingPromise) {
    idCacheHydratingPromise = (async () => {
      const data = await chrome.storage.session.get(SESSION_KEYS.RECORDS);
      // 待機中に書き込み系で既に同期済みでなければ復元結果を反映する
      if (!idCacheHydrated) {
        const records = Array.isArray(data?.[SESSION_KEYS.RECORDS])
          ? data[SESSION_KEYS.RECORDS]
          : [];
        syncManagedIdCache(records);
      }
    })().finally(() => {
      idCacheHydratingPromise = null;
    });
  }
  await idCacheHydratingPromise;
}

/** 指定 windowId が拡張機能の管理対象ウィンドウかどうかを判定する（ウォーム時 0 IPC） */
export async function isManagedWindowId(windowId) {
  if (!Number.isInteger(windowId)) return false;
  checkStorageRefConsistency();
  if (!idCacheHydrated) {
    await ensureIdCacheHydrated();
  }
  return managedWindowIds.has(windowId);
}

/** 指定 tabId が拡張機能の管理対象タブかどうかを判定する（ウォーム時 0 IPC） */
export async function isManagedTabId(tabId) {
  if (!Number.isInteger(tabId)) return false;
  checkStorageRefConsistency();
  if (!idCacheHydrated) {
    await ensureIdCacheHydrated();
  }
  return managedTabIds.has(tabId);
}

/** session ストレージから管理ウィンドウ一覧を取得する */
export async function getManagedRecords() {
  checkStorageRefConsistency();
  const data = await chrome.storage.session.get(SESSION_KEYS.RECORDS);
  const records = Array.isArray(data?.[SESSION_KEYS.RECORDS]) ? data[SESSION_KEYS.RECORDS] : [];
  if (!idCacheHydrated) {
    syncManagedIdCache(records);
  }
  return records;
}

/** session ストレージへ管理ウィンドウ一覧を書き込み、ID キャッシュを即時同期する */
export async function writeManagedRecords(records) {
  const normalized = Array.isArray(records) ? records : [];
  syncManagedIdCache(normalized);
  await chrome.storage.session.set({ [SESSION_KEYS.RECORDS]: normalized });
}

/** セッションへのレコード＋適用レイアウト一括コミット（ID キャッシュも必ず同期更新する） */
async function commitLayoutSession(records, appliedPayload) {
  const normalized = Array.isArray(records) ? records : [];
  syncManagedIdCache(normalized);
  await chrome.storage.session.set({
    [SESSION_KEYS.RECORDS]: normalized,
    [SESSION_KEYS.APPLIED]: appliedPayload,
  });
}

/* ==================== ウィンドウ一括取得・生存照合・クローズ ==================== */

/**
 * 現在開いているすべての popup ウィンドウ（タブ情報付き）を1回の IPC で一括取得し、
 * Map<number, chrome.windows.Window> として返す共通ヘルパー。
 * ※ 万一 chrome.windows.getAll 非対応のモック環境がある場合のみ個別 windows.get へフォールバックします。
 */
export async function fetchPopupWindowMap(fallbackWindowIds = []) {
  const map = new Map();
  if (typeof chrome.windows?.getAll === 'function') {
    const windows = await chrome.windows.getAll({
      windowTypes: ['popup'],
      populate: true,
    });
    if (Array.isArray(windows)) {
      for (const win of windows) {
        if (win && Number.isInteger(win.id)) {
          map.set(win.id, win);
        }
      }
    }
    return map;
  }

  // getAll 非対応モック環境向けフォールバック
  if (typeof chrome.windows?.get === 'function' && Array.isArray(fallbackWindowIds)) {
    const uniqueIds = [...new Set(fallbackWindowIds.filter(Number.isInteger))];
    const results = await Promise.allSettled(
      uniqueIds.map((id) => chrome.windows.get(id, { populate: true }))
    );
    for (const res of results) {
      if (res.status === 'fulfilled' && res.value && Number.isInteger(res.value.id)) {
        map.set(res.value.id, res.value);
      }
    }
  }
  return map;
}

/** 指定 ID の単一ウィンドウを安全に取得する（単発フォールバック確認用） */
async function lookupWindow(windowId) {
  try {
    return await chrome.windows.get(windowId, { populate: true });
  } catch {
    if (typeof chrome.windows?.getAll === 'function') {
      const all = await chrome.windows.getAll({ windowTypes: ['popup', 'normal'], populate: true });
      return all.find((w) => w.id === windowId) || null;
    }
    return null;
  }
}

/**
 * 管理ウィンドウ（またはタブ）を安全に閉じる。
 * - ユーザーがそのウィンドウに別タブを追加していた場合（win.tabs.length > 1）は対象タブ単体のみを閉じ、
 *   単一タブのポップアップウィンドウであればウィンドウ自体を閉じます。
 */
async function removeManagedRecord(record, windowMap = null) {
  const win = windowMap ? windowMap.get(record.windowId) : await lookupWindow(record.windowId);
  if (!win || win.type !== 'popup') return;
  if (!win.tabs?.some((t) => t.id === record.tabId)) return;

  if (win.tabs.length > 1) {
    await chrome.tabs.remove(record.tabId);
  } else {
    await chrome.windows.remove(record.windowId);
  }
}

/**
 * 現存する管理ウィンドウのみを一括照合で抽出する。
 * - windowMap が渡されれば再利用し、未指定時は fetchPopupWindowMap() 1回で全レコードを一括照合します。
 * - persistCleanup が有効な場合のみ閉じたレコードの session 掃除を行い、変更処理中の Lost Update を防ぎます。
 * - closeOrphanPanel が true の場合、X カラムがすべて閉じられて操作パネルのみ残っていれば自動で閉じます。
 */
export async function getAliveRecords({
  persistCleanup = true,
  closeOrphanPanel = false,
  windowMap = null,
  savedRecords = null,
} = {}) {
  const canPersist = () =>
    typeof persistCleanup === 'function' ? Boolean(persistCleanup()) : Boolean(persistCleanup);

  const saved = Array.isArray(savedRecords) ? savedRecords : await getManagedRecords();
  if (saved.length === 0) {
    if (canPersist()) {
      syncManagedIdCache([]);
    }
    return [];
  }

  let activeWindowMap = windowMap;
  if (!activeWindowMap) {
    activeWindowMap = await fetchPopupWindowMap(saved.map((r) => r.windowId));
  } else if (activeWindowMap.size === 0 && typeof chrome.windows?.getAll !== 'function') {
    // getAll 非対応モック環境で事前取得 Map が空だった場合は呼び出し元の Map 自体へ補完する
    const fallbackMap = await fetchPopupWindowMap(saved.map((r) => r.windowId));
    for (const [id, win] of fallbackMap) {
      activeWindowMap.set(id, win);
    }
  }

  let alive = [];
  for (const record of saved) {
    const win = activeWindowMap.get(record.windowId);
    if (!win || win.type !== 'popup') continue;
    const tabExists = win.tabs?.some((t) => t.id === record.tabId);
    if (tabExists) alive.push(record);
  }

  // X カラムがすべて手動「×」で閉じられて操作パネルだけ残った場合はパネルも自動で閉じてロック解除する
  if (closeOrphanPanel && canPersist() && alive.length > 0 && !alive.some((r) => r.kind === 'x')) {
    const remainingAfterClose = [];
    for (const panelRec of alive) {
      try {
        await removeManagedRecord(panelRec, activeWindowMap);
        activeWindowMap.delete(panelRec.windowId);
      } catch {
        const stillWin = await lookupWindow(panelRec.windowId);
        if (stillWin && stillWin.tabs?.some((t) => t.id === panelRec.tabId)) {
          remainingAfterClose.push(panelRec);
        }
      }
    }
    alive = remainingAfterClose;
  }

  if (canPersist()) {
    if (alive.length !== saved.length) {
      await writeManagedRecords(alive);
    } else {
      syncManagedIdCache(alive);
    }
    // 管理レコードが存在していた状態から全ウィンドウが閉じられたときのみ applied / feedback を片付ける
    if (saved.length > 0 && alive.length === 0) {
      await chrome.storage.session.remove([SESSION_KEYS.APPLIED, SESSION_KEYS.AUTO_FEEDBACK]);
    }
  }

  return alive;
}

/* ==================== ディスプレイ検出・選択 ==================== */

/** 矩形の中心座標が属するディスプレイを返す（最小化座標や無効座標の場合は null） */
function findDisplayContainingRect(rect, displays) {
  if (!rect || !Array.isArray(displays) || displays.length === 0) return null;
  if (
    !Number.isFinite(rect.left) ||
    !Number.isFinite(rect.top) ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height)
  ) {
    return null;
  }
  if (rect.left <= MINIMIZED_COORD_THRESHOLD || rect.top <= MINIMIZED_COORD_THRESHOLD) {
    return null;
  }
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  return (
    displays.find((d) => {
      const b = d.bounds || d.workArea;
      return (
        b &&
        cx >= b.left &&
        cx < b.left + b.width &&
        cy >= b.top &&
        cy < b.top + b.height
      );
    }) || null
  );
}

/** 同一解像度モニターが複数ある場合の補助位置ラベルを生成する */
function describeRelativePosition(display, primary) {
  if (!primary || display.id === primary.id) return '';
  const db = display.bounds || display.workArea;
  const pb = primary.bounds || primary.workArea;
  if (!db || !pb) return '';

  if (db.left + db.width <= pb.left) return t('bg_wm_pos_left');
  if (db.left >= pb.left + pb.width) return t('bg_wm_pos_right');
  if (db.top + db.height <= pb.top) return t('bg_wm_pos_top');
  if (db.top >= pb.top + pb.height) return t('bg_wm_pos_bottom');
  return t('bg_wm_pos_x', [db.left]);
}

/** 接続中のディスプレイ一覧と現在アクティブなディスプレイ ID を取得する */
export async function getDisplayInfo(windowId) {
  const displays = await chrome.system.display.getInfo();
  if (!displays.length) {
    throw new Error(t('bg_wm_err_display_info'));
  }

  let activeWin = null;
  try {
    activeWin =
      windowId != null
        ? await chrome.windows.get(windowId)
        : await chrome.windows.getLastFocused();
  } catch {
    // ウィンドウ取得失敗時はプライマリモニターへフォールバック
  }

  const primary = displays.find((d) => d.isPrimary) || displays[0];

  // 最小化ウィンドウ（state === 'minimized' や座標 -32000）による誤判定を防ぐ
  const isValidWinPos =
    activeWin &&
    activeWin.state !== 'minimized' &&
    Number.isFinite(activeWin.left) &&
    Number.isFinite(activeWin.top) &&
    activeWin.left > MINIMIZED_COORD_THRESHOLD &&
    activeWin.top > MINIMIZED_COORD_THRESHOLD;

  const current =
    (isValidWinPos ? findDisplayContainingRect(activeWin, displays) : null) ||
    primary;

  // 同一解像度モニターが複数接続されているかを集計し、一目で区別できるラベルを整える
  const resCounts = new Map();
  for (const d of displays) {
    const key = `${d.workArea.width}x${d.workArea.height}`;
    resCounts.set(key, (resCounts.get(key) || 0) + 1);
  }

  const usedLabels = new Set();
  const formattedDisplays = displays.map((d, index) => {
    const resKey = `${d.workArea.width}x${d.workArea.height}`;
    const hasDuplicateRes = (resCounts.get(resKey) || 0) > 1;
    let suffix = d.isPrimary ? t('bg_wm_pos_primary') : '';
    if (!d.isPrimary && hasDuplicateRes) {
      suffix = describeRelativePosition(d, primary);
    }
    let label = t('bg_wm_display_label', [index + 1, d.workArea.width, d.workArea.height, suffix]);
    if (usedLabels.has(label) && d.bounds) {
      label = t('bg_wm_display_label_coords', [
        index + 1,
        d.workArea.width,
        d.workArea.height,
        suffix,
        d.bounds.left,
        d.bounds.top,
      ]);
    }
    usedLabels.add(label);

    return {
      id: d.id,
      label,
      isPrimary: Boolean(d.isPrimary),
      workArea: d.workArea,
      bounds: d.bounds || d.workArea,
    };
  });

  return {
    displays: formattedDisplays,
    currentDisplay: current.id,
  };
}

/**
 * 設定に応じた展開対象ディスプレイを選択する。
 * - settings.display === 'auto' の場合は preferredDisplayId（有効なら）または currentDisplay を選択します。
 * - 保存された固定モニターが切断されている場合も例外で止めず currentDisplay へ安全フォールバックし、通知を添えます。
 */
async function chooseDisplay(settings, preferredDisplayId, senderWindowId) {
  const { displays, currentDisplay } = await getDisplayInfo(senderWindowId);
  const fallback =
    displays.find((d) => d.id === currentDisplay) ||
    displays.find((d) => d.isPrimary) ||
    displays[0];
  const fallbackNotices = [];

  if (!settings.display || settings.display === 'auto') {
    const preferred =
      preferredDisplayId && preferredDisplayId !== 'auto'
        ? displays.find((d) => d.id === preferredDisplayId)
        : null;
    return {
      display: preferred || fallback,
      displays,
      fallbackNotices,
    };
  }

  let targetId = settings.display;
  // 解像度文字列 (例: "1920x1040") 指定の互換解決
  if (/^\d+x\d+$/.test(targetId)) {
    const byRes = displays.find((d) => `${d.workArea.width}x${d.workArea.height}` === targetId);
    if (byRes) targetId = byRes.id;
  }

  const matched = displays.find((d) => d.id === targetId);
  if (!matched) {
    fallbackNotices.push(t('bg_wm_notice_fallback_display'));
    return {
      display: fallback,
      displays,
      fallbackNotices,
    };
  }

  return {
    display: matched,
    displays,
    fallbackNotices,
  };
}

/* ==================== ウィンドウ配置・実測幅補正（ウォーターフィル） ==================== */

/** Window オブジェクトから有効な実測外寸矩形を取り出す（寸法が欠落している場合は null） */
function extractMeasuredRect(win) {
  if (!win || typeof win !== 'object') return null;
  if (
    !['left', 'top', 'width', 'height'].every((k) => Number.isInteger(win[k])) ||
    win.width <= 0 ||
    win.height <= 0
  ) {
    return null;
  }
  return { left: win.left, top: win.top, width: win.width, height: win.height };
}

/** Window オブジェクトが状態と座標を保持しているか判定する */
function hasWindowStateAndBounds(win) {
  return Boolean(win && typeof win.state === 'string' && extractMeasuredRect(win));
}

/**
 * ウィンドウの実測外寸を取得する。
 * candidateWin（一括取得結果や chrome.windows.update の戻り値）に有効な寸法があれば 0 IPC で再利用します。
 */
async function measureWindow(record, candidateWin = null) {
  const fromCandidate = extractMeasuredRect(candidateWin);
  if (fromCandidate) return fromCandidate;

  const win = await chrome.windows.get(record.windowId);
  const measured = extractMeasuredRect(win);
  if (!measured) {
    throw new Error(t('bg_wm_err_measure_window'));
  }
  return measured;
}

/**
 * ウィンドウを通常状態に戻して目標座標・サイズへ配置し、更新後の Window オブジェクトを返す。
 * - focused === true のときのみ { focused: true } を渡し、それ以外は focused プロパティ自体を省略します
 *   （focused: false を渡すと Chromium がウィンドウを最背面へ落とすバグを回避）。
 * - 最小化等からの復帰や別モニターへの移動時は、Windows の WM_DPICHANGED スケール暴走誤学習を防ぐため、
 *   先に目標モニターの { left, top, state: 'normal' } へ移してから { ...rect } を適用する2段階更新を行います。
 */
async function placeWindow(record, rect, focused, displays = null, currentWin = null) {
  const win = hasWindowStateAndBounds(currentWin)
    ? currentWin
    : await chrome.windows.get(record.windowId);
  const focusProps = focused === true ? { focused: true } : {};

  let displayList = displays;
  if (!displayList && chrome.system?.display?.getInfo) {
    displayList = await chrome.system.display.getInfo().catch(() => []);
  }

  const srcDisplay = win.state === 'normal' ? findDisplayContainingRect(win, displayList) : null;
  const dstDisplay = findDisplayContainingRect(rect, displayList);
  const isCrossMonitor =
    Boolean(dstDisplay) && (!srcDisplay || srcDisplay.id !== dstDisplay.id);

  if (win.state !== 'normal' || isCrossMonitor) {
    await chrome.windows.update(record.windowId, {
      left: rect.left,
      top: rect.top,
      state: 'normal',
    });
  }

  return chrome.windows.update(record.windowId, {
    ...rect,
    ...focusProps,
  });
}

/** ロールバック時に元のウィンドウ座標および state（minimized / maximized 等）を安全に復元する */
async function restoreWindowRollback(rb, displays = null) {
  if (rb.state && rb.state !== 'normal') {
    if (
      rb.state === 'maximized' &&
      Number.isInteger(rb.rect?.left) &&
      rb.rect.left > MINIMIZED_COORD_THRESHOLD &&
      Number.isInteger(rb.rect?.top) &&
      rb.rect.top > MINIMIZED_COORD_THRESHOLD
    ) {
      await chrome.windows.update(rb.record.windowId, {
        left: rb.rect.left,
        top: rb.rect.top,
        state: 'normal',
      });
    }
    await chrome.windows.update(rb.record.windowId, { state: rb.state });
    return;
  }
  await placeWindow(rb.record, rb.rect, undefined, displays);
}

/**
 * 展開後の実測幅を計測し、Windows 等の OS 最小幅制約を受けた場合に重なりを防ぐよう再配置する。
 * - 初期実測は fetchPopupWindowMap() 1回で一括取得し、N回直列の windows.get を削減します。
 * - chrome.windows.update 実行時はその戻り値の Window オブジェクトから実測寸法を取得します。
 * - 最終ループで移動不要（!needsMove）だったウィンドウへの再計測 IPC を省略します。
 */
async function verifyAndAdjustPlacement(
  entries,
  settings,
  workArea,
  fullPlan = entries.map((e) => e.planItem),
  displays = null
) {
  const adjustments = [];
  const notices = [];

  const slots = fullPlan.map((planItem) => ({
    planItem,
    entry: entries.find((e) => e.planItem.id === planItem.id) || null,
    minWidth: 0,
    state: 'normal',
  }));

  // 初期実測を1回の一括取得で計測（高DPI丸め誤差 DPI_EPSILON 以内は OS 最小幅制約とみなさない）
  const initialWindowMap = await fetchPopupWindowMap(
    slots.filter((s) => s.entry).map((s) => s.entry.record.windowId)
  );
  for (const slot of slots) {
    if (!slot.entry) continue;
    const initialWin = initialWindowMap.get(slot.entry.record.windowId) || null;
    if (typeof initialWin?.state === 'string') {
      slot.state = initialWin.state;
    }
    slot.entry.actual = await measureWindow(slot.entry.record, initialWin);
    if (slot.entry.actual.width > slot.planItem.rect.width + DPI_EPSILON) {
      slot.minWidth = slot.entry.actual.width;
    }
  }

  const margin = Math.max(0, Number(settings.margin) || 0);
  const gap = Number(settings.gap) || 0;
  const budget = workArea.width - 2 * margin - Math.max(0, slots.length - 1) * gap;
  const initialObservedSum = slots.reduce(
    (sum, s) => sum + (s.entry?.actual.width ?? s.planItem.rect.width),
    0
  );
  const hasMinWidthExpansion = slots.some((s) => s.minWidth > 0);

  // equal モード、または fixed / individual モードで OS 最小幅膨張により作業領域を超過した場合に幅を再配分
  const shouldRefitWidths =
    settings.mode === 'equal' ||
    (hasMinWidthExpansion && initialObservedSum > budget + DPI_EPSILON);

  if (shouldRefitWidths) {
    const resizeFn =
      settings.mode === 'individual' ? computeIndividualShrinkWidths : computeWaterFillWidths;
    for (let attempt = 0; attempt < 3; attempt++) {
      const targetWidths = resizeFn(
        slots.map((s) => ({
          type: s.planItem.type,
          minWidth: s.minWidth,
          targetWidth:
            settings.mode === 'individual'
              ? s.planItem.rect.width
              : (s.entry?.actual.width ?? s.planItem.rect.width),
          present: Boolean(s.entry),
        })),
        budget
      );

      let learnedNewConstraint = false;
      let cursorLeft = workArea.left + margin;

      for (let i = 0; i < slots.length; i++) {
        const { planItem, entry } = slots[i];
        const nextWidth = targetWidths[i];
        // モニター右端クランプによる誤計測を避けるため、作業領域内に確実に収まる仮 left も同時に算出
        const probeLeft = Math.max(
          workArea.left,
          Math.min(cursorLeft, workArea.left + workArea.width - nextWidth)
        );
        cursorLeft += nextWidth + gap;

        if (
          !entry ||
          planItem.type === 'panel' ||
          Math.abs(entry.actual.width - nextWidth) <= DPI_EPSILON
        ) {
          continue;
        }

        const updatedWin = await chrome.windows.update(entry.record.windowId, {
          left: probeLeft,
          width: nextWidth,
        });
        if (typeof updatedWin?.state === 'string') {
          slots[i].state = updatedWin.state;
        }
        entry.actual = await measureWindow(entry.record, updatedWin);

        if (
          entry.actual.width > nextWidth + DPI_EPSILON &&
          entry.actual.width > slots[i].minWidth
        ) {
          slots[i].minWidth = entry.actual.width;
          learnedNewConstraint = true;
        }
      }
      if (!learnedNewConstraint) break;
    }
  }

  // 実測幅ベースの最終座標を計算して適用
  const rebalanced = rebalanceWithObservedWidths(
    slots.map((s) => ({
      id: s.planItem.id,
      title: s.planItem.title,
      type: s.planItem.type,
      plannedWidth: s.planItem.rect.width,
      observedWidth: s.entry?.actual.width ?? s.planItem.rect.width,
    })),
    settings,
    workArea
  );

  // 高DPI丸め誤差（各窓最大 2px）を超える実質的な作業領域超過のみ通知する
  const overflowTolerance = Math.max(4, entries.length * DPI_EPSILON);
  if (rebalanced.overflowPx > overflowTolerance) {
    notices.push(t('bg_wm_notice_os_min_width_overflow', [rebalanced.overflowPx]));
  }

  for (let i = 0; i < slots.length; i++) {
    const { planItem, entry } = slots[i];
    if (!entry) continue;
    const targetRect = rebalanced.placements[i].rect;

    const needsMove = ['left', 'top', 'width', 'height'].some(
      (k) => Math.abs(entry.actual[k] - targetRect[k]) > 1
    );

    let finalActual = entry.actual;
    if (needsMove) {
      // focused プロパティを省略して呼び出し、前面の Z オーダーが背面へ落ちないようにする
      const currentWinSnapshot = { state: slots[i].state, ...entry.actual };
      const movedWin = await placeWindow(
        entry.record,
        targetRect,
        undefined,
        displays,
        currentWinSnapshot
      );
      finalActual = await measureWindow(entry.record, movedWin);
    }

    entry.record.rect = finalActual;

    if (Math.abs(finalActual.width - planItem.rect.width) > 4) {
      adjustments.push(
        t('bg_wm_adjust_item', [planItem.title, planItem.rect.width, finalActual.width])
      );
    }
  }

  return { adjustments, notices };
}

/* ==================== 設定タブ起動 ==================== */

/**
 * 対象の通常ウィンドウが最小化されている場合は state: 'normal' で復帰させてから前面へフォーカスする
 * （最大化等の状態は維持し、最小化時のみ解除する）
 */
async function focusAndRestoreNormalWindow(windowId, knownWin = null) {
  let win = knownWin;
  if (!win || typeof win.state !== 'string') {
    try {
      win = await chrome.windows.get(windowId);
    } catch {
      win = null;
    }
  }
  const updateProps =
    win?.state === 'minimized'
      ? { state: 'normal', focused: true }
      : { focused: true };
  await chrome.windows.update(windowId, updateProps);
}

/**
 * 設定画面（src/editor/editor.html）を開く。
 * - ハッシュ・クエリが付いていてもオリジン＋パス一致で既存タブを再利用します。
 * - 対象ウィンドウが最小化されている場合は最小化を解除して前面表示し、通常窓選択時は非シークレット窓を優先します。
 */
export async function openSettingsTab() {
  const targetUrl = getEditorUrl();
  const savedData = await chrome.storage.session.get(SESSION_KEYS.SETTINGS_TAB);
  const savedTabId = savedData[SESSION_KEYS.SETTINGS_TAB];

  const isSameEditorUrl = (url) => typeof url === 'string' && url.split(/[?#]/)[0] === targetUrl;

  let tab = null;
  if (Number.isInteger(savedTabId)) {
    try {
      const candidate = await chrome.tabs.get(savedTabId);
      if (isSameEditorUrl(candidate.url)) {
        tab = candidate;
      }
    } catch {
      // 既に閉じられている
    }
  }

  if (!tab) {
    try {
      const existing = await chrome.tabs.query({ url: `${targetUrl}*` });
      tab = existing.find((t) => !t.incognito) || existing[0] || null;
    } catch {
      // ignore
    }
  }

  if (tab) {
    await chrome.tabs.update(tab.id, { active: true });
    await focusAndRestoreNormalWindow(tab.windowId);
  } else {
    const normalWindows = await chrome.windows.getAll({ windowTypes: ['normal'] });
    const candidates = normalWindows.filter((w) => !w.incognito);
    const pool = candidates.length > 0 ? candidates : normalWindows;
    const hostWin = pool.find((w) => w.focused) || pool[0];
    if (hostWin) {
      tab = await chrome.tabs.create({ url: targetUrl, windowId: hostWin.id, active: true });
      await focusAndRestoreNormalWindow(hostWin.id, hostWin);
    } else {
      const createdWin = await chrome.windows.create({
        url: targetUrl,
        type: 'normal',
        focused: true,
      });
      tab = createdWin.tabs?.[0] || null;
    }
  }

  if (Number.isInteger(tab?.id)) {
    await chrome.storage.session.set({ [SESSION_KEYS.SETTINGS_TAB]: tab.id });
  }
}

/* ==================== レイアウト展開・初期配置復元・一括終了・状態スナップショット ==================== */

/**
 * レイアウトを適用し、必要なポップアップウィンドウを展開・再利用・整列する。
 */
export async function applyLayout(
  rawSettings,
  displayId,
  senderWindowId,
  layoutIndex = null,
  { isCancelled = () => false } = {}
) {
  const { settings } = parseSettingsWithReport(rawSettings);
  if (!settings) {
    throw new Error(t('bg_wm_err_invalid_layout'));
  }

  const { display, displays, fallbackNotices } = await chooseDisplay(
    settings,
    displayId,
    senderWindowId
  );
  const plan = buildLayoutPlan(settings, display.workArea);
  const existingWindowMap = await fetchPopupWindowMap();
  const oldRecords = await getAliveRecords({ windowMap: existingWindowMap });

  const created = [];
  const nextRecords = [];
  const startupTasks = [];
  const staggeredNavTasks = [];
  const rollbackRects = [];
  const entries = [];
  let committed = false;
  let aborted = false;
  const shouldAbort = () => aborted || isCancelled();
  const LAUNCH_URL_STAGGER_MS = 500;

  try {
    if (shouldAbort()) {
      throw new Error(t('bg_wm_err_launch_aborted'));
    }

    // 1. 既存再利用と新規生成に振り分け、新規ウィンドウは全件一斉に並列オープンする
    //    （操作パネルは即パネル URL、新規 X カラムは空白 about:blank で先に枠を整列し、後から 500ms ずつ X URL を流し込む）
    const slotItems = plan.map((planItem) => {
      const kind = planItem.type === 'panel' ? 'panel' : 'x';
      const url = kind === 'panel' ? getPanelUrl() : safeXUrl(planItem.url);
      const tabNum = getStartupTab(planItem);
      const reused = oldRecords.find(
        (r) => r.id === planItem.id && r.kind === kind && r.url === url
      );
      return { planItem, kind, url, tabNum, reused };
    });

    const createTargets = slotItems.filter((s) => !s.reused);
    const createResults = await Promise.allSettled(
      createTargets.map((s) =>
        chrome.windows.create({
          url: s.kind === 'panel' ? s.url : 'about:blank',
          type: 'popup',
          ...s.planItem.rect,
          focused: true,
        })
      )
    );

    const createdWinByPlanId = new Map();
    let createFailure = null;
    for (let i = 0; i < createTargets.length; i++) {
      const s = createTargets[i];
      const res = createResults[i];
      if (res.status === 'fulfilled') {
        const win = res.value;
        if (Number.isInteger(win?.id) && Number.isInteger(win.tabs?.[0]?.id)) {
          createdWinByPlanId.set(s.planItem.id, win);
          created.push({
            id: s.planItem.id,
            title: s.planItem.title,
            kind: s.kind,
            url: s.url,
            windowId: win.id,
            tabId: win.tabs[0].id,
            startupTab: s.tabNum,
            startupResult: s.tabNum ? 'pending' : 'skipped',
            rect: s.planItem.rect,
          });
        } else {
          if (win?.id != null) await chrome.windows.remove(win.id).catch(() => {});
          createFailure = createFailure || new Error(t('bg_wm_err_create_window'));
        }
      } else {
        createFailure = createFailure || res.reason || new Error(t('bg_wm_err_create_window'));
      }
    }

    if (createFailure) {
      throw createFailure;
    }
    if (shouldAbort()) {
      throw new Error(t('bg_wm_err_launch_aborted'));
    }

    if (created.length > 0) {
      await writeManagedRecords([...oldRecords, ...created]);
    }

    const placeJobs = [];
    for (const s of slotItems) {
      if (s.reused) {
        const cachedWin = existingWindowMap.get(s.reused.windowId);
        const win = hasWindowStateAndBounds(cachedWin)
          ? cachedWin
          : await chrome.windows.get(s.reused.windowId);
        rollbackRects.push({
          record: s.reused,
          state: win.state,
          rect: { left: win.left, top: win.top, width: win.width, height: win.height },
        });
        const tabChanged = s.reused.startupTab !== s.tabNum;
        const record = {
          ...s.reused,
          title: s.planItem.title,
          startupTab: s.tabNum,
          startupResult: s.tabNum && !tabChanged ? s.reused.startupResult : 'pending',
          rect: s.planItem.rect,
        };
        if (s.tabNum && (tabChanged || record.startupResult !== 'selected')) {
          startupTasks.push({ record, navigate: true });
        }
        nextRecords.push(record);
        entries.push({ record, planItem: s.planItem });
        placeJobs.push(placeWindow(record, s.planItem.rect, true, displays, win));
      } else {
        const win = createdWinByPlanId.get(s.planItem.id);
        const record = created.find((r) => r.id === s.planItem.id && r.windowId === win.id);
        if (s.kind === 'x') {
          staggeredNavTasks.push(record);
        }
        if (s.tabNum) {
          startupTasks.push({ record, navigate: false });
        }
        nextRecords.push(record);
        entries.push({ record, planItem: s.planItem });
        placeJobs.push(placeWindow(record, s.planItem.rect, true, displays, win));
      }
    }

    await Promise.all(placeJobs);

    if (shouldAbort()) {
      throw new Error(t('bg_wm_err_launch_aborted'));
    }

    const { adjustments, notices: verifyNotices } = await verifyAndAdjustPlacement(
      entries,
      settings,
      display.workArea,
      plan,
      displays
    );
    const notices = [...fallbackNotices, ...verifyNotices];

    if (shouldAbort()) {
      throw new Error(t('bg_wm_err_launch_aborted'));
    }

    const obsolete = oldRecords.filter((r) => !nextRecords.some((n) => n.windowId === r.windowId));
    const failedClose = [];
    if (obsolete.length > 0) {
      const obsoleteMap = await fetchPopupWindowMap(obsolete.map((r) => r.windowId));
      for (const r of obsolete) {
        try {
          await removeManagedRecord(r, obsoleteMap);
        } catch {
          failedClose.push(r);
        }
      }
    }

    const signature = layoutSignature(settings);
    const normalizedLayoutIndex = Number.isInteger(layoutIndex) ? layoutIndex : null;
    await commitLayoutSession([...nextRecords, ...failedClose], {
      settings,
      displayId: display.id,
      signature,
      layoutIndex: normalizedLayoutIndex,
      adjustments,
      notices,
    });
    committed = true;

    // 2. 起動完了後のフォーカスを「一番左の X カラム」へ固定し、毎回同じ選択状態にする
    const focusTarget = nextRecords.find((r) => r.kind === 'x') || nextRecords[0];
    if (focusTarget && !shouldAbort()) {
      await chrome.windows.update(focusTarget.windowId, { focused: true }).catch(() => {});
    }

    // 3. 再利用ホームカラムは即座に、新規 X カラムは 500ms 間隔で URL 流し込み直後から
    //    並行してタブ待機を開始（complete 待ちを避け、投稿描画直後に素早く切り替える）
    const startupPromises = [];
    const navFailureWarnings = [];
    const startTabSelection = (record, navigate) => {
      startupPromises.push(
        selectHomeStartupTab(record, {
          navigate,
          isCancelled: shouldAbort,
          tryWhileLoading: !navigate,
        }).then((res) => {
          record.startupResult = res;
          return res;
        })
      );
    };

    const newStartupSet = new Set(staggeredNavTasks);
    for (const task of startupTasks) {
      if (!newStartupSet.has(task.record)) {
        startTabSelection(task.record, task.navigate);
      }
    }

    for (let i = 0; i < staggeredNavTasks.length; i++) {
      if (shouldAbort()) break;
      if (i > 0) {
        await sleep(LAUNCH_URL_STAGGER_MS);
        if (shouldAbort()) break;
      }
      const rec = staggeredNavTasks[i];
      let navOk = true;
      try {
        await chrome.tabs.update(rec.tabId, { url: rec.url });
      } catch {
        navOk = false;
        navFailureWarnings.push(t('bg_xa_warn_reload_start_failed', [rec.title || rec.id]));
        if (rec.startupTab > 0) rec.startupResult = 'error';
      }
      if (navOk && rec.startupTab > 0) {
        startTabSelection(rec, false);
      }
    }

    // 4. 起動時タブ選択の完了を待機し、確定した startupResult を session に反映（失敗しても展開状態は維持）
    if (startupPromises.length > 0) {
      await Promise.all(startupPromises);
      if (!shouldAbort()) {
        await writeManagedRecords([...nextRecords, ...failedClose]);
      }
    }

    const warnings = [...notices, ...navFailureWarnings];
    if (adjustments.length) {
      warnings.push(
        t('bg_wm_warn_os_width_adjust', [adjustments.join(t('bg_wm_adjust_joiner'))])
      );
    }
    if (failedClose.length) {
      warnings.push(t('bg_wm_warn_close_old_partial'));
    }
    const tabFailures = nextRecords.filter(
      (r) => r.startupTab && r.startupResult !== 'selected' && r.startupResult !== 'cancelled'
    );
    if (tabFailures.length) {
      warnings.push(...tabFailures.map(formatStartupTabWarning));
    }

    return {
      ok: true,
      count: nextRecords.filter((r) => r.kind === 'x').length,
      warning: warnings.join(' / '),
    };
  } catch (err) {
    aborted = true;
    if (!committed) {
      const stranded = [];
      if (created.length > 0) {
        const createdMap = await fetchPopupWindowMap(created.map((r) => r.windowId)).catch(
          () => null
        );
        for (const r of created) {
          try {
            await removeManagedRecord(r, createdMap);
          } catch {
            stranded.push(r);
          }
        }
      }
      for (const rb of rollbackRects) {
        await restoreWindowRollback(rb, displays).catch(() => {});
      }
      await writeManagedRecords([...oldRecords, ...stranded]).catch(() => {});
    }
    throw err;
  }
}

/**
 * 展開中のウィンドウを設定済みの初期配置へ戻し、すべて前面に表示する。
 * - 手動の「×」等で一部のウィンドウが閉じられていた場合は applyLayout を呼び出し、
 *   開いているウィンドウはリロードせず再利用したまま、閉じたウィンドウのみ元の構成どおり復元します。
 */
export async function initialPlacement({ senderWindowId, isCancelled = () => false } = {}) {
  const existingWindowMap = await fetchPopupWindowMap();
  const alive = await getAliveRecords({ windowMap: existingWindowMap });
  if (!alive.length) {
    return { ok: false, error: t('bg_wm_err_no_open_windows') };
  }

  const appliedData = await chrome.storage.session.get(SESSION_KEYS.APPLIED);
  const applied = appliedData[SESSION_KEYS.APPLIED];
  if (!applied?.settings) {
    return { ok: false, error: t('bg_wm_err_apply_layout_first') };
  }

  const { display, displays, fallbackNotices } = await chooseDisplay(
    applied.settings,
    applied.displayId,
    senderWindowId
  );
  const plan = buildLayoutPlan(applied.settings, display.workArea);

  const matchedPairs = [];
  for (const planItem of plan) {
    const expectedKind = planItem.type === 'panel' ? 'panel' : 'x';
    const expectedUrl = expectedKind === 'panel' ? getPanelUrl() : safeXUrl(planItem.url);
    const record = alive.find(
      (r) => r.id === planItem.id && r.kind === expectedKind && r.url === expectedUrl
    );
    if (record) {
      matchedPairs.push({ record, planItem });
    }
  }

  // 手動の「×」等で一部のウィンドウが閉じられていた場合は、開いている窓を再利用しつつ欠損窓のみ復元する
  if (matchedPairs.length < plan.length) {
    return applyLayout(
      applied.settings,
      applied.displayId,
      senderWindowId,
      applied.layoutIndex,
      { isCancelled }
    );
  }

  const rollbackRects = [];
  const entries = [];
  const warnings = [];

  try {
    for (const { record, planItem } of matchedPairs) {
      if (isCancelled()) {
        throw new Error(t('bg_wm_err_realign_aborted'));
      }
      const cachedWin = existingWindowMap.get(record.windowId);
      const win = hasWindowStateAndBounds(cachedWin)
        ? cachedWin
        : await chrome.windows.get(record.windowId);
      rollbackRects.push({
        record,
        state: win.state,
        rect: { left: win.left, top: win.top, width: win.width, height: win.height },
      });
      entries.push({ record, planItem });
      await placeWindow(record, planItem.rect, true, displays, win);
    }

    if (isCancelled()) {
      throw new Error(t('bg_wm_err_realign_aborted'));
    }

    const { adjustments, notices: verifyNotices } = await verifyAndAdjustPlacement(
      entries,
      applied.settings,
      display.workArea,
      plan,
      displays
    );
    const notices = [...fallbackNotices, ...verifyNotices];
    warnings.push(...notices);
    if (adjustments.length) {
      warnings.push(
        t('bg_wm_warn_os_width_adjust', [adjustments.join(t('bg_wm_adjust_joiner'))])
      );
    }

    await commitLayoutSession(alive, {
      ...applied,
      displayId: display.id,
      adjustments,
      notices,
    });

    return {
      ok: true,
      count: entries.filter((e) => e.record.kind === 'x').length,
      warning: warnings.join(' / '),
    };
  } catch (err) {
    for (const rb of rollbackRects) {
      await restoreWindowRollback(rb, displays).catch(() => {});
    }
    return { ok: false, error: t('bg_wm_err_rollback_note', [err.message]) };
  }
}

/**
 * すべての管理ウィンドウを閉じる（X カラム群を並列で一斉クローズした直後に操作パネルを最後に閉じる）。
 * - fetchPopupWindowMap() 1回で生存確認と複数タブ保持チェックを一括実行します。
 */
export async function closeAllWindows() {
  const saved = await getManagedRecords();
  if (saved.length === 0) {
    await chrome.storage.session.remove([SESSION_KEYS.APPLIED, SESSION_KEYS.AUTO_FEEDBACK]);
    return { ok: true, closed: 0 };
  }

  const windowMap = await fetchPopupWindowMap(saved.map((r) => r.windowId));
  const alive = await getAliveRecords({
    persistCleanup: false,
    windowMap,
    savedRecords: saved,
  });

  const xRecords = alive.filter((r) => r.kind !== 'panel');
  const panelRecords = alive.filter((r) => r.kind === 'panel');
  const failed = [];

  // 1. X カラム群を Promise.allSettled で一斉並列クローズ
  if (xRecords.length > 0) {
    const xResults = await Promise.allSettled(
      xRecords.map((record) => removeManagedRecord(record, windowMap))
    );
    xResults.forEach((res, idx) => {
      if (res.status === 'rejected') {
        failed.push(xRecords[idx]);
      }
    });
  }

  // 2. X カラム群のクローズ完了直後に操作パネルを最後にクローズ
  if (panelRecords.length > 0) {
    const panelResults = await Promise.allSettled(
      panelRecords.map((record) => removeManagedRecord(record, windowMap))
    );
    panelResults.forEach((res, idx) => {
      if (res.status === 'rejected') {
        failed.push(panelRecords[idx]);
      }
    });
  }

  await writeManagedRecords(failed);
  if (failed.length === 0) {
    await chrome.storage.session.remove([SESSION_KEYS.APPLIED, SESSION_KEYS.AUTO_FEEDBACK]);
  }

  return failed.length > 0
    ? { ok: false, error: t('bg_wm_err_close_partial') }
    : { ok: true, closed: alive.length };
}

/**
 * エディター・操作パネル向けの状態サマリーを構築する。
 * - fetchPopupWindowMap() 1回と chrome.storage.session.get([RECORDS, APPLIED, AUTO_REFRESH, AUTO_FEEDBACK]) 1回を
 *   Promise.all で並列取得し、生存照合から座標移動検査（moved）まで同じ windowMap 上で 1 パス完結させます。
 */
export async function getStatusSnapshot({
  isOpening = false,
  autoRefresh = undefined,
  persistCleanup = true,
  closeOrphanPanel = false,
  onCleaned = null,
} = {}) {
  const canPersist = () =>
    typeof persistCleanup === 'function' ? Boolean(persistCleanup()) : Boolean(persistCleanup);

  const [windowMap, sessionData] = await Promise.all([
    fetchPopupWindowMap(),
    chrome.storage.session.get([
      SESSION_KEYS.RECORDS,
      SESSION_KEYS.APPLIED,
      SESSION_KEYS.AUTO_REFRESH,
      SESSION_KEYS.AUTO_FEEDBACK,
    ]),
  ]);

  const savedRecords = Array.isArray(sessionData?.[SESSION_KEYS.RECORDS])
    ? sessionData[SESSION_KEYS.RECORDS]
    : [];
  checkStorageRefConsistency();
  if (!idCacheHydrated) {
    syncManagedIdCache(savedRecords);
  }

  const alive = await getAliveRecords({
    persistCleanup,
    closeOrphanPanel,
    windowMap,
    savedRecords,
  });

  const didCleanup = canPersist() && alive.length !== savedRecords.length;
  const clearedAll = didCleanup && savedRecords.length > 0 && alive.length === 0;

  // アイドル時に閉鎖窓または孤立パネルを掃除した場合のみコールバック（自動更新オーナー検証等）を実行
  if (didCleanup && typeof onCleaned === 'function') {
    await onCleaned(alive);
  }

  let resolvedAutoRefresh =
    autoRefresh !== undefined ? autoRefresh : sessionData?.[SESSION_KEYS.AUTO_REFRESH] || null;

  if (autoRefresh === undefined && resolvedAutoRefresh) {
    const isExpired =
      typeof resolvedAutoRefresh.nextAt === 'number' &&
      resolvedAutoRefresh.nextAt < Date.now() - AUTO_REFRESH_EXPIRED_GRACE_MS;
    if (didCleanup || isExpired) {
      resolvedAutoRefresh = await getAutoRefreshState();
    }
  }

  const applied = clearedAll ? null : sessionData?.[SESSION_KEYS.APPLIED] || null;
  const rawFeedback = clearedAll ? undefined : sessionData?.[SESSION_KEYS.AUTO_FEEDBACK];

  // { text, ts, isError } 形式と旧文字列形式の両方を安全に読み取る
  const autoRefreshFeedback =
    typeof rawFeedback === 'string'
      ? rawFeedback
      : typeof rawFeedback?.text === 'string'
        ? rawFeedback.text
        : '';
  const autoRefreshFeedbackAt =
    typeof rawFeedback?.ts === 'number' && Number.isFinite(rawFeedback.ts)
      ? rawFeedback.ts
      : 0;
  const autoRefreshFeedbackIsError = Boolean(rawFeedback?.isError);

  // 手動での大きな移動・リサイズ（許容誤差 8px 超）を同じ windowMap から 0 IPC で検出
  let moved = false;
  for (const record of alive) {
    const win = windowMap.get(record.windowId);
    if (
      win &&
      record.rect &&
      ['left', 'top', 'width', 'height'].some((k) => Math.abs(win[k] - record.rect[k]) > 8)
    ) {
      moved = true;
      break;
    }
  }

  const expectedItems = applied?.settings?.items?.filter((x) => x.enabled) || [];
  const structureMatches =
    alive.length > 0 &&
    Boolean(applied) &&
    alive.length === expectedItems.length &&
    expectedItems.every((item) => {
      const expectedKind = item.type === 'panel' ? 'panel' : 'x';
      const expectedUrl = expectedKind === 'panel' ? getPanelUrl() : safeXUrl(item.url);
      return alive.some(
        (r) =>
          r.id === item.id &&
          r.kind === expectedKind &&
          r.url === expectedUrl &&
          r.startupTab === getStartupTab(item)
      );
    });

  const tabFailures = alive.filter((r) => r.startupTab && r.startupResult !== 'selected');
  const warnings = [
    ...tabFailures.map(formatStartupTabWarning),
    ...(applied?.notices || []),
    ...(moved ? [t('bg_wm_warn_windows_moved')] : []),
    ...(applied?.adjustments?.length
      ? [t('bg_wm_warn_os_width_adjust', [applied.adjustments.join(t('bg_wm_adjust_joiner'))])]
      : []),
  ];

  return {
    ok: true,
    autoRefresh: resolvedAutoRefresh,
    autoRefreshFeedback,
    autoRefreshFeedbackAt,
    autoRefreshFeedbackIsError,
    openCount: alive.filter((r) => r.kind === 'x').length,
    totalWindowCount: alive.length,
    // OS 補正警告や一時的なタブ失敗があっても、構成一致していれば論理的な適用済み署名を維持する
    applied: structureMatches && !moved ? layoutSignature(applied.settings) : '',
    appliedLayoutIndex:
      alive.length > 0 && Number.isInteger(applied?.layoutIndex) ? applied.layoutIndex : null,
    isOpening,
    tabResults: alive
      .filter((r) => r.startupTab)
      .map((r) => ({
        id: r.id,
        number: r.startupTab,
        result: r.startupResult || 'pending',
        message:
          r.startupResult === 'selected'
            ? t('bg_wm_tab_selected_ok')
            : formatStartupTabWarning(r),
      })),
    warning: warnings.join(' / '),
  };
}
