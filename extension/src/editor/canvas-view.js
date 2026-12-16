/**
 * Multi-Column for X — モニターキャンバス描画＆インプレースレイアウト更新モジュール
 *
 * 責務：
 * - URL からのアイコン種別判定・短縮 URL 表示・ホーム起動時タブ表記フォーマット
 * - モニター実寸に対する論理ジオメトリ計算とキャンバス表示スケール計算
 * - 4px 実寸比率キャパシティレールの GPU 合成（transform: scaleX）＆ textContent 更新（innerHTML 再パースゼロ）
 * - 操作パネルカード（buildPanelCard）および X カラムカード（buildColumnCard）の DOM 構築
 * - カラム増減・順序変更がない操作で DOM を破棄せず幅・余白・ラベルのみを更新する updateCanvasLayoutInPlace()
 */

import {
  DEFAULT_REFRESH_SEC,
  LIMITS,
  PANEL_ACTIONS,
  getPanelActionDesc,
  getPanelActionLabel,
} from '../shared/constants.js';
import { calculateGeometry } from '../shared/geometry.js';
import { formatNumber, t } from '../shared/i18n.js';
import { EDITOR_ICONS as ICONS } from '../shared/icons.js';
import {
  clampInt,
  getStartupTab,
  isHomeColumn,
} from '../shared/settings.js';

/** キャンバス上の操作パネルカードの固定表示幅（px） */
export const PANEL_VISUAL_WIDTH = 158;

/** キャンバス上の X カラムカードの最小表示幅（px） */
export const MIN_COLUMN_VISUAL_WIDTH = 154;

/** 寄せ位置から CSS justify-content への変換マップ */
const ALIGN_JUSTIFY_MAP = Object.freeze({
  left: 'flex-start',
  center: 'center',
  right: 'flex-end',
});

/** 寄せ位置から capacity-fill の transform-origin への変換マップ */
const ALIGN_ORIGIN_MAP = Object.freeze({
  left: 'left',
  center: 'center',
  right: 'right',
});

// =========================================================
// URL とアイコン自動判定・テキスト整形（2026年実機確定ルーティング準拠）
// =========================================================

/**
 * X の URL パスから対応するアイコンキーを自動判定する
 * @param {string} url
 * @returns {string}
 */
export function detectIconKey(url) {
  const lower = (url || '').toLowerCase();
  if (!lower) return 'link';
  try {
    const u = new URL(lower);
    const p = u.pathname.replace(/\/+$/, '') || '/';
    if (p === '/home') return 'home';
    if (p === '/notifications/mentions') return 'at';
    if (p === '/notifications' || p.startsWith('/notifications/')) return 'bell';
    if (p === '/i/chat' || p.startsWith('/i/chat/') || p === '/messages' || p.startsWith('/messages/')) return 'mail';
    if (p === '/explore' || p.startsWith('/explore/') || p === '/search') return 'search';
    if (p === '/i/history/likes' || p.endsWith('/likes')) return 'heart';
    if (p === '/i/history' || p === '/i/bookmarks' || p.startsWith('/i/bookmarks/') || p === '/bookmarks') return 'bookmark';
    if (p === '/i/grok' || p.startsWith('/i/grok/')) return 'grok';
    if (p.includes('/lists')) return 'list';
    const segs = p.split('/').filter(Boolean);
    if (segs.length === 1) return 'user';
  } catch (_) {}
  return 'link';
}

/**
 * カード上に表示する短縮 URL（x.com/...）へ整形する
 * @param {string} url
 * @returns {string}
 */
export function formatShortUrl(url) {
  if (!url) return 'x.com';
  let shortText = url.replace(/^https?:\/\/(www\.)?(x|twitter)\.com/i, 'x.com');
  if (shortText === 'x.com/' || shortText === 'x.com') {
    shortText = 'x.com/home';
  }
  return shortText;
}

/**
 * ホームカラムの起動時タブ番号（1〜12）を表示文字列へ整形する
 * @param {number} tabNum
 * @returns {string}
 */
export function formatHomeTabStatus(tabNum) {
  const n = clampInt(tabNum, 1, LIMITS.MAX_STARTUP_TAB, 1);
  return t('editor_home_tab_nth', [n]);
}

/**
 * 操作パネルの表示ボタン設定を定義順・重複なしで正規化して返す
 * @param {object} state - 現在選択中のレイアウト設定
 * @returns {Array<{ id: string, enabled: boolean, def: object }>}
 */
export function getOrderedPanelEntries(state) {
  const map = new Map(PANEL_ACTIONS.map((a) => [a.id, a]));
  const seen = new Set();
  const ordered = [];
  if (Array.isArray(state.panelItems)) {
    state.panelItems.forEach((entry) => {
      if (entry && map.has(entry.id) && !seen.has(entry.id)) {
        seen.add(entry.id);
        const def = map.get(entry.id);
        ordered.push({ id: entry.id, enabled: def.required ? true : Boolean(entry.enabled), def });
      }
    });
  }
  PANEL_ACTIONS.forEach((def) => {
    if (!seen.has(def.id)) {
      ordered.push({ id: def.id, enabled: true, def });
    }
  });
  state.panelItems = ordered.map((x) => ({ id: x.id, enabled: x.enabled }));
  return ordered;
}

// =========================================================
// 論理ジオメトリ＆キャンバス表示スケール計算
// =========================================================

/**
 * 選択中モニターの作業領域に対する各カラムの論理幅・使用幅・残り幅を計算する
 * @param {object} state
 * @param {object} selectedDisplay
 */
export function computeCurrentGeometry(state, selectedDisplay) {
  const areaW = selectedDisplay?.workArea?.width || 1920;
  const areaH = selectedDisplay?.workArea?.height || 1040;
  const geo = calculateGeometry(state, areaW, areaH);
  const widthMap = new Map();
  geo.items.forEach((item) => widthMap.set(item.id, item.w));
  const totalUsedPx = geo.used;
  const remainingPx = geo.remaining;
  return { areaW, areaH, widthMap, totalUsedPx, remainingPx, geo };
}

/**
 * モニタートラックの現在の描画幅に応じた表示縮小スケールを計算する
 * @param {object} state
 * @param {number} areaW
 * @param {number} trackClientWidth
 */
export function computeVisualScale(state, areaW, trackClientWidth) {
  const trackWidth = trackClientWidth || 1200;
  const panelVisualWidth = PANEL_VISUAL_WIDTH;
  const addSlotMinWidth = 124;
  const visualGap = 10;
  const totalVisualGaps = state.items.length * visualGap;
  const availableVisualForCols = Math.max(
    360,
    trackWidth - panelVisualWidth - addSlotMinWidth - totalVisualGaps
  );
  const logicalAvailForCols = Math.max(400, areaW - LIMITS.PANEL_WIDTH);
  const colScale = availableVisualForCols / logicalAvailForCols;
  return { panelVisualWidth, colScale };
}

// =========================================================
// 容量テキスト＆4px実寸比率レール更新（innerHTML 再パースゼロ・GPU scaleX）
// =========================================================

/**
 * 容量テキストと 4px 実寸比率キャパシティレールを高速更新する
 * - 数値と補足文は専用要素の textContent のみを書き換え、HTML パースを一切発生させない
 * - バーの伸縮は width 変更ではなく transform: scaleX() と transform-origin で GPU 合成する
 *
 * @param {object} dom - { capacityText, capacityUsedStrong, capacityRestSpan, capacityRail, capacityFill }
 * @param {object} state
 * @param {number} areaW
 * @param {number} totalUsedPx
 * @param {number} remainingPx
 */
export function updateCapacityDisplay(dom, state, areaW, totalUsedPx, remainingPx) {
  const { capacityText, capacityRail, capacityFill } = dom;
  let { capacityUsedStrong, capacityRestSpan } = dom;

  const usedFormatted = formatNumber(totalUsedPx);
  const monitorFormatted = formatNumber(areaW);
  const isOverflow = remainingPx < 0;

  // 万一 DOM 内に子要素が無い場合のみ初回1回だけ生成して再利用する
  if (!capacityUsedStrong || !capacityRestSpan) {
    capacityText.textContent = '';
    capacityUsedStrong = document.createElement('strong');
    capacityUsedStrong.id = 'capacityUsedStrong';
    capacityRestSpan = document.createElement('span');
    capacityRestSpan.id = 'capacityRestSpan';
    capacityText.append(capacityUsedStrong, capacityRestSpan);
    dom.capacityUsedStrong = capacityUsedStrong;
    dom.capacityRestSpan = capacityRestSpan;
  }

  const restText = isOverflow
    ? t('editor_capacity_overflow', [monitorFormatted, formatNumber(Math.abs(remainingPx))])
    : ` / ${monitorFormatted} px`;

  capacityText.classList.toggle('is-overflow', isOverflow);
  if (capacityUsedStrong.textContent !== usedFormatted) {
    capacityUsedStrong.textContent = usedFormatted;
  }
  if (capacityRestSpan.textContent !== restText) {
    capacityRestSpan.textContent = restText;
  }

  capacityRail.classList.toggle('is-overflow', isOverflow);

  // 寄せ位置（left / center / right）に合わせて基準点を切り替え、scaleX のみで伸縮させる
  const origin = remainingPx > 0 ? (ALIGN_ORIGIN_MAP[state.align] || 'left') : 'left';
  if (capacityFill.style.transformOrigin !== origin) {
    capacityFill.style.transformOrigin = origin;
  }

  const ratio = isOverflow
    ? 1
    : Math.min(1, Math.max(0, areaW > 0 ? Math.round((totalUsedPx / areaW) * 10000) / 10000 : 0));
  const nextTransform = `scaleX(${ratio})`;
  if (capacityFill.style.transform !== nextTransform) {
    capacityFill.style.transform = nextTransform;
  }
}

// =========================================================
// カード DOM 構築（操作パネル ＆ X カラム ＆ 追加スロット）
// =========================================================

/**
 * カード上部バー（6ドットドラッググリップ＋ラベル＋削除ボタン）を構築する
 */
function buildCardTopBar(item, labelText, deletable, onDeleteColumn) {
  const bar = document.createElement('div');
  bar.className = 'card-top-bar';

  const grip = document.createElement('div');
  grip.className = 'card-drag-grip';
  grip.title = t('editor_card_drag_tooltip');
  grip.innerHTML = `${ICONS.grip}<span class="grip-label"></span>`;
  grip.querySelector('.grip-label').textContent = labelText;
  bar.appendChild(grip);

  if (deletable) {
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'card-delete-btn';
    delBtn.draggable = false;
    delBtn.setAttribute('aria-label', t('editor_card_delete_aria', [item.title || t('editor_card_untitled_col')]));
    delBtn.title = t('editor_card_delete_title');
    delBtn.innerHTML = ICONS.close;
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      onDeleteColumn(item.id);
    });
    bar.appendChild(delBtn);
  }

  return bar;
}

/**
 * 操作パネルカードの本体部分を構築する
 */
export function buildPanelCardBody(item, state, { isClickSuppressed, onTogglePopover }) {
  const body = document.createElement('div');
  body.className = 'panel-card-body';
  body.setAttribute('role', 'button');
  body.setAttribute('tabindex', '0');
  body.setAttribute('aria-label', t('editor_card_edit_panel_aria'));

  const enabledEntries = getOrderedPanelEntries(state).filter((x) => x.enabled);
  const refreshMin = Math.round((Number(state.refresh) || DEFAULT_REFRESH_SEC) / 60);

  if (enabledEntries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'panel-empty-state';
    empty.textContent = t('editor_card_panel_empty');
    body.appendChild(empty);
  } else {
    enabledEntries.forEach(({ def }) => {
      const actionLabel = getPanelActionLabel(def);
      const actionDesc = getPanelActionDesc(def);
      const mini = document.createElement('div');
      mini.className = 'panel-mini-btn';
      mini.title = actionDesc || actionLabel;

      // アイコンは信頼済み定数 SVG を挿入し、ラベル・バッジ文字列は textContent で安全に設定する
      mini.innerHTML = ICONS[def.icon] || ICONS.settings;
      const textSpan = document.createElement('span');
      textSpan.className = 'panel-mini-btn-text';
      textSpan.textContent = actionLabel;
      mini.appendChild(textSpan);

      if (def.id === 'autoRefresh') {
        const badgeSpan = document.createElement('span');
        badgeSpan.className = 'panel-mini-badge';
        badgeSpan.textContent = t('refresh_badge_min', [refreshMin]);
        mini.appendChild(badgeSpan);
      }
      body.appendChild(mini);
    });
  }

  body.addEventListener('click', (e) => {
    if (isClickSuppressed()) return;
    e.stopPropagation();
    onTogglePopover(item.id);
  });
  body.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onTogglePopover(item.id);
    }
  });

  return body;
}

/**
 * X カラムカードの本体部分を構築する
 */
export function buildColumnCardBody(item, { isClickSuppressed, onTogglePopover }) {
  const displayTitle = item.title || t('editor_card_untitled_col');
  const body = document.createElement('div');
  body.className = 'column-card-body';
  body.setAttribute('role', 'button');
  body.setAttribute('tabindex', '0');
  body.setAttribute('aria-label', t('editor_card_edit_col_aria', [displayTitle]));

  const iconKey = detectIconKey(item.url);
  const shortUrl = formatShortUrl(item.url);

  const identity = document.createElement('div');
  identity.className = 'column-identity';
  identity.innerHTML = `
    <span class="column-icon-box">${ICONS[iconKey] || ICONS.link}</span>
    <div class="column-title-group">
      <div class="column-name-row">
        <span class="column-title"></span>
        <span class="column-edit-icon">${ICONS.edit}</span>
      </div>
      <span class="column-url"></span>
    </div>
  `;
  const titleEl = identity.querySelector('.column-title');
  titleEl.textContent = displayTitle;
  titleEl.title = displayTitle;

  const urlEl = identity.querySelector('.column-url');
  urlEl.textContent = shortUrl;
  urlEl.title = item.url || shortUrl;

  body.appendChild(identity);

  const homeTabBadge = document.createElement('div');
  homeTabBadge.className = 'column-home-tab-badge';
  homeTabBadge.hidden = !isHomeColumn(item);
  const badgeLabel = document.createElement('span');
  badgeLabel.className = 'column-home-tab-label';
  badgeLabel.textContent = t('editor_card_startup_tab_label');
  const badgeVal = document.createElement('span');
  badgeVal.className = 'column-home-tab-value';
  badgeVal.textContent = formatHomeTabStatus(getStartupTab(item));
  homeTabBadge.append(badgeLabel, badgeVal);
  body.appendChild(homeTabBadge);

  const skeleton = document.createElement('div');
  skeleton.className = 'timeline-skeleton';
  skeleton.setAttribute('aria-hidden', 'true');
  skeleton.innerHTML = `
    <div class="skeleton-post">
      <span class="skeleton-avatar"></span>
      <div class="skeleton-lines">
        <span class="skeleton-line w-40"></span>
        <span class="skeleton-line w-90"></span>
        <span class="skeleton-line w-75"></span>
      </div>
    </div>
    <div class="skeleton-post">
      <span class="skeleton-avatar"></span>
      <div class="skeleton-lines">
        <span class="skeleton-line w-40"></span>
        <span class="skeleton-line w-75"></span>
        <div class="skeleton-media"></div>
      </div>
    </div>
    <div class="skeleton-post">
      <span class="skeleton-avatar"></span>
      <div class="skeleton-lines">
        <span class="skeleton-line w-40"></span>
        <span class="skeleton-line w-90"></span>
        <span class="skeleton-line w-60"></span>
      </div>
    </div>
  `;
  body.appendChild(skeleton);

  body.addEventListener('click', (e) => {
    if (isClickSuppressed()) return;
    e.stopPropagation();
    onTogglePopover(item.id);
  });
  body.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onTogglePopover(item.id);
    }
  });

  return body;
}

/**
 * 操作パネルカード要素全体（<article class="canvas-card">）を構築する
 */
export function buildPanelCard(item, state, { panelVisualWidth, isEditing, callbacks }) {
  const card = document.createElement('article');
  card.className = 'canvas-card' + (isEditing ? ' is-editing' : '');
  card.dataset.itemId = item.id;
  card.dataset.drag = item.id;
  card.dataset.drop = item.id;
  card.dataset.cardType = 'panel';
  card.dataset.logicalWidth = String(LIMITS.PANEL_WIDTH);
  card.style.width = `${panelVisualWidth}px`;

  card.appendChild(
    buildCardTopBar(item, t('panel_title'), false, callbacks.onDeleteColumn)
  );
  card.appendChild(buildPanelCardBody(item, state, callbacks));
  return card;
}

/**
 * X カラムカード要素全体（<article class="canvas-card">＋右端リサイズハンドル）を構築する
 */
export function buildColumnCard(item, state, { logicalW, colScale, isEditing, callbacks, attachResize }) {
  const card = document.createElement('article');
  card.className = 'canvas-card' + (isEditing ? ' is-editing' : '');
  card.dataset.itemId = item.id;
  card.dataset.drag = item.id;
  card.dataset.drop = item.id;
  card.dataset.cardType = 'column';
  card.dataset.logicalWidth = String(logicalW);

  const visualW = Math.max(MIN_COLUMN_VISUAL_WIDTH, Math.round(logicalW * colScale));
  card.style.width = `${visualW}px`;

  const headerNote = state.mode === 'individual' ? `${logicalW}px` : '';
  card.appendChild(buildCardTopBar(item, headerNote, true, callbacks.onDeleteColumn));
  card.appendChild(buildColumnCardBody(item, callbacks));

  const resizeHandle = document.createElement('div');
  resizeHandle.className = 'column-resize-handle';
  resizeHandle.draggable = false;
  resizeHandle.dataset.resize = item.id;
  resizeHandle.title = t('editor_card_resize_tooltip');
  if (typeof attachResize === 'function') {
    attachResize(resizeHandle, item, card);
  }
  card.appendChild(resizeHandle);

  return card;
}

/**
 * 右端の「＋ カラムを追加」破線スロットボタンを構築する（20カラム上限時は disabled）
 */
export function buildAddColumnSlot(state, onOpenAddModal) {
  const xColCount = state.items.filter((i) => i.type !== 'panel').length;
  const isAtColumnLimit = xColCount >= LIMITS.MAX_COLUMNS;
  const addSlotBtn = document.createElement('button');
  addSlotBtn.type = 'button';
  addSlotBtn.className = 'add-column-slot';
  addSlotBtn.id = 'addColumnSlotBtn';
  addSlotBtn.disabled = isAtColumnLimit;

  const labelSpan = document.createElement('span');
  labelSpan.className = 'add-slot-label';
  const plusSpan = document.createElement('span');
  plusSpan.className = 'add-slot-plus';
  plusSpan.innerHTML = ICONS.plus;

  if (isAtColumnLimit) {
    addSlotBtn.title = t('editor_add_slot_limit_tooltip', [LIMITS.MAX_COLUMNS]);
    labelSpan.textContent = t('editor_add_slot_limit_label', [LIMITS.MAX_COLUMNS]);
  } else {
    labelSpan.textContent = t('editor_add_slot_label');
  }
  addSlotBtn.append(plusSpan, labelSpan);

  addSlotBtn.addEventListener('click', () => {
    if (addSlotBtn.disabled) return;
    onOpenAddModal();
  });

  return addSlotBtn;
}

// =========================================================
// トラック共通スタイル反映 ＆ インプレース更新（P-3 中核）
// =========================================================

/**
 * モニタートラックの間隔・寄せ位置・個別幅モードクラスを更新する
 */
function applyMonitorTrackLayoutStyles(monitorTrack, state, remainingPx) {
  const visualGap = Math.max(2, Math.min(24, 10 + Math.round(Number(state.gap || 0) * 0.35)));
  const gapPx = `${visualGap}px`;
  if (monitorTrack.style.gap !== gapPx) {
    monitorTrack.style.gap = gapPx;
  }

  const justify = remainingPx > 0 ? (ALIGN_JUSTIFY_MAP[state.align] || 'flex-start') : 'flex-start';
  if (monitorTrack.style.justifyContent !== justify) {
    monitorTrack.style.justifyContent = justify;
  }

  monitorTrack.classList.toggle('is-custom-mode', state.mode === 'individual');
}

/**
 * 既存のモニタートラック内カード群が現在の state.items と同じ ID 順序で揃っているか判定する
 */
export function hasMatchingCanvasCards(monitorTrack, items) {
  const cards = monitorTrack.querySelectorAll('.canvas-card');
  if (cards.length !== items.length) return false;
  for (let i = 0; i < items.length; i++) {
    if (cards[i].dataset.itemId !== items[i].id) return false;
  }
  return true;
}

/**
 * カラムの増減・順序変更があった際にトラック内の全カードと追加スロットを構築する
 */
export function renderCanvasTrack({
  state,
  selectedDisplay,
  activePopoverItemId,
  dom,
  callbacks,
  attachResize,
}) {
  const { monitorTrack } = dom;
  const { areaW, widthMap, totalUsedPx, remainingPx } = computeCurrentGeometry(state, selectedDisplay);
  const { panelVisualWidth, colScale } = computeVisualScale(state, areaW, monitorTrack.clientWidth);

  applyMonitorTrackLayoutStyles(monitorTrack, state, remainingPx);

  const frag = document.createDocumentFragment();
  state.items.forEach((item) => {
    const isEditing = activePopoverItemId === item.id;
    if (item.type === 'panel') {
      frag.appendChild(
        buildPanelCard(item, state, {
          panelVisualWidth,
          isEditing,
          callbacks,
        })
      );
    } else {
      const logicalW = widthMap.get(item.id) || LIMITS.DEFAULT_WIDTH;
      frag.appendChild(
        buildColumnCard(item, state, {
          logicalW,
          colScale,
          isEditing,
          callbacks,
          attachResize,
        })
      );
    }
  });

  frag.appendChild(buildAddColumnSlot(state, callbacks.onOpenAddModal));
  monitorTrack.replaceChildren(frag);

  updateCapacityDisplay(dom, state, areaW, totalUsedPx, remainingPx);

  return { areaW, widthMap, totalUsedPx, remainingPx, panelVisualWidth, colScale };
}

/**
 * カラムの増減・順序変更がない操作（スライダー、幅モード切替、固定幅変更、寄せ変更、リサイズ等）で
 * 既存カード DOM を一切破棄せずに幅・dataset.logicalWidth・グリップラベル・余白・容量バーのみを更新する
 */
export function updateCanvasLayoutInPlace({ state, selectedDisplay, dom }) {
  const { monitorTrack } = dom;
  const { areaW, widthMap, totalUsedPx, remainingPx } = computeCurrentGeometry(state, selectedDisplay);
  const { panelVisualWidth, colScale } = computeVisualScale(state, areaW, monitorTrack.clientWidth);

  applyMonitorTrackLayoutStyles(monitorTrack, state, remainingPx);

  const isIndividual = state.mode === 'individual';
  const cards = monitorTrack.querySelectorAll('.canvas-card');

  cards.forEach((card) => {
    const itemId = card.dataset.itemId;
    if (card.dataset.cardType === 'panel') {
      const nextWidthPx = `${panelVisualWidth}px`;
      if (card.style.width !== nextWidthPx) {
        card.style.width = nextWidthPx;
      }
      return;
    }

    const logicalW = widthMap.get(itemId) || LIMITS.DEFAULT_WIDTH;
    const logicalStr = String(logicalW);
    if (card.dataset.logicalWidth !== logicalStr) {
      card.dataset.logicalWidth = logicalStr;
    }

    const visualW = Math.max(MIN_COLUMN_VISUAL_WIDTH, Math.round(logicalW * colScale));
    const nextWidthPx = `${visualW}px`;
    if (card.style.width !== nextWidthPx) {
      card.style.width = nextWidthPx;
    }

    const gripLabel = card.querySelector('.grip-label');
    if (gripLabel) {
      const nextLabel = isIndividual ? `${logicalW}px` : '';
      if (gripLabel.textContent !== nextLabel) {
        gripLabel.textContent = nextLabel;
      }
    }
  });

  updateCapacityDisplay(dom, state, areaW, totalUsedPx, remainingPx);

  return { areaW, widthMap, totalUsedPx, remainingPx, panelVisualWidth, colScale };
}

/**
 * 操作パネルカード本体のみをその場で差し替え更新する（チェックON/OFF・間隔変更・行並び替え時）
 */
export function refreshPanelCardBodyInPlace(monitorTrack, state, callbacks) {
  const panelItem = state.items.find((i) => i.type === 'panel');
  if (!panelItem) return;
  const panelCard = monitorTrack.querySelector(`[data-item-id="${panelItem.id}"]`);
  if (!panelCard) return;
  const oldBody = panelCard.querySelector('.panel-card-body');
  if (oldBody) {
    panelCard.replaceChild(buildPanelCardBody(panelItem, state, callbacks), oldBody);
  }
}

/**
 * X カラムカードの表示名・URL・アイコン・起動時タブバッジのみをその場で更新する
 */
export function refreshColumnCardContentInPlace(monitorTrack, item) {
  const cardEl = monitorTrack.querySelector(`[data-item-id="${item.id}"]`);
  if (!cardEl) return;
  const titleEl = cardEl.querySelector('.column-title');
  const urlEl = cardEl.querySelector('.column-url');
  const iconBox = cardEl.querySelector('.column-icon-box');
  const homeBadge = cardEl.querySelector('.column-home-tab-badge');
  const homeBadgeVal = cardEl.querySelector('.column-home-tab-value');
  const delBtn = cardEl.querySelector('.card-delete-btn');

  const displayTitle = item.title || t('editor_card_untitled_col');
  const shortUrl = formatShortUrl(item.url);

  if (titleEl) {
    titleEl.textContent = displayTitle;
    titleEl.title = displayTitle;
  }
  if (delBtn) {
    delBtn.setAttribute('aria-label', t('editor_card_delete_aria', [displayTitle]));
  }
  const bodyEl = cardEl.querySelector('.column-card-body');
  if (bodyEl) {
    bodyEl.setAttribute('aria-label', t('editor_card_edit_col_aria', [displayTitle]));
  }
  if (urlEl) {
    urlEl.textContent = shortUrl;
    urlEl.title = item.url || shortUrl;
  }
  if (iconBox) {
    const key = detectIconKey(item.url);
    iconBox.innerHTML = ICONS[key] || ICONS.link;
  }
  if (homeBadge) {
    homeBadge.hidden = !isHomeColumn(item);
  }
  if (homeBadgeVal) {
    homeBadgeVal.textContent = formatHomeTabStatus(getStartupTab(item));
  }
}
