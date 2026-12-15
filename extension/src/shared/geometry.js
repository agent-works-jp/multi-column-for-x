/**
 * ウィンドウ配置のジオメトリ計算および OS 実測幅の再配分ロジック
 * Chrome API に依存しない純粋関数のため、Node.js から直接単体テスト可能です。
 */

import { LIMITS } from './constants.js';
import { t } from './i18n.js';

/**
 * 指定された作業領域サイズ（W x H）に対する各ウィンドウの配置を計算する。
 *
 * @param {object} settings - 正規化済みの設定オブジェクト
 * @param {number} areaWidth - ディスプレイ作業領域の横幅 (px)
 * @param {number} areaHeight - ディスプレイ作業領域の高さ (px)
 */
export function calculateGeometry(settings, areaWidth, areaHeight) {
  const activeItems = settings.items.filter((item) => item.enabled);
  const xColumnsCount = activeItems.filter((item) => item.type !== 'panel').length;
  const hasPanel = activeItems.some((item) => item.type === 'panel');
  const margin = Math.max(0, Number(settings.margin) || 0);
  const gap = Number(settings.gap) || 0;
  const totalGap = Math.max(0, activeItems.length - 1) * gap;
  const availableForX =
    areaWidth - 2 * margin - totalGap - (hasPanel ? LIMITS.PANEL_WIDTH : 0);

  // 均等幅モード時のベース幅を算出
  const equalBaseWidth =
    settings.mode === 'equal'
      ? Math.min(
          LIMITS.MAX_WIDTH,
          Math.max(LIMITS.MIN_WIDTH, Math.floor(availableForX / Math.max(1, xColumnsCount)))
        )
      : settings.width;

  const widths = activeItems.map((item) => {
    if (item.type === 'panel') return LIMITS.PANEL_WIDTH;
    if (settings.mode === 'individual') return item.width;
    return equalBaseWidth;
  });

  // 均等幅モードの余りピクセルを左から順に 1px ずつ配分
  if (
    settings.mode === 'equal' &&
    xColumnsCount > 0 &&
    availableForX >= LIMITS.MIN_WIDTH * xColumnsCount &&
    equalBaseWidth < LIMITS.MAX_WIDTH
  ) {
    let extra = availableForX - equalBaseWidth * xColumnsCount;
    for (let i = 0; i < activeItems.length && extra > 0; i++) {
      if (activeItems[i].type !== 'panel' && widths[i] < LIMITS.MAX_WIDTH) {
        widths[i]++;
        extra--;
      }
    }
  }

  const used = widths.reduce((sum, w) => sum + w, 0) + totalGap;
  const remaining = areaWidth - 2 * margin - used;
  const alignRatio = settings.align === 'center' ? 0.5 : settings.align === 'right' ? 1 : 0;
  // 中央・右寄せの初期オフセットを整数化し、負座標モニターとの丸め非対称を防ぐ
  let cursorX = margin + Math.floor(Math.max(0, remaining) * alignRatio);

  const placedItems = activeItems.map((item, idx) => {
    const w = widths[idx];
    const placed = { ...item, w, x: cursorX };
    cursorX += w + gap;
    return placed;
  });

  return {
    W: areaWidth,
    H: areaHeight,
    used,
    remaining,
    activeItems,
    items: placedItems,
  };
}

/**
 * 実際のディスプレイ作業領域（left, top, width, height）にマッピングした配置計画を作成する。
 *
 * @param {object} settings - 正規化済み設定
 * @param {{ left: number, top: number, width: number, height: number }} workArea - ディスプレイ作業領域
 */
export function buildLayoutPlan(settings, workArea) {
  const geo = calculateGeometry(settings, workArea.width, workArea.height);
  if (geo.remaining < 0) {
    throw new Error(t('bg_geo_err_overflow'));
  }
  if (!geo.items.some((item) => item.type !== 'panel')) {
    throw new Error(t('bg_geo_err_no_columns'));
  }
  return geo.items.map((item) => ({
    ...item,
    rect: {
      left: workArea.left + Math.round(item.x),
      top: workArea.top,
      width: item.w,
      height: workArea.height,
    },
  }));
}

/**
 * 均等モードで OS 最小幅制約を受けたスロットを維持しつつ、残りの X カラムへ幅を再配分する（ウォーターフィル方式）。
 *
 * @param {Array<{ type: string, minWidth: number, targetWidth: number, present: boolean }>} slots
 * @param {number} budget - 全ウィンドウに割り当て可能な合計幅
 * @returns {number[]} 各スロットの新しい目標幅
 */
export function computeWaterFillWidths(slots, budget) {
  const safeBudget = Number(budget) || 0;
  const widths = slots.map((slot) => {
    const minWidth = Number(slot.minWidth) || 0;
    const targetWidth = Number(slot.targetWidth) || 0;
    if (slot.type === 'panel' || !slot.present) {
      return Math.max(minWidth, targetWidth);
    }
    return Math.max(LIMITS.MIN_WIDTH, minWidth);
  });

  let remaining = safeBudget - widths.reduce((sum, w) => sum + w, 0);

  while (remaining > 0) {
    const candidates = slots
      .map((slot, index) => ({ slot, index }))
      .filter(({ slot, index }) => slot.present && slot.type !== 'panel' && widths[index] < LIMITS.MAX_WIDTH);

    if (candidates.length === 0) break;

    const lowest = Math.min(...candidates.map(({ index }) => widths[index]));
    const lowestGroup = candidates.filter(({ index }) => widths[index] === lowest);

    for (const { index } of lowestGroup) {
      if (remaining <= 0) break;
      widths[index]++;
      remaining--;
    }
  }

  return widths;
}

/**
 * 個別幅モードで OS 最小幅制約により合計幅が作業領域を超過した際、
 * 各カラムの指定幅バランスを保ったまま超過分のみを按分縮小する。
 *
 * @param {Array<{ type: string, minWidth: number, targetWidth: number, present: boolean }>} slots
 * @param {number} budget - 全ウィンドウに割り当て可能な合計幅
 * @returns {number[]} 各スロットの新しい目標幅
 */
export function computeIndividualShrinkWidths(slots, budget) {
  const safeBudget = Number(budget) || 0;
  const floors = slots.map((slot) => {
    const minWidth = Number(slot.minWidth) || 0;
    const targetWidth = Number(slot.targetWidth) || 0;
    if (slot.type === 'panel' || !slot.present) {
      return Math.max(minWidth, targetWidth);
    }
    return Math.max(LIMITS.MIN_WIDTH, minWidth);
  });

  const widths = slots.map((slot, index) => {
    if (slot.type === 'panel' || !slot.present) {
      return floors[index];
    }
    const targetWidth = Math.round(Number(slot.targetWidth) || LIMITS.DEFAULT_WIDTH);
    return Math.max(floors[index], Math.min(LIMITS.MAX_INDIVIDUAL_WIDTH, targetWidth));
  });

  const excess = widths.reduce((sum, w) => sum + w, 0) - safeBudget;
  if (excess <= 0) return widths;

  const totalSlack = widths.reduce((sum, w, i) => sum + (w - floors[i]), 0);
  if (totalSlack <= 0 || excess >= totalSlack) return floors;

  // 各カラムの縮小余地（width - floor）の比率に応じて超過分を按分し、数pxの端数は広いカラムから調整する
  for (let i = 0; i < widths.length; i++) {
    const slack = widths[i] - floors[i];
    if (slack > 0) {
      widths[i] -= Math.min(slack, Math.floor((excess * slack) / totalSlack));
    }
  }

  let rem = widths.reduce((sum, w) => sum + w, 0) - safeBudget;
  while (rem > 0) {
    let widestIdx = -1;
    for (let i = 0; i < widths.length; i++) {
      if (widths[i] > floors[i] && (widestIdx === -1 || widths[i] > widths[widestIdx])) {
        widestIdx = i;
      }
    }
    if (widestIdx === -1) break;
    widths[widestIdx]--;
    rem--;
  }

  return widths;
}

/**
 * OS の実測幅（特に Windows の Chrome ポップアップ最小幅）を踏まえて、
 * 各ウィンドウが作業領域内に収まり、重なりや埋没を最小限にする最終座標を計算する。
 *
 * @param {Array<{ id: string, title: string, type: string, plannedWidth: number, observedWidth: number }>} observedSlots
 * @param {object} settings
 * @param {{ left: number, top: number, width: number, height: number }} workArea
 */
export function rebalanceWithObservedWidths(observedSlots, settings, workArea) {
  if (!Array.isArray(observedSlots) || observedSlots.length === 0) {
    return { placements: [], overflowPx: 0 };
  }

  const gap = Number(settings?.gap) || 0;
  const margin = Math.max(0, Number(settings?.margin) || 0);
  const widths = observedSlots.map((slot) => Math.max(1, Math.round(Number(slot.observedWidth) || 0)));
  const totalGap = Math.max(0, observedSlots.length - 1) * gap;
  const used = widths.reduce((sum, w) => sum + w, 0) + totalGap;
  const free = workArea.width - 2 * margin - used;
  const overflowPx = free < 0 ? -free : 0;
  const alignRatio = settings?.align === 'center' ? 0.5 : settings?.align === 'right' ? 1 : 0;

  // 超過時はまず画面端の実効マージンまで余白を縮小して作業領域を広げる
  const effMargin = free < 0
    ? Math.max(0, Math.floor((workArea.width - used) / 2))
    : margin;
  const lo = workArea.left + effMargin;
  const hi = workArea.left + workArea.width - effMargin;
  const span = Math.max(0, hi - lo);

  let leftCoords;

  if (used <= span) {
    // 通常時、または端マージンの縮小だけで重ならずに全ウィンドウが収まる場合
    let cursor = lo + Math.floor(Math.max(0, span - used) * alignRatio);
    leftCoords = widths.map((w) => {
      const maxLeft = Math.max(workArea.left, hi - w);
      const clampedLeft = Math.max(lo, Math.min(Math.round(cursor), maxLeft));
      cursor += w + gap;
      return clampedLeft;
    });
  } else if (observedSlots.length === 1) {
    // 単一ウィンドウが作業領域幅を超える場合は左端に固定
    leftCoords = [workArea.left];
  } else {
    // 端マージンを 0 にしても収まらない場合：
    // 全カラム同一座標スタックや幅広カラム隣の狭い操作パネル埋没を防ぐため、
    // 理想右端最大値に基づく比例圧縮と単調増加オフセット（頭出し幅）を組み合わせて配置する
    const count = observedSlots.length;
    const minStep = Math.min(
      36,
      Math.max(16, Math.floor(workArea.width / Math.max(2, count * 2)))
    );

    const idealStarts = [];
    let idealCursor = 0;
    let idealRightMax = 0;
    for (let i = 0; i < count; i++) {
      idealStarts.push(idealCursor);
      idealRightMax = Math.max(idealRightMax, idealCursor + widths[i]);
      idealCursor += Math.max(1, widths[i] + gap);
    }

    // 各ウィンドウが [workArea.left, workArea.left + workArea.width - w] に収まる最大相対座標
    // （単一ウィンドウ自体が workArea.width 以上なら 0 = workArea.left）
    const relMaxes = widths.map((w) => Math.max(0, workArea.width - w));

    // 画面幅内に余白を持てるスロット群に対し、後続が右端クランプで潰れない実効頭出し幅と上限天井を逆算する
    let effStep = minStep;
    let movableSteps = 0;
    for (let j = 1; j < count; j++) {
      if (relMaxes[j] > 0) {
        movableSteps++;
        effStep = Math.min(effStep, Math.max(1, Math.floor(relMaxes[j] / movableSteps)));
      }
    }

    const upperRel = new Array(count);
    let nextCeiling = Infinity;
    for (let i = count - 1; i >= 0; i--) {
      if (relMaxes[i] === 0) {
        // 単体で画面幅超のウィンドウは 0 固定とし、手前のウィンドウの上限は潰さない
        upperRel[i] = 0;
      } else {
        const cap = Number.isFinite(nextCeiling) ? Math.max(0, nextCeiling - effStep) : relMaxes[i];
        upperRel[i] = Math.min(relMaxes[i], cap);
        nextCeiling = upperRel[i];
      }
    }

    const lastWidth = widths[count - 1];
    const factor = workArea.width > lastWidth && idealRightMax > lastWidth
      ? (workArea.width - lastWidth) / Math.max(1, idealRightMax - lastWidth)
      : workArea.width / Math.max(1, idealRightMax);

    leftCoords = new Array(count);
    let lastRel = 0;
    for (let i = 0; i < count; i++) {
      if (relMaxes[i] === 0) {
        leftCoords[i] = workArea.left;
        // lastRel は維持または 0 のままにし、後続の通常幅ウィンドウが右へ頭出しできるようにする
        continue;
      }
      const rawRel = Math.round(idealStarts[i] * factor);
      const minRel = i === 0 ? 0 : Math.min(relMaxes[i], lastRel + effStep);
      const cappedRel = Math.min(rawRel, upperRel[i]);
      const finalRel = Math.max(0, Math.min(relMaxes[i], Math.max(minRel, cappedRel)));
      leftCoords[i] = workArea.left + finalRel;
      lastRel = finalRel;
    }
  }

  const placements = observedSlots.map((slot, idx) => ({
    id: slot.id,
    title: slot.title,
    rect: {
      left: leftCoords[idx],
      top: workArea.top,
      width: widths[idx],
      height: workArea.height,
    },
    widthAdjusted: widths[idx] !== slot.plannedWidth,
  }));

  return {
    used,
    overflowPx,
    placements,
  };
}
