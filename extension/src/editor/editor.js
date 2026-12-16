/**
 * Multi-Column for X — 本番レイアウトエディター アプリ状態・UI配線モジュール（ES Modules / MV3 CSP 準拠）
 *
 * モジュール構成（循環参照なしの3分割）：
 * - editor.js（本ファイル）：アプリ状態・ストレージ同期（P-8 最適化）・3レイアウトタブ・ポップオーバー／追加モーダル・JSON入出力・起動／ロック制御
 * - canvas-view.js        ：URL判定・ジオメトリ＆表示スケール計算・容量レール更新・カード構築・DOMインプレース更新（P-3）
 * - drag-resize.js        ：座標キャッシュ付きカード D&D・操作パネル行上下 D&D・差分スキップ付き個別幅リサイズ（P-4）
 */

import {
  DEFAULT_REFRESH_SEC,
  LIMITS,
  PRESETS,
  REFRESH_OPTIONS,
  SESSION_KEYS,
  WORKSPACE_STORAGE_KEY,
  getPanelActionLabel,
  getPresetTitle,
} from '../shared/constants.js';
import { applyDocumentI18n, formatNumber, t } from '../shared/i18n.js';
import { EDITOR_ICONS as ICONS, escapeHtml } from '../shared/icons.js';
import {
  buildAutoLaunchUrl,
  clampInt,
  createColumnId,
  createDefaultLayoutForSlot,
  createDefaultWorkspace,
  getStartupTab,
  isHomeColumn,
  parseAutoLaunchParams,
  parseSettingsWithReport,
  parseWorkspaceWithReport,
  resolveUniqueColumnTitle,
  safeXUrl,
} from '../shared/settings.js';
import {
  MIN_COLUMN_VISUAL_WIDTH,
  computeCurrentGeometry,
  detectIconKey,
  getOrderedPanelEntries,
  hasMatchingCanvasCards,
  refreshColumnCardContentInPlace,
  refreshPanelCardBodyInPlace,
  renderCanvasTrack,
  updateCanvasLayoutInPlace,
  updateCapacityDisplay,
} from './canvas-view.js';
import {
  attachPanelRowDragEvents,
  createCardDragController,
  createColumnResizeController,
} from './drag-resize.js';

const HAS_CHROME_EXT =
  typeof chrome !== 'undefined' &&
  Boolean(chrome.runtime?.id) &&
  typeof chrome.runtime.sendMessage === 'function';

const PREVIEW_STORAGE_KEY = 'xmc_editor_preview_ws_v1';
const PREVIEW_THEME_KEY = 'xmc_editor_preview_theme';

/** JSON 読み込みファイルサイズ上限（1MB） */
const MAX_IMPORT_JSON_BYTES = 1024 * 1024;

/** ユーザータブでユーザーIDとして誤登録させない X 予約パス */
const RESERVED_USER_PATHS = new Set([
  'i',
  'home',
  'search',
  'explore',
  'notifications',
  'messages',
  'settings',
  'compose',
  'intent',
  'hashtag',
]);

// ローカルプレビュー時のみ使用するフォールバックモニター一覧
const PREVIEW_DISPLAYS = [
  { id: 'preview-1920', label: t('editor_preview_display_main', ['1920×1040']), isPrimary: true, workArea: { left: 0, top: 0, width: 1920, height: 1040 } },
  { id: 'preview-2560', label: t('editor_preview_display_wqhd', ['2560×1400']), isPrimary: false, workArea: { left: 1920, top: 0, width: 2560, height: 1400 } },
  { id: 'preview-3440', label: t('editor_preview_display_ultrawide', ['3440×1400']), isPrimary: false, workArea: { left: 4480, top: 0, width: 3440, height: 1400 } },
  { id: 'preview-1440', label: t('editor_preview_display_laptop', ['1440×860']), isPrimary: false, workArea: { left: 0, top: 1040, width: 1440, height: 860 } },
];

applyDocumentI18n(document, 'editor_page_title');

// =========================================================
// アプリ状態
// =========================================================
let workspace = createDefaultWorkspace();
let state = workspace.layouts[0];
let displays = [];
let currentDisplayId = null;
let lastMonitorOptionsSig = '';

let isMultiColumnRunning = false;
let runningLayoutIndex = null;
let isBusy = false;

let renamingSlotIndex = null;
let activeRenameControl = null;
let activePopoverItemId = null;
let activePopoverCloseHook = null;
let activePanelRowCleanup = null;
let activeCustomTab = 'search';
let undoSnapshot = null;
let toastTimer = null;
let isToastPaused = false;
let currentColScale = 0.58;
let layoutUpdateRafId = 0;
let trackScrollRafId = 0;
let saveTimer = null;
let saveChain = Promise.resolve();

// 自タブ保存スナップショット管理（P-8：chrome.storage.onChanged の自己エコー高速判定用）
let lastSavedWorkspaceJson = '';
const recentSavedJsons = new Set();
let pendingExternalWorkspace = null;

// =========================================================
// DOM 参照
// =========================================================
const appShell = document.querySelector('.app-shell');
const layoutTabsHost = document.getElementById('layoutTabsHost');
const adminMenuBtn = document.getElementById('adminMenuBtn');
const adminMenuPopover = document.getElementById('adminMenuPopover');
const launchUrlTargetLabel = document.getElementById('launchUrlTargetLabel');
const copyLaunchUrlBtn = document.getElementById('copyLaunchUrlBtn');
const exportJsonBtn = document.getElementById('exportJsonBtn');
const importJsonBtn = document.getElementById('importJsonBtn');
const importJsonFileInput = document.getElementById('importJsonFileInput');
const resetDefaultBtn = document.getElementById('resetDefaultBtn');
const themeToggleBtn = document.getElementById('themeToggleBtn');
const themeIconSlot = document.getElementById('themeIconSlot');
const launchBtn = document.getElementById('launchBtn');

const monitorStageBox = document.getElementById('monitorStageBox');
const monitorSelect = document.getElementById('monitorSelect');
const widthSegmentBtns = Array.from(document.querySelectorAll('[data-width-mode]'));
const fixedWidthGroup = document.getElementById('fixedWidthGroup');
const fixedWidthSelect = document.getElementById('fixedWidthSelect');
const alignBtns = Array.from(document.querySelectorAll('[data-align]'));
const windowGapInput = document.getElementById('windowGapInput');
const windowGapVal = document.getElementById('windowGapVal');
const capacityText = document.getElementById('capacityText');
const capacityUsedStrong = document.getElementById('capacityUsedStrong');
const capacityRestSpan = document.getElementById('capacityRestSpan');
const capacityRail = document.getElementById('capacityRail');
const capacityFill = document.getElementById('capacityFill');
const monitorFrame = document.getElementById('monitorFrame');
const monitorTrack = document.getElementById('monitorTrack');
const insertionGuide = document.getElementById('insertionGuide');

const inlinePopover = document.getElementById('inlinePopover');
const popoverTitle = document.getElementById('popoverTitle');
const popoverContent = document.getElementById('popoverContent');
const popoverCloseBtn = document.getElementById('popoverCloseBtn');
const popoverFooterCloseBtn = document.getElementById('popoverFooterCloseBtn');

const addModalBackdrop = document.getElementById('addModalBackdrop');
const addModalCloseBtn = document.getElementById('addModalCloseBtn');
const addModalFooterCloseBtn = document.getElementById('addModalFooterCloseBtn');
const basicPresetGrid = document.getElementById('basicPresetGrid');
const customTypeTabs = Array.from(document.querySelectorAll('[data-custom-tab]'));
const customAddForm = document.getElementById('customAddForm');
const customAddInput = document.getElementById('customAddInput');
const customFormError = document.getElementById('customFormError');

const runningModalBackdrop = document.getElementById('runningModalBackdrop');
const runningModalTitle = document.getElementById('runningModalTitle');
const runningRefocusBtn = document.getElementById('runningRefocusBtn');
const runningCloseAllBtn = document.getElementById('runningCloseAllBtn');

const toastBar = document.getElementById('toastBar');
const toastMessage = document.getElementById('toastMessage');
const toastUndoBtn = document.getElementById('toastUndoBtn');

/** canvas-view.js へ渡す描画系 DOM バンドル */
const canvasDom = {
  monitorTrack,
  capacityText,
  capacityUsedStrong,
  capacityRestSpan,
  capacityRail,
  capacityFill,
};

// =========================================================
// Chrome 拡張機能通信 ＆ 永続化（P-8 重複シリアライズ排除） ＆ 外部変更同期
// =========================================================
function sendExtMessage(type, payload = {}) {
  if (!HAS_CHROME_EXT) {
    return Promise.resolve({ ok: false, previewMode: true });
  }
  return chrome.runtime
    .sendMessage({ type, payload })
    .then((res) => res || { ok: false, error: t('toast_no_bg_response') })
    .catch((err) => ({ ok: false, error: err?.message || String(err) }));
}

/**
 * 保存済み JSON 文字列を直近履歴 Set に記録する（自己エコーの O(1) 即時判定用）
 */
function recordSavedJson(json) {
  if (typeof json !== 'string' || !json) return;
  lastSavedWorkspaceJson = json;
  recentSavedJsons.add(json);
  if (recentSavedJsons.size > 24) {
    const oldest = recentSavedJsons.values().next().value;
    recentSavedJsons.delete(oldest);
  }
}

function syncActiveLayoutRef() {
  workspace.activeIndex = clampInt(workspace.activeIndex, 0, LIMITS.MAX_LAYOUTS - 1, 0);
  state = workspace.layouts[workspace.activeIndex];
  workspace.layouts.forEach((lay) => {
    lay.theme = workspace.theme;
  });
}

function replaceLayoutAtSlot(slotIndex, nextLayout) {
  const safeSlot = clampInt(slotIndex, 0, LIMITS.MAX_LAYOUTS - 1, 0);
  const { settings } = parseSettingsWithReport({
    ...nextLayout,
    theme: workspace.theme,
  });
  const normalized = settings || createDefaultLayoutForSlot(safeSlot);
  normalized.theme = workspace.theme;
  workspace.layouts[safeSlot] = normalized;
  if (workspace.activeIndex === safeSlot) {
    state = normalized;
  }
}

/**
 * 現在のワークスペースを 1 回の parseWorkspaceWithReport で正規化クローンして保存する（P-8）
 */
function persistWorkspaceNow() {
  workspace.layouts[workspace.activeIndex] = state;
  workspace.layouts.forEach((lay) => {
    lay.theme = workspace.theme;
  });

  // 自タブでの保存が確定したため、それ以前の外部保留スナップショットで巻き戻さない
  pendingExternalWorkspace = null;

  // JSON.parse(JSON.stringify()) を廃止し、parseWorkspaceWithReport 1回で正規化クローンを作る
  const { workspace: normalized } = parseWorkspaceWithReport(workspace);
  const snapshot = normalized || workspace;
  const json = JSON.stringify(snapshot);

  if (!HAS_CHROME_EXT) {
    try {
      localStorage.setItem(PREVIEW_STORAGE_KEY, json);
    } catch (_) {}
    return Promise.resolve({ ok: true });
  }

  recordSavedJson(json);

  saveChain = saveChain
    .then(() => sendExtMessage('SAVE_WORKSPACE', { workspace: snapshot }))
    .then((res) => {
      if (res?.ok && res.workspace) {
        recordSavedJson(JSON.stringify(res.workspace));
      } else if (!res?.ok && res?.error) {
        showToast(t('toast_save_failed', [res.error]));
      }
      return res;
    })
    .catch(() => {});
  return saveChain;
}

function scheduleSave(immediate = false) {
  // Undo 対象操作の後に別の保存編集が行われた時点で古い全体スナップショットを失効させ、後続編集の上書き消失を防ぐ
  if (undoSnapshot) {
    clearUndoToast();
  }
  pendingExternalWorkspace = null;
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (immediate) {
    return persistWorkspaceNow();
  }
  saveTimer = setTimeout(() => {
    saveTimer = null;
    persistWorkspaceNow();
  }, 160);
  return saveChain;
}

function loadPreviewWorkspace() {
  try {
    const raw = localStorage.getItem(PREVIEW_STORAGE_KEY);
    if (raw) {
      const parsed = parseWorkspaceWithReport(JSON.parse(raw));
      if (parsed.workspace) return parsed.workspace;
    }
  } catch (_) {}
  return createDefaultWorkspace();
}

// =========================================================
// D&D ＆ 個別幅リサイズコントローラーの初期化配線
// =========================================================
const columnResizeController = createColumnResizeController({
  getState: () => state,
  getColScale: () => currentColScale,
  getActivePopoverItemId: () => activePopoverItemId,
  onLiveCapacityUpdate: () => {
    const { areaW, totalUsedPx, remainingPx } = computeCurrentGeometry(state, getSelectedDisplay());
    updateCapacityDisplay(canvasDom, state, areaW, totalUsedPx, remainingPx);
  },
  onResizeEnd: () => {
    // すでにインプレース反映済みのためフル renderCanvas() を呼ばず updateCanvasLayoutInPlace のみで確定
    scheduleSave(true);
    syncCanvasLayoutOnly({ syncControls: false });
    flushPendingExternalWorkspaceIfIdle();
  },
});

const cardDragController = createCardDragController({
  monitorStageBox,
  monitorFrame,
  monitorTrack,
  insertionGuide,
  getState: () => state,
  isResizing: () => columnResizeController.isResizing(),
  onDragStart: () => {
    closeInlinePopover();
    closeHeaderPopovers();
  },
  onReorder: (fromIndex, destIndex) => {
    const [moved] = state.items.splice(fromIndex, 1);
    state.items.splice(destIndex, 0, moved);
    scheduleSave(true);
    renderCanvas();
  },
  onDragEnd: () => {
    flushPendingExternalWorkspaceIfIdle();
  },
});

/** canvas-view.js のカード本体構築へ渡す共通コールバック群 */
const cardCallbacks = {
  isClickSuppressed: () => cardDragController.isClickSuppressed(),
  onTogglePopover: (itemId) => toggleInlinePopover(itemId),
  onDeleteColumn: (itemId) => deleteColumnById(itemId),
  onOpenAddModal: () => {
    closeInlinePopover();
    closeHeaderPopovers();
    openAddModal();
  },
};

/** ユーザーがポップオーバー・モーダル・リネーム・D&D等で編集中か判定する */
function isUserActivelyEditing() {
  return Boolean(
    renamingSlotIndex !== null ||
      activePopoverItemId !== null ||
      addModalBackdrop?.classList.contains('is-open') ||
      cardDragController.isDragging() ||
      columnResizeController.isResizing() ||
      saveTimer !== null
  );
}

/** 他タブや操作パネルからの外部設定更新を安全に反映する */
function applyExternalWorkspace(incomingWs, incomingJson = '') {
  if (undoSnapshot) {
    clearUndoToast();
  }
  recordSavedJson(incomingJson || JSON.stringify(incomingWs));
  workspace = incomingWs;
  syncActiveLayoutRef();
  applyTheme(workspace.theme, false);
  renderCanvas();
}

function flushPendingExternalWorkspaceIfIdle() {
  if (!pendingExternalWorkspace || isUserActivelyEditing()) return;
  const nextWs = pendingExternalWorkspace;
  pendingExternalWorkspace = null;
  applyExternalWorkspace(nextWs);
}

/** 背面シェル（appShell）の inert 状態を起動中・処理中ロック＆追加モーダルと連動させる */
function syncAppShellInert() {
  if (!appShell) return;
  const isAddModalOpen = Boolean(addModalBackdrop?.classList.contains('is-open'));
  appShell.inert = Boolean(isMultiColumnRunning || isAddModalOpen || isBusy);
}

// =========================================================
// 実モニター管理（chrome.system.display 連動 ＆ 'auto' 保護 ＆ 差分再構築）
// =========================================================
function getSelectedDisplay() {
  const list = displays.length ? displays : PREVIEW_DISPLAYS;
  if (state.display && state.display !== 'auto') {
    const exact = list.find((d) => d.id === state.display);
    if (exact) return exact;
  }
  if (currentDisplayId) {
    const current = list.find((d) => d.id === currentDisplayId);
    if (current) return current;
  }
  return list.find((d) => d.isPrimary) || list[0];
}

/**
 * モニター選択肢 <option> を更新する（displays 一覧または state.display が変化したときのみ DOM を再構築）
 */
function renderMonitorOptions() {
  const savedDisplay = state.display || 'auto';
  const nextSig = `${savedDisplay}::${displays.map((d) => `${d.id}\t${d.label}`).join('\n')}`;

  if (nextSig === lastMonitorOptionsSig && monitorSelect.options.length > 0) {
    if (monitorSelect.value !== savedDisplay) {
      monitorSelect.value = savedDisplay;
    }
    return;
  }
  lastMonitorOptionsSig = nextSig;

  const frag = document.createDocumentFragment();

  // 先頭に 'auto'（初期値：現在のモニター）を常設し、state.display を勝手に固有IDへ書き換えない
  const autoOpt = document.createElement('option');
  autoOpt.value = 'auto';
  autoOpt.textContent = t('editor_monitor_current');
  frag.appendChild(autoOpt);

  displays.forEach((d) => {
    const opt = document.createElement('option');
    opt.value = d.id;
    opt.textContent = d.label;
    frag.appendChild(opt);
  });

  if (savedDisplay !== 'auto' && !displays.some((d) => d.id === savedDisplay)) {
    // 未接続の固有モニターIDが保存されている場合も state.display は書き換えず選択し直せるよう表示する
    const disconnectedOpt = document.createElement('option');
    disconnectedOpt.value = savedDisplay;
    disconnectedOpt.textContent = t('editor_monitor_disconnected');
    frag.appendChild(disconnectedOpt);
  }

  monitorSelect.replaceChildren(frag);
  monitorSelect.value = savedDisplay;
}

async function refreshDisplays() {
  if (HAS_CHROME_EXT) {
    const res = await sendExtMessage('GET_DISPLAYS');
    if (res.ok && Array.isArray(res.displays) && res.displays.length > 0) {
      displays = res.displays;
      currentDisplayId = res.currentDisplay || displays[0].id;
    } else {
      displays = PREVIEW_DISPLAYS;
      currentDisplayId = PREVIEW_DISPLAYS[0].id;
    }
  } else {
    displays = PREVIEW_DISPLAYS;
    currentDisplayId = PREVIEW_DISPLAYS[0].id;
  }
  renderMonitorOptions();
}

// =========================================================
// テーマ管理（本番 Chrome 拡張環境では localStorage 書き込みゼロ）
// =========================================================
function applyTheme(themeName, persist = true) {
  const next = themeName === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  themeIconSlot.innerHTML = next === 'dark' ? ICONS.sun : ICONS.moon;
  workspace.theme = next;
  workspace.layouts.forEach((lay) => {
    lay.theme = next;
  });
  if (persist) {
    if (!HAS_CHROME_EXT) {
      try {
        localStorage.setItem(PREVIEW_THEME_KEY, next);
      } catch (_) {}
    }
    scheduleSave(true);
  }
}

themeToggleBtn.addEventListener('click', () => {
  const next = workspace.theme === 'dark' ? 'light' : 'dark';
  applyTheme(next, true);
});

function isImeConfirmEvent(e) {
  return Boolean(e.isComposing) || e.keyCode === 229;
}

// =========================================================
// 上部ポップオーバー管理（メニュー）
// =========================================================
function closeHeaderPopovers() {
  const wasOpen = adminMenuPopover.classList.contains('is-open');
  adminMenuPopover.classList.remove('is-open');
  adminMenuBtn.setAttribute('aria-expanded', 'false');
  if (wasOpen) {
    flushPendingExternalWorkspaceIfIdle();
  }
}

// =========================================================
// 3スロット常設ピルカプセル（切替・インラインリネーム・左右矢印キー・起動中ロック）
// =========================================================
function finalizeActiveRename({ skipRender = false } = {}) {
  if (activeRenameControl) {
    activeRenameControl.commit({ skipRender });
    return;
  }
  const activeInput = document.querySelector('.layout-tab-rename-input');
  if (activeInput) {
    activeInput.blur();
  }
  renamingSlotIndex = null;
}

function startRenamingLayout(index) {
  if (isMultiColumnRunning) {
    if (index !== workspace.activeIndex) {
      showToast(t('toast_locked_cannot_switch'));
    }
    return;
  }
  renamingSlotIndex = index;
  closeInlinePopover();
  closeHeaderPopovers();
  renderLayoutTabs();
}

function switchLayoutSlot(index) {
  if (isMultiColumnRunning) {
    showToast(t('toast_locked_cannot_switch'));
    return;
  }
  const nextIdx = clampInt(index, 0, LIMITS.MAX_LAYOUTS - 1, 0);
  if (nextIdx === workspace.activeIndex) return;

  finalizeActiveRename({ skipRender: true });
  closeInlinePopover();
  closeHeaderPopovers();
  workspace.activeIndex = nextIdx;
  syncActiveLayoutRef();
  scheduleSave(true);
  renderCanvas();
  monitorTrack.scrollLeft = 0;
}

function renderLayoutTabs() {
  activeRenameControl = null;
  layoutTabsHost.innerHTML = '';

  workspace.layouts.forEach((layout, idx) => {
    const isActive = idx === workspace.activeIndex;
    const isLocked = isMultiColumnRunning && !isActive;
    const colCount = layout.items.filter((i) => i.type !== 'panel' && i.enabled !== false).length;
    const defaultName = t('editor_default_layout_name', [idx + 1]);
    const tabName = layout.name || defaultName;

    const tab = document.createElement('div');
    tab.className = 'preset-tab' + (isLocked ? ' is-locked' : '');
    tab.setAttribute('role', 'tab');
    tab.setAttribute('tabindex', isActive ? '0' : '-1');
    tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
    if (isLocked) {
      tab.setAttribute('aria-disabled', 'true');
      tab.title = t('toast_locked_cannot_switch');
    }
    tab.dataset.layoutIndex = String(idx);

    if (renamingSlotIndex === idx) {
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'layout-tab-rename-input';
      input.value = tabName;
      input.maxLength = LIMITS.MAX_LAYOUT_NAME_LENGTH;
      input.setAttribute('aria-label', t('editor_tab_rename_input_aria', [idx + 1]));

      let settled = false;
      const commitRename = ({ skipRender = false } = {}) => {
        if (settled) return;
        settled = true;
        activeRenameControl = null;
        const trimmed = input.value.trim().slice(0, LIMITS.MAX_LAYOUT_NAME_LENGTH);
        const nextName = trimmed || t('editor_default_layout_name', [idx + 1]);
        const nameChanged = layout.name !== nextName;
        layout.name = nextName;
        renamingSlotIndex = null;
        if (nameChanged) {
          scheduleSave(true);
        }
        if (!skipRender) {
          renderLayoutTabs();
          updateLaunchUrlTargetLabel();
          flushPendingExternalWorkspaceIfIdle();
        }
      };
      const cancelRename = () => {
        if (settled) return;
        settled = true;
        activeRenameControl = null;
        renamingSlotIndex = null;
        renderLayoutTabs();
        flushPendingExternalWorkspaceIfIdle();
      };

      activeRenameControl = { commit: commitRename, cancel: cancelRename };

      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          if (isImeConfirmEvent(e)) return;
          e.preventDefault();
          commitRename();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          cancelRename();
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.stopPropagation();
        }
      });
      input.addEventListener('blur', () => commitRename());
      input.addEventListener('pointerdown', (e) => e.stopPropagation());
      input.addEventListener('click', (e) => e.stopPropagation());
      input.addEventListener('dblclick', (e) => e.stopPropagation());

      tab.appendChild(input);
      layoutTabsHost.appendChild(tab);
      requestAnimationFrame(() => {
        input.focus();
        input.select();
      });
      return;
    }

    const nameSpan = document.createElement('span');
    nameSpan.className = 'layout-tab-name';
    nameSpan.textContent = tabName;
    nameSpan.title = tabName;
    tab.appendChild(nameSpan);

    const countSpan = document.createElement('span');
    countSpan.className = 'layout-tab-count';
    countSpan.textContent = t('editor_tab_col_count', [colCount]);
    tab.appendChild(countSpan);

    if (isLocked) {
      const lockSpan = document.createElement('span');
      lockSpan.className = 'tab-lock-icon';
      lockSpan.innerHTML = ICONS.lock;
      tab.appendChild(lockSpan);
    } else if (!isMultiColumnRunning) {
      const renameBtn = document.createElement('button');
      renameBtn.type = 'button';
      renameBtn.className = 'layout-tab-rename-btn';
      renameBtn.setAttribute('aria-label', t('editor_tab_rename_btn_aria', [tabName]));
      renameBtn.title = t('editor_tab_rename_btn_title');
      renameBtn.innerHTML = ICONS.edit;
      renameBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        startRenamingLayout(idx);
      });
      tab.appendChild(renameBtn);
    }

    // リネーム中に別レイアウトタブを押した際、blur の DOM 再描画で click が潰れないよう pointerdown で確定＋切替を通す
    tab.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (renamingSlotIndex !== null && renamingSlotIndex !== idx) {
        e.preventDefault();
        if (isLocked) {
          finalizeActiveRename();
          showToast(t('toast_locked_cannot_switch'));
          return;
        }
        switchLayoutSlot(idx);
      }
    });

    tab.addEventListener('click', () => {
      if (isLocked) {
        showToast(t('toast_locked_cannot_switch'));
        return;
      }
      if (workspace.activeIndex !== idx) {
        switchLayoutSlot(idx);
      }
    });

    tab.addEventListener('dblclick', (e) => {
      e.preventDefault();
      if (isLocked) {
        showToast(t('toast_locked_cannot_switch'));
        return;
      }
      if (workspace.activeIndex !== idx) {
        switchLayoutSlot(idx);
      }
      startRenamingLayout(idx);
    });

    tab.addEventListener('keydown', (e) => {
      if (e.target !== tab) return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        if (isMultiColumnRunning) {
          showToast(t('toast_locked_cannot_switch'));
          return;
        }
        const delta = e.key === 'ArrowRight' ? 1 : -1;
        const nextIdx = (idx + delta + LIMITS.MAX_LAYOUTS) % LIMITS.MAX_LAYOUTS;
        switchLayoutSlot(nextIdx);
        requestAnimationFrame(() => {
          layoutTabsHost.querySelector(`[data-layout-index="${nextIdx}"]`)?.focus();
        });
        return;
      }
      if (isLocked) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        switchLayoutSlot(idx);
      } else if (e.key === 'F2' && isActive) {
        e.preventDefault();
        startRenamingLayout(idx);
      }
    });

    layoutTabsHost.appendChild(tab);
  });

  updateLaunchUrlTargetLabel();
}

function updateLaunchUrlTargetLabel() {
  if (launchUrlTargetLabel) {
    const labelText =
      state.name || t('editor_default_layout_name', [workspace.activeIndex + 1]);
    launchUrlTargetLabel.textContent = labelText;
    launchUrlTargetLabel.title = labelText;
  }
}

// =========================================================
// ベゼルコントロール同期 ＆ キャンバス描画（フル描画 / P-3 インプレース更新）
// =========================================================
function syncControlsFromState() {
  renderMonitorOptions();

  widthSegmentBtns.forEach((btn) => {
    btn.setAttribute('aria-checked', btn.dataset.widthMode === state.mode ? 'true' : 'false');
  });
  fixedWidthGroup.classList.toggle('is-active', state.mode === 'fixed');
  fixedWidthSelect.value = String(
    clampInt(state.width, LIMITS.MIN_WIDTH, LIMITS.MAX_WIDTH, LIMITS.DEFAULT_WIDTH)
  );

  const currentAlign = state.align || 'left';
  alignBtns.forEach((btn) => {
    btn.setAttribute('aria-pressed', btn.dataset.align === currentAlign ? 'true' : 'false');
  });

  const gap = clampInt(state.gap, LIMITS.MIN_GAP, LIMITS.MAX_GAP, 0);
  windowGapInput.value = String(gap);
  windowGapVal.textContent = `${gap} px`;

  monitorTrack.classList.toggle('is-custom-mode', state.mode === 'individual');
}

function syncLaunchButtonState() {
  const labelEl = launchBtn.querySelector('span');
  launchBtn.classList.toggle('is-running', isMultiColumnRunning);
  launchBtn.setAttribute('aria-pressed', isMultiColumnRunning ? 'true' : 'false');
  launchBtn.disabled = isBusy;
  if (labelEl) {
    if (isBusy) {
      labelEl.textContent = isMultiColumnRunning
        ? t('editor_btn_closing')
        : t('editor_btn_launching');
    } else {
      labelEl.textContent = isMultiColumnRunning
        ? t('panel_act_close_all')
        : t('editor_btn_launch');
    }
  }

  // 起動中・展開中ロックモーダルと背景ロックの同期
  const isLaunching = isBusy && !isMultiColumnRunning;
  const isOverlayOpen = isMultiColumnRunning || isLaunching;
  if (isOverlayOpen) {
    cardDragController.cancel();
    if (typeof activePanelRowCleanup === 'function') {
      activePanelRowCleanup(false);
    }
    columnResizeController.cancel();
    if (activeRenameControl) {
      activeRenameControl.cancel();
    } else {
      finalizeActiveRename();
    }
    closeInlinePopover({ silentRevert: true });
    closeHeaderPopovers();
    closeAddModal();
  }
  document.body.classList.toggle('is-running-locked', isOverlayOpen);
  syncAppShellInert();
  if (runningModalBackdrop) {
    runningModalBackdrop.classList.toggle('is-open', isOverlayOpen);
    runningModalBackdrop.classList.toggle('is-launching', isLaunching);
    const badgeEl = runningModalBackdrop.querySelector('[data-i18n="editor_running_badge"]');
    if (badgeEl) {
      badgeEl.textContent = isLaunching ? t('editor_btn_launching') : t('editor_running_badge');
    }
    const descEl = runningModalBackdrop.querySelector('[data-i18n="editor_running_desc"]');
    if (descEl) {
      descEl.textContent = isLaunching ? t('editor_launching_desc') : t('editor_running_desc');
    }
  }
  if (runningModalTitle && isOverlayOpen) {
    const slotIdx = isLaunching
      ? workspace.activeIndex
      : Number.isInteger(runningLayoutIndex)
        ? runningLayoutIndex
        : workspace.activeIndex;
    const targetLayout = workspace.layouts[slotIdx] || state;
    const targetName =
      targetLayout.name || t('editor_default_layout_name', [slotIdx + 1]);
    runningModalTitle.textContent = isLaunching
      ? t('editor_launching_title', [targetName])
      : t('editor_running_title', [targetName]);
  }
  if (runningRefocusBtn) {
    runningRefocusBtn.disabled = isBusy;
  }
  if (runningCloseAllBtn) {
    runningCloseAllBtn.disabled = isBusy;
    const closeLabel = runningCloseAllBtn.querySelector('span');
    if (closeLabel) {
      closeLabel.textContent =
        isBusy && isMultiColumnRunning ? t('editor_btn_closing') : t('panel_act_close_all');
    }
  }

  if (renamingSlotIndex === null) {
    renderLayoutTabs();
  }
}

/**
 * カラム増減・順序変更・レイアウト切替時に全カード DOM を再構築する
 */
function renderCanvas({ skipTabs = false } = {}) {
  if (layoutUpdateRafId) {
    cancelAnimationFrame(layoutUpdateRafId);
    layoutUpdateRafId = 0;
  }
  if (!skipTabs) {
    renderLayoutTabs();
  }
  syncControlsFromState();

  const { colScale } = renderCanvasTrack({
    state,
    selectedDisplay: getSelectedDisplay(),
    activePopoverItemId,
    dom: canvasDom,
    callbacks: cardCallbacks,
    attachResize: columnResizeController.attachColumnResizeEvents,
  });
  currentColScale = colScale;

  if (activePopoverItemId) {
    positionInlinePopover(activePopoverItemId);
  }
}

/**
 * カラムの増減・順序変更がない操作で DOM を破棄せずインプレース更新のみを実行する（P-3）
 */
function syncCanvasLayoutOnly({ syncControls = true } = {}) {
  if (layoutUpdateRafId) {
    cancelAnimationFrame(layoutUpdateRafId);
    layoutUpdateRafId = 0;
  }
  if (syncControls) {
    syncControlsFromState();
  }

  if (!hasMatchingCanvasCards(monitorTrack, state.items)) {
    renderCanvas({ skipTabs: true });
    return;
  }

  const { colScale } = updateCanvasLayoutInPlace({
    state,
    selectedDisplay: getSelectedDisplay(),
    dom: canvasDom,
  });
  currentColScale = colScale;

  if (activePopoverItemId) {
    positionInlinePopover(activePopoverItemId);
  }
}

/**
 * スライダー連続操作や ResizeObserver 発火を requestAnimationFrame で 1フレーム1回に集約する（P-3）
 */
function scheduleCanvasLayoutInPlace() {
  if (layoutUpdateRafId) return;
  layoutUpdateRafId = requestAnimationFrame(() => {
    layoutUpdateRafId = 0;
    if (!hasMatchingCanvasCards(monitorTrack, state.items)) {
      renderCanvas({ skipTabs: renamingSlotIndex !== null });
      return;
    }
    const { colScale } = updateCanvasLayoutInPlace({
      state,
      selectedDisplay: getSelectedDisplay(),
      dom: canvasDom,
    });
    currentColScale = colScale;
    if (activePopoverItemId) {
      positionInlinePopover(activePopoverItemId);
    }
  });
}

// =========================================================
// カード上のインライン編集ポップオーバー（Xカラム ＆ 操作パネル）
// =========================================================
function toggleInlinePopover(itemId) {
  closeHeaderPopovers();
  if (activePopoverItemId === itemId) {
    closeInlinePopover();
    return;
  }
  openInlinePopover(itemId);
}

function closeInlinePopover({ silentRevert = false } = {}) {
  if (typeof activePanelRowCleanup === 'function') {
    activePanelRowCleanup(false);
  }
  const hook = activePopoverCloseHook;
  activePopoverCloseHook = null;

  if (!activePopoverItemId) return;
  activePopoverItemId = null;
  inlinePopover.classList.remove('is-open');
  monitorTrack.querySelectorAll('.canvas-card.is-editing').forEach((el) => {
    el.classList.remove('is-editing');
  });

  if (typeof hook === 'function') {
    hook({ silentRevert });
  }
  flushPendingExternalWorkspaceIfIdle();
}

function positionInlinePopover(itemId) {
  const cardEl = monitorTrack.querySelector(`[data-item-id="${itemId}"]`);
  if (!cardEl) {
    closeInlinePopover({ silentRevert: true });
    return;
  }
  const rect = cardEl.getBoundingClientRect();
  const popWidth = 296;
  const margin = 14;

  let left = rect.left + 10;
  if (left + popWidth > window.innerWidth - margin) {
    left = Math.max(margin, rect.right - popWidth - 10);
  }
  left = Math.max(margin, left);

  let top = rect.top + 42;
  const popHeight = inlinePopover.offsetHeight || 240;
  if (top + popHeight > window.innerHeight - margin) {
    top = Math.max(64, window.innerHeight - popHeight - margin);
  }

  inlinePopover.style.left = `${Math.round(left)}px`;
  inlinePopover.style.top = `${Math.round(top)}px`;
}

function openInlinePopover(itemId) {
  // 既に別のポップオーバーが開いていれば先に安全に閉じる
  if (activePopoverItemId && activePopoverItemId !== itemId) {
    closeInlinePopover();
  }

  const item = state.items.find((i) => i.id === itemId);
  if (!item) return;

  activePopoverItemId = itemId;
  activePopoverCloseHook = null;
  monitorTrack.querySelectorAll('.canvas-card').forEach((el) => {
    el.classList.toggle('is-editing', el.dataset.itemId === itemId);
  });

  popoverContent.innerHTML = '';

  if (item.type === 'panel') {
    popoverTitle.textContent = t('editor_popover_title_panel');
    popoverContent.appendChild(buildPanelPopoverFields());
  } else {
    popoverTitle.textContent = t('editor_popover_title_col');
    popoverContent.appendChild(buildColumnPopoverFields(item));
  }

  inlinePopover.classList.add('is-open');
  positionInlinePopover(itemId);

  const firstInput = popoverContent.querySelector('input[type="text"]');
  if (firstInput) {
    firstInput.focus();
    firstInput.select();
  }
}

function buildPanelPopoverFields() {
  const list = document.createElement('div');
  list.className = 'panel-check-list';

  const dropLine = document.createElement('div');
  dropLine.className = 'panel-drop-line';
  dropLine.hidden = true;
  dropLine.setAttribute('aria-hidden', 'true');

  let panelRowSuppressClickUntil = 0;

  const renderRows = () => {
    list.innerHTML = '';
    const entries = getOrderedPanelEntries(state);

    entries.forEach(({ id, enabled, def }) => {
      const row = document.createElement('div');
      row.className = 'panel-check-row';
      row.dataset.panelKey = id;

      const grip = document.createElement('span');
      grip.className = 'panel-row-grip';
      grip.title = t('editor_panel_row_drag_tooltip');
      grip.innerHTML = ICONS.grip;
      row.appendChild(grip);

      const isRequired = Boolean(def.required);

      const label = document.createElement('label');
      label.className = `panel-check-label${isRequired ? ' is-required' : ''}`;
      label.addEventListener('click', (e) => {
        if (performance.now() < panelRowSuppressClickUntil) {
          e.preventDefault();
        }
      });

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = isRequired ? true : enabled;
      checkbox.disabled = isRequired;
      checkbox.addEventListener('change', () => {
        if (isRequired) {
          checkbox.checked = true;
          return;
        }
        const target = state.panelItems.find((x) => x.id === id);
        if (target) target.enabled = checkbox.checked;
        scheduleSave(true);
        refreshPanelCardBodyInPlace(monitorTrack, state, cardCallbacks);
      });

      const text = document.createElement('span');
      text.textContent = getPanelActionLabel(def);

      label.appendChild(checkbox);
      label.appendChild(text);
      row.appendChild(label);

      if (isRequired) {
        const reqNote = document.createElement('span');
        reqNote.className = 'panel-row-required';
        reqNote.textContent = t('editor_panel_row_required');
        row.appendChild(reqNote);
      }

      if (id === 'autoRefresh') {
        const select = document.createElement('select');
        select.className = 'interval-select';
        select.setAttribute('aria-label', t('panel_auto_interval_aria'));
        REFRESH_OPTIONS.forEach((optDef) => {
          const opt = document.createElement('option');
          opt.value = String(optDef.value);
          opt.textContent = t('refresh_select_min', [Math.round(optDef.value / 60)]);
          if (Number(state.refresh) === optDef.value) opt.selected = true;
          select.appendChild(opt);
        });
        select.addEventListener('change', () => {
          state.refresh = Number(select.value) || DEFAULT_REFRESH_SEC;
          scheduleSave(true);
          refreshPanelCardBodyInPlace(monitorTrack, state, cardCallbacks);
        });
        row.appendChild(select);
      }

      list.appendChild(row);
    });

    list.appendChild(dropLine);
  };

  // 開始時座標キャッシュ付きの操作パネル行上下 D&D（drag-resize.js）を接続
  attachPanelRowDragEvents({
    listEl: list,
    dropLineEl: dropLine,
    getState: () => state,
    setActiveCleanup: (fn) => {
      activePanelRowCleanup = fn;
    },
    setSuppressRowClickUntil: (until) => {
      panelRowSuppressClickUntil = until;
    },
    onReorderRows: (from, dest) => {
      const [moved] = state.panelItems.splice(from, 1);
      state.panelItems.splice(dest, 0, moved);
      scheduleSave(true);
      renderRows();
      refreshPanelCardBodyInPlace(monitorTrack, state, cardCallbacks);
    },
  });

  renderRows();
  return list;
}

function buildColumnPopoverFields(item) {
  const wrap = document.createElement('div');
  wrap.className = 'popover-fields-stack';

  // 表示名（MAX_TITLE_LENGTH 上限付き）
  const nameField = document.createElement('div');
  nameField.className = 'popover-field';
  nameField.innerHTML = `<label class="field-label" for="popoverNameInput">${escapeHtml(t('editor_field_display_name'))}</label>`;
  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.id = 'popoverNameInput';
  nameInput.className = 'text-input';
  nameInput.maxLength = LIMITS.MAX_TITLE_LENGTH;
  nameInput.value = (item.title || '').slice(0, LIMITS.MAX_TITLE_LENGTH);
  nameField.appendChild(nameInput);
  wrap.appendChild(nameField);

  // URL（有効な X URL のときのみ item.url と startupTab を更新し、無効入力途中ではデータを破壊しない）
  const urlField = document.createElement('div');
  urlField.className = 'popover-field';
  urlField.innerHTML = `<label class="field-label" for="popoverUrlInput">${escapeHtml(t('editor_field_url'))}</label>`;
  const urlInput = document.createElement('input');
  urlInput.type = 'text';
  urlInput.id = 'popoverUrlInput';
  urlInput.className = 'text-input';
  urlInput.value = item.url || '';
  urlInput.spellcheck = false;
  urlField.appendChild(urlInput);

  const urlErrorEl = document.createElement('p');
  urlErrorEl.className = 'popover-inline-error';
  urlErrorEl.id = 'popoverUrlError';
  urlErrorEl.setAttribute('aria-live', 'polite');
  urlErrorEl.hidden = true;
  urlField.appendChild(urlErrorEl);
  wrap.appendChild(urlField);

  // ホームカラム時のみ「起動時のタブ（1〜12）」
  const homeTabField = document.createElement('div');
  homeTabField.className = 'popover-field';
  homeTabField.innerHTML = `<span class="field-label">${escapeHtml(t('editor_field_startup_tab'))}</span>`;

  const tabGrid = document.createElement('div');
  tabGrid.className = 'home-tab-selector';
  tabGrid.setAttribute('role', 'group');
  tabGrid.setAttribute('aria-label', t('editor_field_startup_tab_aria'));

  const tabHelp = document.createElement('span');
  tabHelp.className = 'home-tab-help';

  const currentTab = getStartupTab(item);
  const tabBtns = [];
  const updateTabUi = (selectedNum) => {
    tabBtns.forEach((btn, idx) => {
      btn.setAttribute('aria-pressed', idx + 1 === selectedNum ? 'true' : 'false');
    });
    tabHelp.textContent = t('editor_home_tab_help_nth', [selectedNum]);
  };

  for (let i = 1; i <= LIMITS.MAX_STARTUP_TAB; i++) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'home-tab-btn';
    btn.textContent = String(i);
    btn.setAttribute('aria-pressed', i === currentTab ? 'true' : 'false');
    btn.addEventListener('click', () => {
      item.startupTab = i;
      updateTabUi(i);
      scheduleSave(true);
      refreshColumnCardContentInPlace(monitorTrack, item);
    });
    tabBtns.push(btn);
    tabGrid.appendChild(btn);
  }
  updateTabUi(currentTab);

  homeTabField.appendChild(tabGrid);
  homeTabField.appendChild(tabHelp);

  let isHomeSectionVisible = isHomeColumn(item);
  const updateHomeTabFieldVisibility = () => {
    isHomeSectionVisible = isHomeColumn(item);
    homeTabField.style.display = isHomeSectionVisible ? 'flex' : 'none';
  };
  updateHomeTabFieldVisibility();
  wrap.appendChild(homeTabField);

  // 個別調整モード時のみ幅数値入力（200〜800px：空文字入力途中で 200 に即クランプしない）
  let commitWidthIfNeeded = null;
  if (state.mode === 'individual') {
    const widthField = document.createElement('div');
    widthField.className = 'popover-field';
    widthField.innerHTML = `<label class="field-label" for="popoverWidthInput">${escapeHtml(t('editor_field_col_width'))}</label>`;
    const widthRow = document.createElement('div');
    widthRow.className = 'number-input-group';
    const widthInput = document.createElement('input');
    widthInput.type = 'number';
    widthInput.id = 'popoverWidthInput';
    widthInput.className = 'compact-input';
    widthInput.min = String(LIMITS.MIN_WIDTH);
    widthInput.max = String(LIMITS.MAX_INDIVIDUAL_WIDTH);
    widthInput.step = '10';
    widthInput.value = String(item.width || LIMITS.DEFAULT_WIDTH);
    widthRow.appendChild(widthInput);
    const unit = document.createElement('span');
    unit.className = 'unit-text';
    unit.textContent = t('editor_field_col_width_unit');
    widthRow.appendChild(unit);
    widthField.appendChild(widthRow);
    wrap.appendChild(widthField);

    widthInput.addEventListener('input', () => {
      const raw = widthInput.value.trim();
      if (!raw) return;
      const val = Number(raw);
      if (Number.isFinite(val) && val >= LIMITS.MIN_WIDTH && val <= LIMITS.MAX_INDIVIDUAL_WIDTH) {
        item.width = Math.round(val);
        scheduleSave();
        refreshColumnWidthInPlace(item);
      }
    });

    const commitWidthInput = () => {
      const raw = widthInput.value.trim();
      const parsed = raw === '' ? NaN : Number(raw);
      const normalized = clampInt(
        parsed,
        LIMITS.MIN_WIDTH,
        LIMITS.MAX_INDIVIDUAL_WIDTH,
        item.width || LIMITS.DEFAULT_WIDTH
      );
      item.width = normalized;
      widthInput.value = String(normalized);
      scheduleSave(true);
      refreshColumnWidthInPlace(item);
    };
    commitWidthIfNeeded = commitWidthInput;

    widthInput.addEventListener('change', commitWidthInput);
    widthInput.addEventListener('blur', commitWidthInput);
    widthInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        if (isImeConfirmEvent(e)) return;
        e.preventDefault();
        commitWidthInput();
        closeInlinePopover();
      }
    });
  }

  nameInput.addEventListener('input', () => {
    item.title = nameInput.value.slice(0, LIMITS.MAX_TITLE_LENGTH);
    scheduleSave();
    refreshColumnCardContentInPlace(monitorTrack, item);
  });

  // P-4：URL 入力時はエラー表示状態またはホーム判定が変化したときのみ positionInlinePopover を再計算する
  let hasInvalidPendingUrl = false;
  urlInput.addEventListener('input', () => {
    const prevErrorHidden = urlErrorEl.hidden;
    const prevIsHome = isHomeSectionVisible;

    const raw = urlInput.value.trim();
    let normalized = null;
    if (raw) {
      const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
      normalized = safeXUrl(candidate);
    }

    if (!normalized) {
      hasInvalidPendingUrl = true;
      urlInput.classList.add('is-invalid');
      urlErrorEl.textContent = t('form_err_invalid_x_url_inline');
      urlErrorEl.hidden = false;
      if (prevErrorHidden !== urlErrorEl.hidden) {
        positionInlinePopover(item.id);
      }
      return;
    }

    hasInvalidPendingUrl = false;
    urlInput.classList.remove('is-invalid');
    urlErrorEl.textContent = '';
    urlErrorEl.hidden = true;

    item.url = normalized;
    if (isHomeColumn(item)) {
      item.startupTab = getStartupTab(item);
      updateTabUi(item.startupTab);
    } else {
      delete item.startupTab;
    }
    updateHomeTabFieldVisibility();
    scheduleSave();
    refreshColumnCardContentInPlace(monitorTrack, item);

    if (prevErrorHidden !== urlErrorEl.hidden || prevIsHome !== isHomeSectionVisible) {
      positionInlinePopover(item.id);
    }
  });

  activePopoverCloseHook = ({ silentRevert = false } = {}) => {
    if (typeof commitWidthIfNeeded === 'function' && document.activeElement?.id === 'popoverWidthInput') {
      commitWidthIfNeeded();
    }
    if (hasInvalidPendingUrl && !silentRevert) {
      showToast(t('toast_url_reverted'));
    }
  };

  const closeOnEnter = (e) => {
    if (e.key === 'Enter') {
      if (isImeConfirmEvent(e)) return;
      e.preventDefault();
      closeInlinePopover();
    }
  };
  nameInput.addEventListener('keydown', closeOnEnter);
  urlInput.addEventListener('keydown', closeOnEnter);

  return wrap;
}

function refreshColumnWidthInPlace(item) {
  const cardEl = monitorTrack.querySelector(`[data-item-id="${item.id}"]`);
  if (!cardEl) return;
  cardEl.dataset.logicalWidth = String(item.width);
  const visualW = Math.max(MIN_COLUMN_VISUAL_WIDTH, Math.round(item.width * currentColScale));
  cardEl.style.width = `${visualW}px`;
  const gripLabel = cardEl.querySelector('.grip-label');
  if (gripLabel) gripLabel.textContent = `${item.width}px`;
  const { areaW, totalUsedPx, remainingPx } = computeCurrentGeometry(state, getSelectedDisplay());
  updateCapacityDisplay(canvasDom, state, areaW, totalUsedPx, remainingPx);
  positionInlinePopover(item.id);
}

popoverCloseBtn.addEventListener('click', () => closeInlinePopover());
popoverFooterCloseBtn.addEventListener('click', () => closeInlinePopover());

// =========================================================
// カラム削除 ＆ トースト「元に戻す」（スロット記憶・上書き消滅防止）
// =========================================================
function restoreLayoutAtSlot(targetSlot, previousStateJson) {
  if (isMultiColumnRunning) return;
  const safeSlot = clampInt(targetSlot, 0, LIMITS.MAX_LAYOUTS - 1, 0);
  finalizeActiveRename({ skipRender: true });
  closeInlinePopover({ silentRevert: true });
  closeHeaderPopovers();

  workspace.activeIndex = safeSlot;
  replaceLayoutAtSlot(safeSlot, JSON.parse(previousStateJson));
  syncActiveLayoutRef();
  scheduleSave(true);
  renderCanvas();
}

function deleteColumnById(itemId) {
  const index = state.items.findIndex((i) => i.id === itemId && i.type !== 'panel');
  if (index === -1) return;

  if (activePopoverItemId === itemId) {
    closeInlinePopover({ silentRevert: true });
  }

  const targetSlot = workspace.activeIndex;
  const previousStateJson = JSON.stringify(state);
  const removed = state.items[index];
  state.items.splice(index, 1);
  scheduleSave(true);
  renderCanvas();

  showToast(
    t('toast_col_deleted', [removed.title || t('editor_card_fallback_col')]),
    () => {
      restoreLayoutAtSlot(targetSlot, previousStateJson);
    }
  );
}

function clearUndoToast() {
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  undoSnapshot = null;
  isToastPaused = false;
  toastUndoBtn.hidden = true;
  toastBar.classList.remove('is-visible');
}

function scheduleToastHide(delayMs = 5000) {
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  if (isToastPaused) return;
  toastTimer = setTimeout(() => {
    toastTimer = null;
    toastBar.classList.remove('is-visible');
    toastUndoBtn.hidden = true;
    undoSnapshot = null;
  }, delayMs);
}

function showToast(message, onUndo = null) {
  toastMessage.textContent = message;
  toastMessage.title = message;

  // onUndo 未指定の通常トーストでは古い undoSnapshot を持ち越さずクリアする
  undoSnapshot = typeof onUndo === 'function' ? onUndo : null;
  toastUndoBtn.hidden = !undoSnapshot;
  toastBar.classList.add('is-visible');
  scheduleToastHide(5000);
}

toastBar.addEventListener('mouseenter', () => {
  isToastPaused = true;
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
});

toastBar.addEventListener('mouseleave', () => {
  isToastPaused = false;
  if (toastBar.classList.contains('is-visible')) {
    scheduleToastHide(typeof undoSnapshot === 'function' ? 4000 : 2500);
  }
});

toastUndoBtn.addEventListener('click', () => {
  if (isMultiColumnRunning) return;
  if (typeof undoSnapshot === 'function') {
    const fn = undoSnapshot;
    clearUndoToast();
    fn();
  }
});

// =========================================================
// カラム追加モーダル（2セクション構成：基本8種 ／ 検索・ユーザー・リスト・URL）
// =========================================================
function initAddModalPresets() {
  basicPresetGrid.innerHTML = '';
  PRESETS.forEach((preset) => {
    const presetTitle = getPresetTitle(preset);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'preset-add-btn';
    btn.title = presetTitle;
    btn.innerHTML = ICONS[preset.icon] || ICONS.link;
    const labelSpan = document.createElement('span');
    labelSpan.textContent = presetTitle;
    btn.appendChild(labelSpan);
    btn.addEventListener('click', () => {
      if (appendNewColumn(presetTitle, `https://x.com${preset.path}`, 'preset', preset.icon)) {
        closeAddModal();
      }
    });
    basicPresetGrid.appendChild(btn);
  });
}

function openAddModal() {
  const xCount = state.items.filter((i) => i.type !== 'panel').length;
  if (xCount >= LIMITS.MAX_COLUMNS) {
    showToast(t('editor_add_slot_limit_tooltip', [LIMITS.MAX_COLUMNS]));
    return;
  }
  customFormError.textContent = '';
  customAddInput.value = '';
  addModalBackdrop.classList.add('is-open');
  syncAppShellInert();
  customAddInput.focus();
}

function closeAddModal() {
  const wasOpen = addModalBackdrop.classList.contains('is-open');
  addModalBackdrop.classList.remove('is-open');
  syncAppShellInert();
  if (wasOpen) {
    flushPendingExternalWorkspaceIfIdle();
  }
}

function appendNewColumn(title, url, type = 'custom', icon = null) {
  const xCount = state.items.filter((i) => i.type !== 'panel').length;
  if (xCount >= LIMITS.MAX_COLUMNS) {
    const msg = t('editor_add_slot_limit_tooltip', [LIMITS.MAX_COLUMNS]);
    if (addModalBackdrop.classList.contains('is-open')) {
      customFormError.textContent = msg;
    }
    showToast(msg);
    return false;
  }
  const normalizedUrl = safeXUrl(url);
  if (!normalizedUrl) {
    const msg = t('form_err_invalid_x_url_toast');
    if (addModalBackdrop.classList.contains('is-open')) {
      customFormError.textContent = msg;
    }
    showToast(msg);
    return false;
  }
  const defaultW = clampInt(state.width, LIMITS.MIN_WIDTH, LIMITS.MAX_WIDTH, LIMITS.DEFAULT_WIDTH);
  const uniqueTitle = resolveUniqueColumnTitle(title, state.items);
  const newCol = {
    id: createColumnId(),
    type,
    title: uniqueTitle,
    icon: icon || detectIconKey(normalizedUrl),
    url: normalizedUrl,
    width: defaultW,
    enabled: true,
  };
  if (isHomeColumn(newCol)) {
    newCol.startupTab = 1;
  }
  state.items.push(newCol);
  scheduleSave(true);
  renderCanvas();

  requestAnimationFrame(() => {
    monitorTrack.scrollLeft = monitorTrack.scrollWidth;
  });
  return true;
}

customTypeTabs.forEach((tabBtn) => {
  tabBtn.addEventListener('click', () => {
    activeCustomTab = tabBtn.dataset.customTab;
    customTypeTabs.forEach((b) => {
      b.setAttribute('aria-selected', b === tabBtn ? 'true' : 'false');
    });
    customFormError.textContent = '';

    const placeholderKeys = {
      search: 'form_placeholder_search',
      user: 'form_placeholder_user',
      list: 'form_placeholder_list',
      url: 'form_placeholder_url',
    };
    const phKey = placeholderKeys[activeCustomTab];
    customAddInput.placeholder = phKey ? t(phKey) : '';
    customAddInput.value = '';
    customAddInput.focus();
  });
});

customAddForm.addEventListener('submit', (e) => {
  e.preventDefault();
  customFormError.textContent = '';
  const raw = customAddInput.value.trim();
  if (!raw) {
    customFormError.textContent = t('form_err_empty_input');
    return;
  }

  // ①「検索」タブ：単独の X URL が貼られた場合は検索URLなら q を抽出し、それ以外は案内エラーを出す
  if (activeCustomTab === 'search') {
    let keyword = raw;
    if (!/\s/.test(raw) && /^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com(?:\/|$)/i.test(raw)) {
      const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
      const safe = safeXUrl(candidate);
      if (!safe) {
        customFormError.textContent = t('form_err_invalid_search');
        return;
      }
      const parsed = new URL(safe);
      const cleanPath = parsed.pathname.replace(/\/+$/, '');
      const qParam = (parsed.searchParams.get('q') || '').trim();
      if (cleanPath === '/search' && qParam) {
        keyword = qParam;
      } else {
        customFormError.textContent = t('form_err_not_search_url');
        return;
      }
    }
    const url = `https://x.com/search?q=${encodeURIComponent(keyword)}&src=typed_query&f=live`;
    if (appendNewColumn(t('editor_col_title_search', [keyword]), url, 'search', 'search')) {
      closeAddModal();
    }
    return;
  }

  // ②「ユーザー」タブ：スキームなし x.com/... や先頭 [@＠]+ を除去し、予約パス・スラッシュ残存を弾き 1〜15文字で検証
  if (activeCustomTab === 'user') {
    const withoutQuery = raw.split(/[?#]/)[0].replace(/\/+$/, '');
    const cleaned = withoutQuery
      .replace(/^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/+/i, '')
      .replace(/^[@＠]+/, '');

    if (cleaned.includes('/')) {
      customFormError.textContent = t('form_err_user_has_slash');
      return;
    }
    if (RESERVED_USER_PATHS.has(cleaned.toLowerCase())) {
      customFormError.textContent = t('form_err_user_reserved');
      return;
    }
    if (!cleaned || !/^[A-Za-z0-9_]{1,15}$/.test(cleaned)) {
      customFormError.textContent = t('form_err_user_format');
      return;
    }
    if (appendNewColumn(`@${cleaned}`, `https://x.com/${cleaned}`, 'user', 'user')) {
      closeAddModal();
    }
    return;
  }

  // ③「リスト」タブ：5〜25桁の数字、または safeXUrl 経由の /i/lists/\d{5,25} と /<user>/lists/<slug> のみ許可
  if (activeCustomTab === 'list') {
    if (/^\d{5,25}$/.test(raw)) {
      if (appendNewColumn(t('editor_col_title_list_id', [raw.slice(-4)]), `https://x.com/i/lists/${raw}`, 'list', 'list')) {
        closeAddModal();
      }
      return;
    }

    const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    const safe = safeXUrl(candidate);
    if (safe) {
      const parsed = new URL(safe);
      const cleanPath = parsed.pathname.replace(/\/+$/, '');
      const idMatch = cleanPath.match(/^\/i\/lists\/(\d{5,25})$/i);
      if (idMatch) {
        const listId = idMatch[1];
        if (appendNewColumn(t('editor_col_title_list_id', [listId.slice(-4)]), `https://x.com/i/lists/${listId}`, 'list', 'list')) {
          closeAddModal();
        }
        return;
      }
      const slugMatch = cleanPath.match(/^\/([A-Za-z0-9_]{1,15})\/lists\/([A-Za-z0-9_-]{1,100})$/);
      if (slugMatch && !RESERVED_USER_PATHS.has(slugMatch[1].toLowerCase())) {
        const [, user, slug] = slugMatch;
        if (appendNewColumn(t('editor_col_title_list_slug', [slug]), `https://x.com/${user}/lists/${slug}`, 'list', 'list')) {
          closeAddModal();
        }
        return;
      }
    }

    customFormError.textContent = t('form_err_invalid_list');
    return;
  }

  // ④「URL」タブ
  if (activeCustomTab === 'url') {
    const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    const safeUrl = safeXUrl(candidate);
    if (!safeUrl) {
      customFormError.textContent = t('form_err_invalid_custom_url');
      return;
    }
    try {
      const parsed = new URL(safeUrl);
      const pathName = parsed.pathname.replace(/^\/+|\/+$/g, '') || t('preset_home');
      if (appendNewColumn(pathName, safeUrl, 'url', detectIconKey(safeUrl))) {
        closeAddModal();
      }
    } catch (_) {
      customFormError.textContent = t('form_err_malformed_url');
    }
  }
});

addModalCloseBtn.addEventListener('click', closeAddModal);
addModalFooterCloseBtn?.addEventListener('click', closeAddModal);
addModalBackdrop.addEventListener('click', (e) => {
  if (e.target === addModalBackdrop) closeAddModal();
});

// =========================================================
// ベゼルコントロール操作（P-3：DOM 破棄なしインプレース更新＋スライダー rAF 集約）
// =========================================================
monitorSelect.addEventListener('change', () => {
  state.display = monitorSelect.value || 'auto';
  scheduleSave(true);
  syncCanvasLayoutOnly({ syncControls: true });
});

widthSegmentBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    const nextMode = btn.dataset.widthMode;
    if (nextMode === state.mode) return;

    if (nextMode === 'individual') {
      const { widthMap } = computeCurrentGeometry(state, getSelectedDisplay());
      state.items.forEach((item) => {
        if (item.type !== 'panel') {
          item.width = clampInt(
            widthMap.get(item.id) || LIMITS.DEFAULT_WIDTH,
            LIMITS.MIN_WIDTH,
            LIMITS.MAX_INDIVIDUAL_WIDTH,
            LIMITS.DEFAULT_WIDTH
          );
        }
      });
    }

    state.mode = nextMode;
    scheduleSave(true);
    syncCanvasLayoutOnly({ syncControls: true });
    if (activePopoverItemId) {
      openInlinePopover(activePopoverItemId);
    }
  });
});

fixedWidthSelect.addEventListener('change', () => {
  const parsed = Number(fixedWidthSelect.value);
  if (!Number.isFinite(parsed)) return;
  const prevMode = state.mode;
  state.width = clampInt(parsed, LIMITS.MIN_WIDTH, LIMITS.MAX_WIDTH, LIMITS.DEFAULT_WIDTH);
  state.mode = 'fixed';
  scheduleSave(true);
  syncCanvasLayoutOnly({ syncControls: true });
  if (activePopoverItemId) {
    if (prevMode !== 'fixed') {
      openInlinePopover(activePopoverItemId);
    } else {
      positionInlinePopover(activePopoverItemId);
    }
  }
});

alignBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    state.align = btn.dataset.align || 'left';
    scheduleSave(true);
    syncCanvasLayoutOnly({ syncControls: true });
  });
});

windowGapInput.addEventListener('input', () => {
  const gap = clampInt(windowGapInput.value, LIMITS.MIN_GAP, LIMITS.MAX_GAP, 0);
  state.gap = gap;
  windowGapVal.textContent = `${gap} px`;
  scheduleSave();
  scheduleCanvasLayoutInPlace();
});

// =========================================================
// データ管理メニュー（起動用URLコピー・JSON書き出し/読み込み・初期化）
// =========================================================
adminMenuBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  const willOpen = !adminMenuPopover.classList.contains('is-open');
  closeInlinePopover();
  closeHeaderPopovers();
  if (willOpen) {
    updateLaunchUrlTargetLabel();
    adminMenuPopover.classList.add('is-open');
    adminMenuBtn.setAttribute('aria-expanded', 'true');
  }
});

// ブックマーク登録用：選択中レイアウトの1クリック起動用URLをコピー
async function copyTextToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  textarea.remove();
}

copyLaunchUrlBtn.addEventListener('click', async () => {
  const baseUrl = HAS_CHROME_EXT
    ? chrome.runtime.getURL('src/editor/editor.html')
    : `${window.location.origin}${window.location.pathname}`;
  const launchUrl = buildAutoLaunchUrl(baseUrl, workspace.activeIndex);
  const layoutName =
    state.name || t('editor_default_layout_name', [workspace.activeIndex + 1]);
  try {
    await copyTextToClipboard(launchUrl);
    closeHeaderPopovers();
    showToast(t('toast_launch_url_copied', [layoutName]));
  } catch (_) {
    showToast(t('toast_copy_url_failed', [launchUrl]));
  }
});

// 設定JSONの書き出し（parseWorkspaceWithReport を通した正規化データを出力）
exportJsonBtn.addEventListener('click', () => {
  finalizeActiveRename();
  scheduleSave(true);
  const { workspace: normalizedWs } = parseWorkspaceWithReport(workspace);
  const outputData = normalizedWs || workspace;
  const blob = new Blob([JSON.stringify(outputData, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'x-multi-column-layouts.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  closeHeaderPopovers();
  showToast(t('toast_json_exported'));
});

// 設定JSONの読み込み（1MB上限・起動中拒否・reader.onerror通知・単一読込時スロット名維持・warnings件数通知）
importJsonBtn.addEventListener('click', () => {
  closeHeaderPopovers();
  if (isMultiColumnRunning) {
    showToast(t('toast_import_blocked_running'));
    return;
  }
  importJsonFileInput.value = '';
  importJsonFileInput.click();
});

importJsonFileInput.addEventListener('change', () => {
  const file = importJsonFileInput.files && importJsonFileInput.files[0];
  if (!file) return;

  if (isMultiColumnRunning) {
    importJsonFileInput.value = '';
    showToast(t('toast_import_blocked_running'));
    return;
  }

  if (file.size > MAX_IMPORT_JSON_BYTES) {
    importJsonFileInput.value = '';
    showToast(t('toast_import_file_too_large'));
    return;
  }

  const reader = new FileReader();
  reader.onerror = () => {
    importJsonFileInput.value = '';
    showToast(t('toast_import_read_error'));
  };
  reader.onload = () => {
    try {
      if (isMultiColumnRunning) {
        showToast(t('toast_import_blocked_running'));
        return;
      }
      const parsedJson = JSON.parse(String(reader.result));
      const prevWsJson = JSON.stringify(workspace);

      if (parsedJson && Array.isArray(parsedJson.layouts) && parsedJson.layouts.length > 0) {
        const { workspace: nextWs, warnings } = parseWorkspaceWithReport(parsedJson);
        if (!nextWs) {
          showToast(t('toast_import_invalid_json'));
          return;
        }
        closeInlinePopover({ silentRevert: true });
        workspace = nextWs;
        syncActiveLayoutRef();
        applyTheme(workspace.theme, false);
        scheduleSave(true);
        renderCanvas();

        const warnNote =
          warnings.length > 0 ? t('toast_import_warn_note', [warnings.length]) : '';
        showToast(t('toast_imported_workspace', [warnNote]), () => {
          if (isMultiColumnRunning) return;
          finalizeActiveRename({ skipRender: true });
          closeInlinePopover({ silentRevert: true });
          const restored = parseWorkspaceWithReport(JSON.parse(prevWsJson)).workspace;
          if (!restored) return;
          workspace = restored;
          syncActiveLayoutRef();
          applyTheme(workspace.theme, false);
          scheduleSave(true);
          renderCanvas();
        });
        return;
      }

      const targetSlot = workspace.activeIndex;
      const prevSlotJson = JSON.stringify(state);
      const preservedSlotName =
        (state.name || '').trim() || t('editor_default_layout_name', [targetSlot + 1]);
      const { settings: single, warnings } = parseSettingsWithReport(parsedJson);
      if (!single) {
        showToast(t('toast_import_invalid_json'));
        return;
      }
      closeInlinePopover({ silentRevert: true });
      // 単一レイアウトJSON読み込み時は現在のスロット名を維持する
      single.name = preservedSlotName;
      replaceLayoutAtSlot(targetSlot, single);
      syncActiveLayoutRef();
      scheduleSave(true);
      renderCanvas();

      const warnNote =
        warnings.length > 0 ? t('toast_import_warn_note', [warnings.length]) : '';
      showToast(t('toast_imported_single', [state.name, warnNote]), () => {
        restoreLayoutAtSlot(targetSlot, prevSlotJson);
      });
    } catch (_) {
      showToast(t('toast_import_parse_error'));
    }
  };
  reader.readAsText(file);
});

// 初期状態に戻す（ユーザーが変更したレイアウト名は維持して中身のみ初期化）
resetDefaultBtn.addEventListener('click', () => {
  if (isMultiColumnRunning) return;
  finalizeActiveRename();
  closeHeaderPopovers();
  closeInlinePopover({ silentRevert: true });
  const targetSlot = workspace.activeIndex;
  const prevJson = JSON.stringify(state);
  const preservedName =
    (state.name || '').trim() || t('editor_default_layout_name', [targetSlot + 1]);

  const defaultLayout = createDefaultLayoutForSlot(targetSlot);
  defaultLayout.name = preservedName;
  replaceLayoutAtSlot(targetSlot, defaultLayout);
  syncActiveLayoutRef();

  scheduleSave(true);
  renderCanvas();
  showToast(t('toast_layout_reset', [preservedName]), () => {
    restoreLayoutAtSlot(targetSlot, prevJson);
  });
});

// =========================================================
// マルチカラム起動 ⇔ すべて閉じる（本番 Chrome API ＋ プレビュー両対応）
// =========================================================
async function launchMultiColumn() {
  if (isBusy) return;
  finalizeActiveRename();
  closeInlinePopover({ silentRevert: true });
  closeHeaderPopovers();

  const { totalUsedPx, remainingPx } = computeCurrentGeometry(state, getSelectedDisplay());
  const xCount = state.items.filter((i) => i.type !== 'panel' && i.enabled !== false).length;
  if (xCount === 0) {
    showToast(t('toast_launch_need_col'), undoSnapshot);
    return;
  }
  if (remainingPx < 0) {
    showToast(t('toast_launch_overflow', [formatNumber(Math.abs(remainingPx))]), undoSnapshot);
    return;
  }

  if (undoSnapshot) {
    clearUndoToast();
  }

  const layoutName =
    state.name || t('editor_default_layout_name', [workspace.activeIndex + 1]);

  if (!HAS_CHROME_EXT) {
    isMultiColumnRunning = true;
    runningLayoutIndex = workspace.activeIndex;
    syncLaunchButtonState();
    showToast(
      t('toast_launched_preview', [layoutName, xCount, formatNumber(totalUsedPx)])
    );
    return;
  }

  isBusy = true;
  syncLaunchButtonState();
  try {
    await scheduleSave(true);
    const preferredDisplayId = state.display === 'auto' ? null : state.display;
    const res = await sendExtMessage('APPLY_LAYOUT', {
      settings: state,
      displayId: preferredDisplayId,
      layoutIndex: workspace.activeIndex,
    });
    if (!res.ok) {
      showToast(res.error || t('toast_launch_failed'));
      return;
    }
    isMultiColumnRunning = true;
    runningLayoutIndex = workspace.activeIndex;
    const launchedCount = Number.isFinite(res.count) ? res.count : xCount;
    showToast(
      res.warning
        ? t('toast_launched_with_warn', [layoutName, res.warning])
        : t('toast_launched_ok', [layoutName, launchedCount])
    );
  } finally {
    isBusy = false;
    syncLaunchButtonState();
  }
}

async function closeAllMultiColumn() {
  if (isBusy) return;
  finalizeActiveRename();
  closeInlinePopover({ silentRevert: true });
  closeHeaderPopovers();

  if (!HAS_CHROME_EXT) {
    isMultiColumnRunning = false;
    runningLayoutIndex = null;
    syncLaunchButtonState();
    showToast(t('toast_closed_all'));
    return;
  }

  isBusy = true;
  syncLaunchButtonState();
  try {
    const res = await sendExtMessage('CLOSE_ALL_COLUMNS');
    if (!res.ok) {
      showToast(res.error || t('toast_close_partial_error'));
    } else {
      isMultiColumnRunning = false;
      runningLayoutIndex = null;
      showToast(t('toast_closed_all'));
    }
  } finally {
    isBusy = false;
    syncLaunchButtonState();
  }
}

async function refocusRunningColumns() {
  if (isBusy || !isMultiColumnRunning) return;

  if (!HAS_CHROME_EXT) {
    showToast(t('toast_refocused_preview'));
    return;
  }

  isBusy = true;
  syncLaunchButtonState();
  try {
    const res = await sendExtMessage('INITIAL_PLACEMENT');
    if (!res.ok) {
      showToast(res.error || t('toast_refocus_failed'));
      isBusy = false;
      await syncRunningStatusFromBackground();
    } else {
      showToast(
        res.warning
          ? t('toast_refocused_with_warn', [res.warning])
          : t('toast_refocused_ok')
      );
    }
  } finally {
    isBusy = false;
    syncLaunchButtonState();
  }
}

launchBtn.addEventListener('click', () => {
  if (isMultiColumnRunning) {
    closeAllMultiColumn();
  } else {
    launchMultiColumn();
  }
});

runningRefocusBtn?.addEventListener('click', refocusRunningColumns);
runningCloseAllBtn?.addEventListener('click', closeAllMultiColumn);

// =========================================================
// バックグラウンド稼働状態同期 ＆ ブックマーク1クリック起動処理
// =========================================================
async function syncRunningStatusFromBackground() {
  if (!HAS_CHROME_EXT || isBusy) return;
  const status = await sendExtMessage('GET_STATUS');
  if (!status?.ok || isBusy) return;
  const running = (status.totalWindowCount || 0) > 0;
  isMultiColumnRunning = running;
  runningLayoutIndex = running && Number.isInteger(status.appliedLayoutIndex) ? status.appliedLayoutIndex : null;
  if (running && runningLayoutIndex !== null && runningLayoutIndex !== workspace.activeIndex) {
    workspace.activeIndex = runningLayoutIndex;
    syncActiveLayoutRef();
    renderCanvas();
  }
  syncLaunchButtonState();
}

async function handleBookmarkAutoLaunch() {
  const { layoutIndex, autoLaunch } = parseAutoLaunchParams(window.location.search);
  if (layoutIndex === null && !autoLaunch) return;

  // F5 リロード等で再起動やレイアウト先祖返りが起きないよう、読み取り直後に autolaunch と layout を両方消去する
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete('autolaunch');
    url.searchParams.delete('layout');
    window.history.replaceState(null, '', url.toString());
  } catch (_) {}

  // すでに起動中の場合は二重起動せず、起動中レイアウトを表示して案内する
  if (isMultiColumnRunning) {
    if (runningLayoutIndex !== null && runningLayoutIndex !== workspace.activeIndex) {
      workspace.activeIndex = runningLayoutIndex;
      syncActiveLayoutRef();
      renderCanvas();
    }
    const activeName =
      state.name || t('editor_default_layout_name', [workspace.activeIndex + 1]);
    showToast(t('toast_already_running', [activeName]));
    return;
  }

  // 指定レイアウト（1〜3）を自動選択
  if (layoutIndex !== null && layoutIndex !== workspace.activeIndex) {
    workspace.activeIndex = layoutIndex;
    syncActiveLayoutRef();
    await scheduleSave(true);
    renderCanvas();
  }

  // autolaunch=1 が指定されていればそのまま自動起動（設定タブは閉じずに維持）
  if (autoLaunch) {
    await launchMultiColumn();
  }
}

// =========================================================
// グローバルイベント（外側クリック・Esc・blur安全キャンセル・pagehide保存・リサイズ）
// =========================================================
let suppressOutsidePopoverClick = false;
let suppressOutsideClickTimer = null;

function clearOutsideClickSuppression() {
  suppressOutsidePopoverClick = false;
  if (suppressOutsideClickTimer) {
    clearTimeout(suppressOutsideClickTimer);
    suppressOutsideClickTimer = null;
  }
}

function consumeOutsidePointerDown(e) {
  e.preventDefault();
  e.stopPropagation();
  if (e.button === 0) {
    suppressOutsidePopoverClick = true;
    suppressOutsideClickTimer = setTimeout(clearOutsideClickSuppression, 400);
  }
}

// ポップオーバー表示中に外側を押したときは「閉じるだけ」にし、下の別カラムやボタンへの誤クリック・D&Dを防ぐ
document.addEventListener(
  'pointerdown',
  (e) => {
    clearOutsideClickSuppression();
    if (activePopoverItemId && !inlinePopover.contains(e.target)) {
      closeInlinePopover();
      consumeOutsidePointerDown(e);
      return;
    }
    if (adminMenuPopover.classList.contains('is-open') && !adminMenuPopover.contains(e.target) && !adminMenuBtn.contains(e.target)) {
      closeHeaderPopovers();
      consumeOutsidePointerDown(e);
      return;
    }
  },
  true
);

document.addEventListener(
  'click',
  (e) => {
    if (!suppressOutsidePopoverClick) return;
    clearOutsideClickSuppression();
    e.preventDefault();
    e.stopPropagation();
  },
  true
);

window.addEventListener('pointerup', () => {
  if (!suppressOutsidePopoverClick) return;
  if (suppressOutsideClickTimer) clearTimeout(suppressOutsideClickTimer);
  suppressOutsideClickTimer = setTimeout(clearOutsideClickSuppression, 80);
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (addModalBackdrop.classList.contains('is-open')) {
    closeAddModal();
  } else if (activePopoverItemId) {
    closeInlinePopover();
  } else if (adminMenuPopover.classList.contains('is-open')) {
    closeHeaderPopovers();
  }
});

// P-4：モニタートラック横スクロール時のポップオーバー追従は passive: true ＋ rAF で1フレーム1回に集約
monitorTrack.addEventListener(
  'scroll',
  () => {
    if (!activePopoverItemId || trackScrollRafId) return;
    trackScrollRafId = requestAnimationFrame(() => {
      trackScrollRafId = 0;
      if (activePopoverItemId) {
        positionInlinePopover(activePopoverItemId);
      }
    });
  },
  { passive: true }
);

// Alt+Tab 等でウィンドウからフォーカスが外れた場合、進行中の D&D / 幅ドラッグを安全にキャンセルする
window.addEventListener('blur', () => {
  cardDragController.cancel();
  if (typeof activePanelRowCleanup === 'function') {
    activePanelRowCleanup(false);
  }
  columnResizeController.cancel();
});

// タブを閉じる・リロードする際にデバウンス待機中の未保存変更があれば即時フラッシュ保存する
window.addEventListener('pagehide', () => {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
    persistWorkspaceNow();
  }
});

window.addEventListener('focus', () => {
  if (HAS_CHROME_EXT) {
    syncRunningStatusFromBackground();
  }
});

// P-8：セッション稼働状態と他タブ／操作パネルからの local ワークスペース更新を高速・安全に同期する
if (HAS_CHROME_EXT && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && (changes[SESSION_KEYS.RECORDS] || changes[SESSION_KEYS.APPLIED])) {
      syncRunningStatusFromBackground();
      return;
    }
    if (area === 'local' && changes[WORKSPACE_STORAGE_KEY]?.newValue !== undefined) {
      const rawNewValue = changes[WORKSPACE_STORAGE_KEY].newValue;
      // 重い parseWorkspaceWithReport を呼ぶ前に JSON 文字列一致で自タブ保存エコーを即判定する
      let rawJson = '';
      try {
        rawJson = JSON.stringify(rawNewValue);
      } catch (_) {}
      if (rawJson && (rawJson === lastSavedWorkspaceJson || recentSavedJsons.has(rawJson))) {
        return;
      }

      // 不一致（外部変更）のときだけ正規化パースを実行する
      const { workspace: incomingWs } = parseWorkspaceWithReport(rawNewValue);
      if (!incomingWs) return;
      const incomingJson = JSON.stringify(incomingWs);
      if (incomingJson === lastSavedWorkspaceJson || recentSavedJsons.has(incomingJson)) {
        return;
      }
      if (isUserActivelyEditing()) {
        pendingExternalWorkspace = incomingWs;
      } else {
        applyExternalWorkspace(incomingWs, incomingJson);
      }
    }
  });
}

if (HAS_CHROME_EXT && chrome.system?.display?.onDisplayChanged) {
  chrome.system.display.onDisplayChanged.addListener(() => {
    refreshDisplays()
      .then(() => syncCanvasLayoutOnly({ syncControls: true }))
      .catch(() => {});
  });
}

// P-3：モニターフレームのリサイズは rAF 集約＋インプレース更新のみで処理（タブもカードも一切破棄しない）
const resizeObserver = new ResizeObserver(() => {
  scheduleCanvasLayoutInPlace();
});
resizeObserver.observe(monitorFrame);

// =========================================================
// 初期化シーケンス
// =========================================================
async function init() {
  initAddModalPresets();

  if (HAS_CHROME_EXT) {
    const [wsRes] = await Promise.all([
      sendExtMessage('GET_WORKSPACE'),
      refreshDisplays(),
    ]);
    if (wsRes?.ok && wsRes.workspace) {
      const { workspace: normalized } = parseWorkspaceWithReport(wsRes.workspace);
      workspace = normalized || wsRes.workspace;
    } else {
      workspace = createDefaultWorkspace();
    }
    recordSavedJson(JSON.stringify(workspace));
  } else {
    workspace = loadPreviewWorkspace();
    try {
      const savedTheme = localStorage.getItem(PREVIEW_THEME_KEY);
      if (savedTheme === 'dark' || savedTheme === 'light') {
        workspace.theme = savedTheme;
      }
    } catch (_) {}
    await refreshDisplays();
  }

  syncActiveLayoutRef();
  applyTheme(workspace.theme, false);
  await syncRunningStatusFromBackground();
  syncLaunchButtonState();
  renderCanvas();

  // ブックマーク起動用URL（?layout=N&autolaunch=1）の処理
  await handleBookmarkAutoLaunch();
}

init().catch(console.error);
