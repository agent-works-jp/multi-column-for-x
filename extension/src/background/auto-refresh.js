/**
 * chrome.alarms による自動更新スケジュール管理
 * - chrome.storage.session を単一の情報源（Single Source of Truth）とします。
 * - MV3 Service Worker の 30 秒強制停止やアラーム消失に耐えるフェイルセーフ予約・期限切れ自己修復を備えます。
 * - 一時的な通信エラーでは即座に停止せず、3回連続失敗時に自動停止します。
 */

import { ALARM_NAME, SESSION_KEYS } from '../shared/constants.js';
import { t } from '../shared/i18n.js';

const MAX_CONSECUTIVE_FAILURES = 3;
/** アラーム発火予定からこの時間を過ぎても実アラームが存在しない場合は期限切れとみなす（60秒） */
const EXPIRED_GRACE_MS = 60000;

/** 自動更新フィードバックをタイムスタンプ・エラーフラグ付き形式で session に保存する */
async function writeAutoFeedback(text, isError = false) {
  await chrome.storage.session.set({
    [SESSION_KEYS.AUTO_FEEDBACK]: {
      text,
      ts: Date.now(),
      isError: Boolean(isError),
    },
  });
}

/**
 * 現在の自動更新状態を取得する。
 * nextAt から 60 秒以上超過しているにもかかわらず chrome.alarms 上に実アラームが存在しない場合は、
 * MV3 Service Worker 停止等による期限切れゾンビ状態とみなしてクリアします。
 */
export async function getAutoRefreshState() {
  const data = await chrome.storage.session.get(SESSION_KEYS.AUTO_REFRESH);
  const state = data[SESSION_KEYS.AUTO_REFRESH] || null;
  if (!state) return null;

  if (typeof state.nextAt === 'number' && state.nextAt < Date.now() - EXPIRED_GRACE_MS) {
    const alarm = chrome.alarms ? await chrome.alarms.get(ALARM_NAME) : null;
    if (!alarm) {
      await clearAutoRefresh();
      return null;
    }
  }

  return state;
}

/** 自動更新を完全に停止・クリアする */
export async function clearAutoRefresh() {
  if (chrome.alarms) {
    await chrome.alarms.clear(ALARM_NAME);
  }
  await chrome.storage.session.remove(SESSION_KEYS.AUTO_REFRESH);
}

/** 次回アラームを予約し、session へ状態を保存する */
export async function scheduleAutoRefresh(intervalSec, ownerTabId, consecutiveFailures = 0) {
  if (!chrome.alarms) {
    throw new Error(t('bg_auto_err_alarms_unavailable'));
  }
  const nextState = {
    interval: intervalSec,
    owner: ownerTabId,
    nextAt: Date.now() + intervalSec * 1000,
    consecutiveFailures,
  };
  await chrome.storage.session.set({ [SESSION_KEYS.AUTO_REFRESH]: nextState });
  await chrome.alarms.create(ALARM_NAME, { when: nextState.nextAt });
  return nextState;
}

/** 操作パネルからの要求で自動更新を開始する（キャンセル競合防止・旧フィードバック消去付き） */
export async function startAutoRefresh(
  senderTabId,
  settings,
  aliveRecords,
  { isCancelled = () => false } = {}
) {
  if (isCancelled()) {
    return { ok: false, error: t('bg_auto_err_stopped') };
  }

  const panelRecord = aliveRecords.find((r) => r.kind === 'panel' && r.tabId === senderTabId);
  const hasXColumn = aliveRecords.some((r) => r.kind === 'x');
  const panelEnabled = settings.items.some((x) => x.type === 'panel' && x.enabled);
  const autoItemEnabled = settings.panelItems.some((x) => x.id === 'autoRefresh' && x.enabled);

  if (!panelRecord || !hasXColumn || !panelEnabled || !autoItemEnabled) {
    return { ok: false, error: t('bg_auto_err_no_panel_or_col') };
  }

  // 新規開始時に前回の古い自動更新フィードバックをクリアする
  await chrome.storage.session.remove(SESSION_KEYS.AUTO_FEEDBACK);

  // await 直後・アラーム予約直前にもキャンセル世代を再確認してゾンビ復活を防ぐ
  if (isCancelled()) {
    return { ok: false, error: t('bg_auto_err_stopped') };
  }

  const state = await scheduleAutoRefresh(settings.refresh, panelRecord.tabId, 0);
  if (isCancelled()) {
    await clearAutoRefresh();
    return { ok: false, error: t('bg_auto_err_stopped') };
  }

  return { ok: true, autoRefresh: state };
}

/** 設定変更時に自動更新の稼働・間隔を同期する */
export async function syncAutoRefreshWithSettings(settings) {
  const current = await getAutoRefreshState();
  if (!current || !settings) return;

  const panelEnabled = settings.items.some((x) => x.type === 'panel' && x.enabled);
  const autoItemEnabled = settings.panelItems.some((x) => x.id === 'autoRefresh' && x.enabled);

  if (!panelEnabled || !autoItemEnabled) {
    await clearAutoRefresh();
    return;
  }

  if (settings.refresh !== current.interval) {
    await scheduleAutoRefresh(settings.refresh, current.owner, current.consecutiveFailures || 0);
  }
}

/** 操作パネルまたは X カラムがすべて閉じられた場合、自動更新を停止する */
export async function checkAutoRefreshOwner(aliveRecords) {
  const current = await getAutoRefreshState();
  if (!current) return;

  const ownerAlive = aliveRecords.some((r) => r.kind === 'panel' && r.tabId === current.owner);
  const hasXColumn = aliveRecords.some((r) => r.kind === 'x');

  if (!ownerAlive || !hasXColumn) {
    await clearAutoRefresh();
  }
}

/**
 * アラーム発火時の自動更新ハンドラ
 * - MV3 Service Worker の 30 秒停止対策として、runReload() 実行前に仮の次回フェイルセーフアラームを先行予約し、
 *   完了後に正式なスケジュールで上書きします。
 * - 各 await 直後に isCancelled() を再確認し、STOP_AUTO_REFRESH 後のゾンビ復活を防ぎます。
 */
export async function handleAutoRefreshAlarm({
  readSettings,
  getAliveRecords,
  runReload,
  isCancelled,
}) {
  const state = await getAutoRefreshState();
  if (!state || isCancelled()) return;

  const alive = await getAliveRecords();
  await checkAutoRefreshOwner(alive);
  if (isCancelled() || !(await getAutoRefreshState())) return;

  const settings = await readSettings();
  if (isCancelled() || !(await getAutoRefreshState())) return;

  const panelEnabled = settings.items.some((x) => x.type === 'panel' && x.enabled);
  const autoItemEnabled = settings.panelItems.some((x) => x.id === 'autoRefresh' && x.enabled);

  if (!panelEnabled || !autoItemEnabled) {
    await clearAutoRefresh();
    return;
  }

  // MV3 SW 30秒停止対策：更新処理中に SW が強制停止されても次回アラームが途切れないよう仮予約を先に入れる
  if (isCancelled()) return;
  await scheduleAutoRefresh(settings.refresh, state.owner, state.consecutiveFailures || 0);
  if (isCancelled()) {
    await clearAutoRefresh();
    return;
  }

  const result = await runReload();
  if (isCancelled()) {
    await clearAutoRefresh();
    return;
  }
  if (!(await getAutoRefreshState())) return;

  if (result.ok && result.count > 0) {
    const feedbackText = result.warning || t('bg_auto_fb_reloaded', [result.count]);
    await writeAutoFeedback(feedbackText, false);
    if (isCancelled() || !(await getAutoRefreshState())) {
      if (isCancelled()) await clearAutoRefresh();
      return;
    }
    await scheduleAutoRefresh(settings.refresh, state.owner, 0);
    if (isCancelled()) {
      await clearAutoRefresh();
    }
    return;
  }

  // 一時失敗時のリトライ耐性（3回連続失敗時のみ自動停止）
  const failures = (state.consecutiveFailures || 0) + 1;
  if (failures >= MAX_CONSECUTIVE_FAILURES) {
    await clearAutoRefresh();
    await writeAutoFeedback(
      t('bg_auto_fb_stopped_failures', [
        MAX_CONSECUTIVE_FAILURES,
        result.error || t('bg_auto_fb_unknown_detail'),
      ]),
      true
    );
  } else {
    await writeAutoFeedback(
      t('bg_auto_fb_retry', [failures, MAX_CONSECUTIVE_FAILURES]),
      true
    );
    if (isCancelled() || !(await getAutoRefreshState())) {
      if (isCancelled()) await clearAutoRefresh();
      return;
    }
    await scheduleAutoRefresh(settings.refresh, state.owner, failures);
    if (isCancelled()) {
      await clearAutoRefresh();
    }
  }
}
