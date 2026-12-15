/**
 * Multi-Column for X — D&D 並び替え＆個別幅ドラッグリサイズ制御モジュール
 *
 * 責務（P-3 / P-4 強制同期リフロー・Layout Thrashing 完全解消）：
 * 1. カード D&D 並び替え（createCardDragController）：
 *    - ドラッグ開始時に stageRect / frameRect / trackRect / startScrollLeft / 全カードのトラック内オフセット矩形 /
 *      挿入ガイドのラベル半幅を 1 回だけキャッシュし、pointermove 中の getBoundingClientRect() を 0 回にする。
 *    - オートスクロール中も scrollLeft の差分加減算のみで正確な現在位置を算出し、画面端滞在中は rAF ループで滑らかに継続。
 *    - 挿入ガイド（insertionGuide）の横移動も transform: translate3d(Xpx, 0, 0) のみで合成描画する。
 * 2. 操作パネル6行の上下 D&D 並び替え（attachPanelRowDragEvents）：
 *    - ドラッグ開始時にリスト矩形と各行矩形を 1 回だけキャッシュし、rAF 集約＋pointermove 中の getBoundingClientRect() を 0 回にする。
 * 3. 個別幅ドラッグリサイズ（createColumnResizeController）：
 *    - cardEl.dataset.logicalWidth から最新の論理幅を基準取得し、popoverWidthInput 参照を開始時にキャッシュ。
 *    - rAF 集約＋4px丸め未変化フレーム（nextWidth === item.width）の DOM 書き込み完全スキップ。
 *    - ドロップ完了・キャンセル（Escape / window.blur）ともにフル再構築せず updateCanvasLayoutInPlace() のみで確定する。
 */

import { LIMITS } from '../shared/constants.js';
import { clampInt } from '../shared/settings.js';
import { MIN_COLUMN_VISUAL_WIDTH } from './canvas-view.js';

// =========================================================
// 1. モニター内カードの横方向 Drag & Drop 並び替えコントローラー
// =========================================================

/**
 * カード全体のカスタム D&D 並び替えコントローラーを生成する
 * @param {object} options
 * @param {HTMLElement} options.monitorStageBox
 * @param {HTMLElement} options.monitorFrame
 * @param {HTMLElement} options.monitorTrack
 * @param {HTMLElement} options.insertionGuide
 * @param {() => object} options.getState
 * @param {() => boolean} options.isResizing
 * @param {() => void} options.onDragStart - ポップオーバー等を閉じるフック
 * @param {(fromIndex: number, destIndex: number) => void} options.onReorder - 並び替え確定時のコールバック
 * @param {() => void} options.onDragEnd - ドラッグ終了（確定・キャンセル問わず）後のアイドル同期フック
 */
export function createCardDragController({
  monitorStageBox,
  monitorFrame,
  monitorTrack,
  insertionGuide,
  getState,
  isResizing,
  onDragStart,
  onReorder,
  onDragEnd,
}) {
  let dragSession = null;
  let suppressClickUntil = 0;

  const guideLabelEl = insertionGuide.querySelector('span');

  function clearDropGuide() {
    insertionGuide.hidden = true;
  }

  /**
   * ドラッグ開始時（またはドラッグ中のウィンドウリサイズ発生時）に 1 回だけ座標系を一括キャッシュする
   * pointermove ループ内ではこのキャッシュと scrollLeft 差分の加減算のみを使い、DOM 計測を 0 回にする
   */
  function cacheGeometrySnapshot(session) {
    const stageRect = monitorStageBox.getBoundingClientRect();
    const frameRect = monitorFrame.getBoundingClientRect();
    const trackRect = monitorTrack.getBoundingClientRect();
    const baseScrollLeft = monitorTrack.scrollLeft;
    const maxScrollLeft = Math.max(0, monitorTrack.scrollWidth - monitorTrack.clientWidth);

    const cardEls = Array.from(monitorTrack.querySelectorAll('.canvas-card[data-drop]'));
    const cards = cardEls.map((el) => {
      const r = el.getBoundingClientRect();
      // スクロール位置に依存しないトラック内オフセット X 座標を保持する
      const trackOffsetLeft = r.left - trackRect.left + baseScrollLeft;
      return {
        dropId: el.dataset.drop,
        trackOffsetLeft,
        width: r.width,
        height: r.height,
        top: r.top,
      };
    });

    // 挿入ガイドの縦位置・高さ・ラベル半幅も開始時に 1 回だけ確定・測定する
    let halfLabel = session.cache?.halfLabel || 64;
    if (!session.cache) {
      const prevVis = insertionGuide.style.visibility;
      insertionGuide.style.visibility = 'hidden';
      insertionGuide.hidden = false;
      if (guideLabelEl) {
        halfLabel = Math.ceil(guideLabelEl.offsetWidth / 2) + 6;
      }
      insertionGuide.hidden = true;
      insertionGuide.style.visibility = prevVis;
    }

    if (cards.length > 0) {
      const refCard = cards[0];
      insertionGuide.style.top = `${Math.round(refCard.top - stageRect.top)}px`;
      insertionGuide.style.height = `${Math.round(refCard.height)}px`;
    }

    session.cache = {
      stageRect,
      frameRect,
      trackRect,
      startScrollLeft: baseScrollLeft,
      currentScrollLeft: baseScrollLeft,
      maxScrollLeft,
      cards,
      halfLabel,
    };
    session.needsRecache = false;
  }

  /**
   * キャッシュ済み矩形とスクロール差分のみからドロップ先を判定する（getBoundingClientRect 呼び出し 0 回）
   */
  function computeDropPositionCached(cache, clientX, clientY, draggedId) {
    const { frameRect, trackRect, currentScrollLeft, cards } = cache;
    if (clientY < frameRect.top - 80 || clientY > frameRect.bottom + 80) {
      return null;
    }
    if (!cards.length) return null;

    // 各カードの現在のビューポート X 座標は trackRect.left + trackOffsetLeft - currentScrollLeft で求まる
    const viewportOffset = trackRect.left - currentScrollLeft;

    let targetIndex = -1;
    for (let i = 0; i < cards.length; i++) {
      const left = viewportOffset + cards[i].trackOffsetLeft;
      const right = left + cards[i].width;
      if (clientX >= left && clientX <= right) {
        targetIndex = i;
        break;
      }
    }

    let after = false;
    if (targetIndex !== -1) {
      const c = cards[targetIndex];
      const center = viewportOffset + c.trackOffsetLeft + c.width / 2;
      after = clientX > center;
    } else {
      for (let i = 0; i < cards.length; i++) {
        const center = viewportOffset + cards[i].trackOffsetLeft + cards[i].width / 2;
        if (clientX < center) {
          targetIndex = i;
          break;
        }
      }
      if (targetIndex === -1) {
        targetIndex = cards.length - 1;
      }
      const c = cards[targetIndex];
      const center = viewportOffset + c.trackOffsetLeft + c.width / 2;
      after = clientX > center;
    }

    const targetCard = cards[targetIndex];
    if (!targetCard) return null;

    const items = getState().items;
    const from = items.findIndex((x) => x.id === draggedId);
    const to = items.findIndex((x) => x.id === targetCard.dropId);
    const dest = to + (after ? 1 : 0) - (from < to ? 1 : 0);
    const valid = from >= 0 && to >= 0 && from !== to && dest !== from;

    return { targetIndex, after, from, to, dest, valid };
  }

  /**
   * キャッシュ済み座標を使って「ここに移動」ガイドを translate3d のみで横移動表示する
   */
  function showDropGuideCached(cache, targetIndex, after) {
    const { stageRect, frameRect, trackRect, currentScrollLeft, cards, halfLabel } = cache;
    const viewportOffset = trackRect.left - currentScrollLeft;
    const target = cards[targetIndex];
    const targetLeft = viewportOffset + target.trackOffsetLeft;
    const targetRight = targetLeft + target.width;

    let guideViewportX = after ? targetRight + 5 : targetLeft - 5;
    if (!after && targetIndex > 0) {
      const prev = cards[targetIndex - 1];
      const prevRight = viewportOffset + prev.trackOffsetLeft + prev.width;
      guideViewportX = (prevRight + targetLeft) / 2;
    } else if (after && targetIndex >= 0 && targetIndex < cards.length - 1) {
      const next = cards[targetIndex + 1];
      const nextLeft = viewportOffset + next.trackOffsetLeft;
      guideViewportX = (targetRight + nextLeft) / 2;
    }

    guideViewportX = Math.max(frameRect.left + 8, Math.min(frameRect.right - 8, guideViewportX));
    const relLeft = guideViewportX - stageRect.left;

    insertionGuide.style.transform = `translate3d(${Math.round(relLeft)}px, 0, 0)`;
    insertionGuide.hidden = false;

    if (guideLabelEl) {
      const minLeft = frameRect.left - stageRect.left + halfLabel;
      const maxLeft = frameRect.right - stageRect.left - halfLabel;
      const clampedX = Math.max(minLeft, Math.min(maxLeft, relLeft));
      const shiftPx = Math.round(clampedX - relLeft);
      guideLabelEl.style.transform =
        shiftPx === 0
          ? 'translateX(-50%)'
          : `translate3d(calc(-50% + ${shiftPx}px), 0, 0)`;
    }
  }

  /**
   * 1フレームにつき最大1回実行される描画＆オートスクロール更新ステップ
   */
  function stepDragFrame() {
    if (!dragSession) return;
    dragSession.rafId = 0;

    const session = dragSession;
    const { latestX: clientX, latestY: clientY } = session;

    if (!session.started) {
      if (Math.hypot(clientX - session.startX, clientY - session.startY) < 6) {
        return;
      }
      session.started = true;
      onDragStart();

      const rect = session.sourceCard.getBoundingClientRect();
      session.offsetX = session.startX - rect.left;
      session.offsetY = session.startY - rect.top;

      const ghost = session.sourceCard.cloneNode(true);
      ghost.classList.remove('is-editing', 'drag-origin');
      ghost.classList.add('drag-floating-ghost');
      ghost.removeAttribute('data-drag');
      ghost.removeAttribute('data-drop');
      ghost.style.width = `${rect.width}px`;
      ghost.style.height = `${rect.height}px`;
      document.body.appendChild(ghost);
      session.ghostEl = ghost;

      session.sourceCard.classList.add('drag-origin');
      document.body.classList.add('is-card-dragging');

      // ドラッグ開始時に全座標キャッシュを1回だけ構築
      cacheGeometrySnapshot(session);
    } else if (session.needsRecache) {
      cacheGeometrySnapshot(session);
    }

    const gx = clientX - session.offsetX;
    const gy = clientY - session.offsetY;
    session.ghostEl.style.transform = `translate3d(${Math.round(gx)}px, ${Math.round(gy)}px, 0)`;

    const { cache } = session;
    let autoScrollVelocity = 0;
    if (clientX > cache.frameRect.right - 36) {
      autoScrollVelocity = 14;
    } else if (clientX < cache.frameRect.left + 36) {
      autoScrollVelocity = -14;
    }

    let didAutoScroll = false;
    if (autoScrollVelocity !== 0 && cache.maxScrollLeft > 0) {
      const nextScroll = Math.max(
        0,
        Math.min(cache.maxScrollLeft, cache.currentScrollLeft + autoScrollVelocity)
      );
      if (nextScroll !== cache.currentScrollLeft) {
        cache.currentScrollLeft = nextScroll;
        monitorTrack.scrollLeft = nextScroll;
        didAutoScroll = true;
      }
    }

    const pos = computeDropPositionCached(cache, clientX, clientY, session.draggedId);
    session.lastPos = pos;
    if (pos?.valid) {
      showDropGuideCached(cache, pos.targetIndex, pos.after);
    } else {
      clearDropGuide();
    }

    // 画面端にポインターが滞在中でまだスクロール余地がある場合は次フレームも滑らかに継続する
    if (didAutoScroll && !session.rafId) {
      session.rafId = requestAnimationFrame(stepDragFrame);
    }
  }

  function scheduleDragFrame() {
    if (!dragSession || dragSession.rafId) return;
    dragSession.rafId = requestAnimationFrame(stepDragFrame);
  }

  function onWindowResizeDuringDrag() {
    if (dragSession && dragSession.started) {
      dragSession.needsRecache = true;
      scheduleDragFrame();
    }
  }

  function onTrackScrollDuringDrag() {
    // ユーザーホイール等でスクロール量が変化した場合も scrollLeft プロパティのみ同期する
    if (dragSession?.cache) {
      dragSession.cache.currentScrollLeft = monitorTrack.scrollLeft;
    }
  }

  function cleanupDragSession(commit) {
    if (!dragSession) return;
    const session = dragSession;
    dragSession = null;

    if (session.rafId) {
      cancelAnimationFrame(session.rafId);
      session.rafId = 0;
    }

    window.removeEventListener('pointermove', onCardPointerMove);
    window.removeEventListener('pointerup', onCardPointerUp);
    window.removeEventListener('pointercancel', onCardPointerCancel);
    window.removeEventListener('keydown', onCardDragKeyDown);
    window.removeEventListener('resize', onWindowResizeDuringDrag);
    monitorTrack.removeEventListener('scroll', onTrackScrollDuringDrag);

    if (session.started) {
      suppressClickUntil = performance.now() + 220;
      session.ghostEl?.remove();
      session.sourceCard?.classList.remove('drag-origin');
      document.body.classList.remove('is-card-dragging');
      clearDropGuide();

      if (commit && session.lastPos?.valid) {
        onReorder(session.lastPos.from, session.lastPos.dest);
      }
    }
    onDragEnd();
  }

  function onCardPointerMove(moveEvent) {
    if (!dragSession) return;
    dragSession.latestX = moveEvent.clientX;
    dragSession.latestY = moveEvent.clientY;
    scheduleDragFrame();
  }

  function onCardPointerUp(upEvent) {
    if (dragSession && dragSession.started && dragSession.cache) {
      // ドロップ確定瞬間の最終ポインター座標で位置を確定する
      dragSession.lastPos = computeDropPositionCached(
        dragSession.cache,
        upEvent.clientX,
        upEvent.clientY,
        dragSession.draggedId
      );
    }
    cleanupDragSession(true);
  }

  function onCardPointerCancel() {
    cleanupDragSession(false);
  }

  function onCardDragKeyDown(e) {
    if (e.key === 'Escape') {
      cleanupDragSession(false);
    }
  }

  monitorTrack.addEventListener('pointerdown', (downEvent) => {
    if (downEvent.button !== 0) return;
    const card = downEvent.target.closest('.canvas-card[data-drag]');
    if (!card) return;
    if (isResizing() || downEvent.target.closest('[data-resize], button')) {
      return;
    }

    dragSession = {
      draggedId: card.dataset.drag,
      sourceCard: card,
      startX: downEvent.clientX,
      startY: downEvent.clientY,
      latestX: downEvent.clientX,
      latestY: downEvent.clientY,
      offsetX: 0,
      offsetY: 0,
      started: false,
      ghostEl: null,
      lastPos: null,
      cache: null,
      needsRecache: false,
      rafId: 0,
    };

    window.addEventListener('pointermove', onCardPointerMove);
    window.addEventListener('pointerup', onCardPointerUp);
    window.addEventListener('pointercancel', onCardPointerCancel);
    window.addEventListener('keydown', onCardDragKeyDown);
    window.addEventListener('resize', onWindowResizeDuringDrag);
    monitorTrack.addEventListener('scroll', onTrackScrollDuringDrag, { passive: true });
  });

  return {
    isDragging: () => dragSession !== null,
    isClickSuppressed: () => performance.now() < suppressClickUntil,
    cancel: () => cleanupDragSession(false),
  };
}

// =========================================================
// 2. 操作パネル編集ポップオーバー内 6行の上下 D&D 並び替え
// =========================================================

/**
 * 操作パネル編集リスト（.panel-check-list）に開始時座標キャッシュ付きの上下 D&D を接続する
 * @param {object} options
 * @param {HTMLElement} options.listEl
 * @param {HTMLElement} options.dropLineEl
 * @param {() => object} options.getState
 * @param {(cleanupFn: ((commit: boolean) => void) | null) => void} options.setActiveCleanup
 * @param {(untilTimestamp: number) => void} options.setSuppressRowClickUntil
 * @param {(fromIndex: number, destIndex: number) => void} options.onReorderRows
 */
export function attachPanelRowDragEvents({
  listEl,
  dropLineEl,
  getState,
  setActiveCleanup,
  setSuppressRowClickUntil,
  onReorderRows,
}) {
  listEl.addEventListener('pointerdown', (downEvent) => {
    if (downEvent.button !== 0) return;
    const row = downEvent.target.closest('.panel-check-row');
    if (!row) return;
    if (downEvent.target.closest('input, select')) return;

    const draggedKey = row.dataset.panelKey;
    const startX = downEvent.clientX;
    const startY = downEvent.clientY;
    let latestX = startX;
    let latestY = startY;
    let started = false;
    let ghost = null;
    let offsetX = 0;
    let offsetY = 0;
    let lastPos = null;
    let cachedMetrics = null;
    let rafId = 0;

    /**
     * ドラッグ開始時に 1 回だけリストと全6行の Y 座標をキャッシュする
     */
    const captureRowMetrics = () => {
      const listRect = listEl.getBoundingClientRect();
      const rowEls = Array.from(listEl.querySelectorAll('.panel-check-row'));
      const rows = rowEls.map((r) => {
        const b = r.getBoundingClientRect();
        return {
          key: r.dataset.panelKey,
          top: b.top,
          bottom: b.bottom,
          height: b.height,
          midY: b.top + b.height / 2,
        };
      });
      cachedMetrics = { listTop: listRect.top, rows };
    };

    /**
     * キャッシュ済み行座標のみからドロップ先インデックスとガイド線 Y 位置を計算する（DOM 計測 0 回）
     */
    const computePanelDropCached = (clientY) => {
      if (!cachedMetrics || !cachedMetrics.rows.length) return null;
      const { rows } = cachedMetrics;
      let targetIdx = rows.findIndex((r) => clientY < r.midY);
      if (targetIdx === -1) {
        targetIdx = rows.length - 1;
      }
      const target = rows[targetIdx];
      const after = clientY >= target.midY;

      const order = getState().panelItems.map((x) => x.id);
      const from = order.indexOf(draggedKey);
      const to = order.indexOf(target.key);
      const dest = to + (after ? 1 : 0) - (from < to ? 1 : 0);
      return {
        targetIdx,
        after,
        from,
        dest,
        valid: from >= 0 && to >= 0 && from !== to && dest !== from,
      };
    };

    const stepRowDragFrame = () => {
      rafId = 0;
      if (!started) {
        if (Math.hypot(latestX - startX, latestY - startY) < 5) return;
        started = true;
        const rect = row.getBoundingClientRect();
        offsetX = startX - rect.left;
        offsetY = startY - rect.top;

        captureRowMetrics();

        ghost = row.cloneNode(true);
        ghost.classList.add('panel-row-ghost');
        ghost.style.width = `${rect.width}px`;
        ghost.style.height = `${rect.height}px`;
        document.body.appendChild(ghost);
        row.classList.add('panel-row-origin');
        document.body.classList.add('is-card-dragging');
      }

      ghost.style.transform = `translate3d(${Math.round(latestX - offsetX)}px, ${Math.round(latestY - offsetY)}px, 0)`;

      const pos = computePanelDropCached(latestY);
      lastPos = pos;
      if (pos?.valid && cachedMetrics) {
        const { listTop, rows } = cachedMetrics;
        const target = rows[pos.targetIdx];
        let lineY = pos.after ? target.bottom + 3 : target.top - 3;
        if (!pos.after && pos.targetIdx > 0) {
          lineY = (rows[pos.targetIdx - 1].bottom + target.top) / 2;
        } else if (pos.after && pos.targetIdx >= 0 && pos.targetIdx < rows.length - 1) {
          lineY = (target.bottom + rows[pos.targetIdx + 1].top) / 2;
        }
        const relY = Math.round((lineY - listTop) * 10) / 10;
        dropLineEl.style.transform = `translate3d(0, ${relY}px, 0) translateY(-50%)`;
        dropLineEl.hidden = false;
      } else {
        dropLineEl.hidden = true;
      }
    };

    const onMove = (moveEvent) => {
      latestX = moveEvent.clientX;
      latestY = moveEvent.clientY;
      if (!rafId) {
        rafId = requestAnimationFrame(stepRowDragFrame);
      }
    };

    const onRowKeyDown = (keyEvent) => {
      if (keyEvent.key === 'Escape') {
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        cleanup(false);
      }
    };

    const cleanup = (commit) => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onRowKeyDown, true);
      setActiveCleanup(null);

      if (started) {
        setSuppressRowClickUntil(performance.now() + 200);
        ghost?.remove();
        row.classList.remove('panel-row-origin');
        document.body.classList.remove('is-card-dragging');
        dropLineEl.hidden = true;

        if (commit && lastPos?.valid) {
          onReorderRows(lastPos.from, lastPos.dest);
        }
      }
    };

    const onUp = (upEvent) => {
      if (started && cachedMetrics) {
        lastPos = computePanelDropCached(upEvent.clientY);
      }
      cleanup(true);
    };
    const onCancel = () => cleanup(false);

    setActiveCleanup(cleanup);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onRowKeyDown, true);
  });
}

// =========================================================
// 3. 個別調整モード時のカード右端ドラッグ幅リサイズコントローラー
// =========================================================

/**
 * 個別幅ドラッグリサイズ管理コントローラーを生成する
 * @param {object} options
 * @param {() => object} options.getState
 * @param {() => number} options.getColScale
 * @param {() => string | null} options.getActivePopoverItemId
 * @param {() => void} options.onLiveCapacityUpdate - ドラッグ中に幅が4px単位で変化した際の容量バー即時更新
 * @param {() => void} options.onResizeEnd - ドロップ完了・キャンセル時の保存＆インプレース確定
 */
export function createColumnResizeController({
  getState,
  getColScale,
  getActivePopoverItemId,
  onLiveCapacityUpdate,
  onResizeEnd,
}) {
  let activeCleanup = null;

  /**
   * カード右端のリサイズハンドルにイベントを付与する
   * 幅モード切替後でも常に最新の論理幅から開始できるよう cardEl.dataset.logicalWidth を参照する
   */
  function attachColumnResizeEvents(handleEl, item, cardEl) {
    handleEl.addEventListener('pointerdown', (downEvent) => {
      const state = getState();
      if (state.mode !== 'individual' || downEvent.button !== 0) return;
      downEvent.preventDefault();
      downEvent.stopPropagation();

      try {
        handleEl.setPointerCapture(downEvent.pointerId);
      } catch (_) {}

      handleEl.classList.add('is-resizing');
      const startX = downEvent.clientX;
      let latestX = startX;
      let rafId = 0;

      // cardEl.dataset.logicalWidth から最新の論理幅を参照する（フォールバックとして item.width）
      const datasetLogicalW = Number(cardEl.dataset.logicalWidth);
      const baseWidth =
        (Number.isFinite(datasetLogicalW) && datasetLogicalW > 0
          ? datasetLogicalW
          : Number(item.width)) || LIMITS.DEFAULT_WIDTH;

      const gripLabel = cardEl.querySelector('.grip-label');
      // ポップオーバー幅入力欄の DOM 参照をドラッグ開始時に 1 回だけキャッシュする
      const cachedPopWidthInput =
        getActivePopoverItemId() === item.id ? document.getElementById('popoverWidthInput') : null;

      const applyWidthAtClientX = (clientX) => {
        const colScale = getColScale() || 0.58;
        const deltaScreen = clientX - startX;
        const deltaLogical = Math.round(deltaScreen / colScale / 4) * 4;
        const nextWidth = clampInt(
          baseWidth + deltaLogical,
          LIMITS.MIN_WIDTH,
          LIMITS.MAX_INDIVIDUAL_WIDTH,
          LIMITS.DEFAULT_WIDTH
        );

        // 4px丸めで前回値から変化していないフレームは DOM 書込・容量計算を完全スキップする
        if (nextWidth === item.width) return;

        item.width = nextWidth;
        cardEl.dataset.logicalWidth = String(nextWidth);

        const nextVisualW = Math.max(MIN_COLUMN_VISUAL_WIDTH, Math.round(nextWidth * colScale));
        cardEl.style.width = `${nextVisualW}px`;
        if (gripLabel) {
          gripLabel.textContent = `${nextWidth}px`;
        }

        if (cachedPopWidthInput && getActivePopoverItemId() === item.id) {
          cachedPopWidthInput.value = String(nextWidth);
        }

        onLiveCapacityUpdate();
      };

      const onMove = (moveEvent) => {
        latestX = moveEvent.clientX;
        if (rafId) return;
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          applyWidthAtClientX(latestX);
        });
      };

      const onResizeKeyDown = (keyEvent) => {
        if (keyEvent.key === 'Escape') {
          keyEvent.preventDefault();
          keyEvent.stopPropagation();
          finishResize(false);
        }
      };

      const finishResize = (commit) => {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        if (activeCleanup === finishResize) {
          activeCleanup = null;
        }
        handleEl.classList.remove('is-resizing');
        handleEl.removeEventListener('pointermove', onMove);
        handleEl.removeEventListener('pointerup', onUp);
        handleEl.removeEventListener('pointercancel', onCancel);
        window.removeEventListener('keydown', onResizeKeyDown, true);

        if (commit) {
          // 未処理の最終座標があれば確定反映する
          applyWidthAtClientX(latestX);
        } else {
          item.width = baseWidth;
          cardEl.dataset.logicalWidth = String(baseWidth);
        }

        // フル renderCanvas() を呼ばず、インプレース更新＋保存のみで確定する
        onResizeEnd();
      };

      const onUp = (upEvent) => {
        latestX = upEvent.clientX;
        finishResize(true);
      };
      const onCancel = () => finishResize(false);

      activeCleanup = finishResize;
      handleEl.addEventListener('pointermove', onMove);
      handleEl.addEventListener('pointerup', onUp);
      handleEl.addEventListener('pointercancel', onCancel);
      window.addEventListener('keydown', onResizeKeyDown, true);
    });
  }

  return {
    attachColumnResizeEvents,
    isResizing: () => activeCleanup !== null,
    cancel: () => {
      if (typeof activeCleanup === 'function') {
        activeCleanup(false);
      }
    },
  };
}
