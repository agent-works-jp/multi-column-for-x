/**
 * X ページに対する操作（最上部スクロール・一括更新・ホーム起動時タブ選択）
 */

import { t } from '../shared/i18n.js';
import { isHomeColumn, safeXUrl } from '../shared/settings.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** X のログイン・アカウントロック認証フロー URL 判定用正規表現 */
const AUTH_FLOW_URL_RE = /^https:\/\/x\.com\/(i\/flow\/login|account\/access)/i;

/**
 * 配列要素を指定した最大並列数（ワーカープール方式）で並列処理するヘルパー。
 * - isCancelled が true になった時点で未着手の要素は呼び出さずに即スキップします。
 * - 返却配列は入力 items と同じ順序を保持します。
 */
export async function runWithConcurrency(items, limit, workerFn, { isCancelled = null } = {}) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const concurrency = Math.min(Math.max(1, limit), items.length);
  const results = new Array(items.length);
  let nextIndex = 0;

  const runWorker = async () => {
    while (nextIndex < items.length) {
      if (typeof isCancelled === 'function' && isCancelled()) break;
      const currentIndex = nextIndex++;
      results[currentIndex] = await workerFn(items[currentIndex], currentIndex);
    }
  };

  const workers = [];
  for (let w = 0; w < concurrency; w++) {
    workers.push(runWorker());
  }
  await Promise.all(workers);
  return results;
}

/**
 * ページ内で実行される関数：ホームタイムラインの指定番号タブ（1〜7）を選択・定着させる。
 * - 狭いカラム幅（200〜360px）で横スクロール領域の画面外にある 3〜7 番目のタブも除外せず検出し、
 *   ページ全体の縦スクロールを動かさずに上部タブバーのみ横スクロールして表示位置へ寄せます。
 * - React ハイドレーション未完了時の空振りや、X 本体による初期ロード直後の「おすすめ」への巻き戻しを防ぐため、
 *   リトライ付きクリックと一定時間の定着確認（連続選択状態の監視）を行います。
 */
async function injectedClickHomeTab(tabNumber) {
  if (!Number.isInteger(tabNumber) || tabNumber < 1 || tabNumber > 12) return 'skipped';

  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const isAuthFlowPath = () =>
    location.origin === 'https://x.com' &&
    /^\/(i\/flow\/login|account\/access)(\/|$)/i.test(location.pathname);
  const onHome = () =>
    location.origin === 'https://x.com' && /^\/home\/?$/i.test(location.pathname);

  // 対象要素から上位基準要素まで明示的な非表示（hidden / aria-hidden / display:none / visibility:hidden）がないか判定する。
  // ※ checkVisibility 対応ブラウザでは C++ ネイティブ判定で一発検証し（横スクロール画面外タブも true）、
  //    未対応環境（単体テストモック含む）では従来の getComputedStyle ループへ安全にフォールバックする。
  const isRenderedChain = (el, stopAt) => {
    if (!el) return false;
    for (let cur = el; cur && cur !== stopAt; cur = cur.parentElement) {
      if (cur.hidden || cur.getAttribute('aria-hidden') === 'true') return false;
    }
    if (typeof el.checkVisibility === 'function') {
      return el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true });
    }
    for (let cur = el; cur && cur !== stopAt; cur = cur.parentElement) {
      const style = getComputedStyle(cur);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
    }
    return true;
  };

  const getPrimaryRoot = () =>
    document.querySelector('[data-testid="primaryColumn"]') ||
    document.querySelector('main');

  // ホーム上部のタブバーと指定番号のタブ要素を取得する（言語や他拡張によるタブ非表示にも耐える構造判定）
  const inspectHomeTabs = () => {
    const primary = getPrimaryRoot();
    if (!primary) return { primary: null, list: null, tabs: [], target: null };

    const rawLists = [...primary.querySelectorAll('[role="tablist"]')].filter(
      (list) =>
        !list.closest(
          'article, [data-testid="tweet"], [data-testid="sidebarColumn"], [role="dialog"], [aria-hidden="true"]'
        ) && isRenderedChain(list, primary.parentElement)
    );
    if (!rawLists.length) return { primary, list: null, tabs: [], target: null };

    const candidates = [];
    for (const list of rawLists) {
      const tabs = [...list.querySelectorAll('[role="tab"]')].filter(
        (tab) => tab.closest('[role="tablist"]') === list && isRenderedChain(tab, list)
      );
      if (tabs.length < 1) continue;
      const hasScrollSnap =
        list.matches('[data-testid="ScrollSnap-List"]') ||
        Boolean(list.querySelector('[data-testid="ScrollSnap-List"]')) ||
        Boolean(list.closest('[data-testid="ScrollSnap-List"]'));
      candidates.push({ list, tabs, hasScrollSnap, top: 0 });
    }

    if (!candidates.length) return { primary, list: null, tabs: [], target: null };

    // 候補が1件のみ、または ScrollSnap-List 単独優先で決まる場合は getBoundingClientRect() を呼ばず遅延評価する
    let chosen = null;
    if (candidates.length === 1) {
      chosen = candidates[0];
    } else {
      const snapCandidates = candidates.filter((c) => c.hasScrollSnap);
      const pool = snapCandidates.length > 0 ? snapCandidates : candidates;
      if (pool.length === 1) {
        chosen = pool[0];
      } else {
        for (const c of pool) {
          c.top = c.list.getBoundingClientRect().top;
        }
        pool.sort((a, b) => a.top - b.top);
        chosen = pool[0];
      }
    }

    const tab = chosen.tabs[tabNumber - 1] || null;
    const usable =
      tab && tab.getAttribute('aria-disabled') !== 'true' && !tab.disabled ? tab : null;
    return { primary, list: chosen.list, tabs: chosen.tabs, target: usable };
  };

  // ページ全体の縦スクロール位置を変えず、タブバーの横スクロールコンテナのみ中央へ寄せる
  // （ScrollSnap-SwipeableList 等の外側ラッパーにも対応するため primary.parentElement まで親を探索する）
  const scrollTabIntoBar = (tab, primary) => {
    const stopAt = primary ? primary.parentElement : null;
    for (let el = tab.parentElement; el && el !== stopAt; el = el.parentElement) {
      const ox = getComputedStyle(el).overflowX;
      if (ox !== 'visible' && ox !== 'clip' && el.scrollWidth > el.clientWidth + 2) {
        const elRect = el.getBoundingClientRect();
        const tabRect = tab.getBoundingClientRect();
        if (elRect.width > 0) {
          const delta = tabRect.left + tabRect.width / 2 - (elRect.left + elRect.width / 2);
          el.scrollLeft += delta;
        }
        return;
      }
    }
  };

  // React のイベント未接続時に <a href="/home"> のネイティブ画面遷移（ページ全体リロード）が暴発するのを防ぎつつクリックする
  const clickTabElement = (tab, attemptIndex) => {
    const preventUnhandledNavigation = (e) => {
      if (!e.defaultPrevented) {
        e.preventDefault();
      }
    };
    window.addEventListener('click', preventUnhandledNavigation, false);
    try {
      if (attemptIndex < 2) {
        tab.click();
      } else {
        const rect = tab.getBoundingClientRect();
        const hitTarget = tab.firstElementChild || tab;
        hitTarget.dispatchEvent(
          new MouseEvent('click', {
            bubbles: true,
            cancelable: true,
            composed: true,
            view: window,
            button: 0,
            clientX: rect.left + rect.width / 2,
            clientY: rect.top + rect.height / 2,
            detail: 1,
          })
        );
      }
    } finally {
      window.removeEventListener('click', preventUnhandledNavigation, false);
    }
  };

  // 指定番号のタブが出現するまで待機する（3番目以降のピン留めリスト遅延描画には 12000ms の猶予を確保）
  const defaultPostListWaitMs = tabNumber >= 3 ? 12000 : 7000;
  const waitForTargetTab = (maxWaitMs = 15000, postListWaitMs = defaultPostListWaitMs) =>
    new Promise((resolve) => {
      let listSeenAt = 0;

      const check = () => {
        if (isAuthFlowPath() || !onHome()) return { done: true, value: 'not-home' };
        const info = inspectHomeTabs();
        if (info.target) return { done: true, value: 'ready' };
        if (info.list && !listSeenAt) {
          listSeenAt = performance.now();
        }
        if (listSeenAt && performance.now() - listSeenAt >= postListWaitMs) {
          return { done: true, value: 'not-found' };
        }
        return { done: false };
      };

      const initial = check();
      if (initial.done) {
        resolve(initial.value);
        return;
      }

      let finished = false;
      let throttleTimer = null;
      let lastCheckedAt = performance.now();

      const finish = (val) => {
        if (finished) return;
        finished = true;
        observer.disconnect();
        if (throttleTimer !== null) {
          clearTimeout(throttleTimer);
          throttleTimer = null;
        }
        clearInterval(poller);
        clearTimeout(timer);
        resolve(val);
      };

      const runThrottledCheck = () => {
        throttleTimer = null;
        if (finished) return;
        lastCheckedAt = performance.now();
        const res = check();
        if (res.done) finish(res.value);
      };

      // 初期ロード時の大量 DOM 変更で負荷が集中しないよう 100ms スロットリングで検査する
      const observer = new MutationObserver(() => {
        if (finished || throttleTimer !== null) return;
        const elapsed = performance.now() - lastCheckedAt;
        if (elapsed >= 100) {
          runThrottledCheck();
        } else {
          throttleTimer = setTimeout(runThrottledCheck, 100 - elapsed);
        }
      });
      if (document.documentElement) {
        observer.observe(document.documentElement, { childList: true, subtree: true });
      }

      // MutationObserver が直近 100ms 以内に検査済みなら重複走査をスキップする
      const poller = setInterval(() => {
        if (finished || performance.now() - lastCheckedAt < 100) return;
        lastCheckedAt = performance.now();
        const res = check();
        if (res.done) finish(res.value);
      }, 250);

      const timer = setTimeout(() => finish('not-found'), maxWaitMs);
    });

  const waitOutcome = await waitForTargetTab(15000, defaultPostListWaitMs);
  if (waitOutcome !== 'ready') return waitOutcome;

  // 初回タイムライン（投稿要素）の描画完了を待ってからクリックする
  // （「おすすめ」初期フェッチ完了前にクリックしてタブ表示と中身が食い違う競合を防ぐ）
  const hasInitialTimeline = () => {
    const primary = getPrimaryRoot();
    if (!primary || typeof primary.querySelector !== 'function') return false;
    return Boolean(primary.querySelector('article[data-testid="tweet"], [data-testid="cellInnerDiv"]'));
  };
  const TIMELINE_WAIT_MAX_MS = 2500;
  const timelineWaitStart = performance.now();
  while (!hasInitialTimeline() && performance.now() - timelineWaitStart < TIMELINE_WAIT_MAX_MS) {
    if (isAuthFlowPath() || !onHome()) return 'not-home';
    await delay(120);
  }

  // 投稿描画直後の React ステート安定を少し待つ
  await delay(150);

  const TICK_MS = 150;
  const SETTLE_MS = 1000;
  const RETRY_INTERVAL_MS = 650;
  const MAX_CLICKS = 8;
  const MAX_LOOP_MS = 10000;

  const loopStartedAt = performance.now();
  let lastClickAt = -Infinity;
  let clickCount = 0;
  let selectedSince = null;
  let selectedChecks = 0;

  // 直前に確認したタブ要素キャッシュ（接続中かつ選択維持中は DOM フル再検索を省略する）
  let cachedPrimary = null;
  let cachedList = null;
  let cachedTarget = null;

  while (performance.now() - loopStartedAt < MAX_LOOP_MS) {
    if (isAuthFlowPath()) return 'not-home';
    if (!onHome()) {
      const movedToPinnedFeed =
        clickCount > 0 &&
        location.origin === 'https://x.com' &&
        /^\/i\/(lists|communities)\//.test(location.pathname);
      return movedToPinnedFeed ? 'selected' : 'not-home';
    }

    let primary = cachedPrimary;
    let list = cachedList;
    let target = cachedTarget;

    const canReuseCached =
      target !== null &&
      list !== null &&
      primary !== null &&
      target.isConnected !== false &&
      list.isConnected !== false &&
      primary.isConnected !== false &&
      target.getAttribute('aria-disabled') !== 'true' &&
      !target.disabled &&
      isRenderedChain(list, primary.parentElement) &&
      isRenderedChain(target, list);

    // 要素差し替え・非表示化・未選択（初回または巻き戻し）時は inspectHomeTabs() で最新要素を取得する
    if (!canReuseCached || target.getAttribute('aria-selected') !== 'true') {
      const inspected = inspectHomeTabs();
      primary = inspected.primary;
      list = inspected.list;
      target = inspected.target;
      cachedPrimary = primary;
      cachedList = list;
      cachedTarget = target;
    }

    const now = performance.now();

    if (!target || !list) {
      // ピン留めリスト読込等でタブバーが一瞬再描画された場合は待機継続
      selectedSince = null;
      selectedChecks = 0;
      await delay(TICK_MS);
      continue;
    }

    const isSelected = target.getAttribute('aria-selected') === 'true';

    if (isSelected) {
      if (selectedSince === null) {
        selectedSince = now;
        selectedChecks = 1;
      } else {
        selectedChecks++;
      }
      // X 本体による「おすすめ」への巻き戻しが起きず一定時間定着したら完了
      if (selectedChecks >= 2 && now - selectedSince >= SETTLE_MS) {
        scrollTabIntoBar(target, primary);
        return 'selected';
      }
    } else {
      selectedSince = null;
      selectedChecks = 0;

      if (clickCount < MAX_CLICKS && now - lastClickAt >= RETRY_INTERVAL_MS) {
        scrollTabIntoBar(target, primary);
        clickTabElement(target, clickCount);
        clickCount++;
        lastClickAt = performance.now();
      }
    }

    await delay(TICK_MS);
  }

  // タイムアウト時点での最終状態を確認
  const finalInfo = inspectHomeTabs();
  if (finalInfo.target?.getAttribute('aria-selected') === 'true') {
    scrollTabIntoBar(finalInfo.target, finalInfo.primary);
    return 'selected';
  }
  return 'unconfirmed';
}

/**
 * ページ内で実行される関数：最上部スクロール。
 * - TreeWalker でスクロールコンテナになり得ない末端要素や非表示サブツリーを FILTER_REJECT で枝刈りし、
 *   Grok（/i/grok）・チャット（/i/chat）等の内部スクロール互換を保ったまま走査ノード数を大幅に削減します。
 * - scrollTop > 0 の要素を先にすべて配列へ収集してから最後に一括で 0 を書き込み、Layout Thrashing を解消します。
 */
function injectedScrollToTop() {
  if (location.origin !== 'https://x.com') return false;

  const scrollTargets = [];
  const root = document.querySelector('main') || document.body;

  if (root) {
    for (let el = root; el && el !== document.documentElement; el = el.parentElement) {
      if (el.scrollTop > 0) scrollTargets.push(el);
    }

    if (typeof document.createTreeWalker === 'function') {
      const SHOW_ELEMENT = typeof NodeFilter !== 'undefined' ? NodeFilter.SHOW_ELEMENT : 1;
      const FILTER_ACCEPT = typeof NodeFilter !== 'undefined' ? NodeFilter.FILTER_ACCEPT : 1;
      const FILTER_REJECT = typeof NodeFilter !== 'undefined' ? NodeFilter.FILTER_REJECT : 2;
      const PRUNE_TAGS = new Set([
        'A',
        'BUTTON',
        'SVG',
        'PATH',
        'IMG',
        'VIDEO',
        'SPAN',
        'TEXTAREA',
        'SCRIPT',
        'STYLE',
        'NOSCRIPT',
        'TEMPLATE',
      ]);

      const walker = document.createTreeWalker(root, SHOW_ELEMENT, {
        acceptNode(node) {
          if (
            PRUNE_TAGS.has(node.tagName) ||
            node.hidden ||
            node.getAttribute('aria-hidden') === 'true' ||
            node.getAttribute('data-testid') === 'tweetText'
          ) {
            return FILTER_REJECT;
          }
          return FILTER_ACCEPT;
        },
      });

      let node = walker.nextNode();
      while (node) {
        if (node.scrollTop > 0) scrollTargets.push(node);
        node = walker.nextNode();
      }
    } else {
      const containers = root.querySelectorAll('div, section, [role="region"]');
      for (const el of containers) {
        if (el.scrollTop > 0) scrollTargets.push(el);
      }
    }
  }

  // 読み取り完了後にまとめて書き込みを行い強制同期レイアウト（Layout Thrashing）を防ぐ
  window.scrollTo({ top: 0, behavior: 'instant' });
  if (document.scrollingElement) {
    document.scrollingElement.scrollTop = 0;
  }
  if (document.documentElement) {
    document.documentElement.scrollTop = 0;
  }
  if (document.body) {
    document.body.scrollTop = 0;
  }
  for (const el of scrollTargets) {
    el.scrollTop = 0;
  }

  window.dispatchEvent(new Event('scroll'));
  return true;
}

/** 起動時タブ選択の失敗理由を現在の表示言語のメッセージに変換する */
export function formatStartupTabWarning(record) {
  const reasonKeys = {
    'not-found': 'bg_xa_tab_reason_not_found',
    unconfirmed: 'bg_xa_tab_reason_unconfirmed',
    'not-home': 'bg_xa_tab_reason_not_home',
    timeout: 'bg_xa_tab_reason_timeout',
    error: 'bg_xa_tab_reason_error',
    missing: 'bg_xa_tab_reason_missing',
    cancelled: 'bg_xa_tab_reason_cancelled',
    pending: 'bg_xa_tab_reason_pending',
  };
  const reasonKey = reasonKeys[record.startupResult] || 'bg_xa_tab_reason_pending';
  return t('bg_xa_tab_warning_fmt', [
    record.title || record.id,
    record.startupTab,
    t(reasonKey),
  ]);
}

/**
 * キャンセル要求および Service Worker 側ハードタイムアウトを監視しながら非同期処理を待つヘルパー。
 * 最小化や背面ウィンドウの Page Freeze で executeScript が無応答になった場合も永久ハングを防ぎます。
 */
function raceWithCancel(promise, isCancelled, timeoutMs = 0, timeoutVal = 'timeout') {
  const hasCancel = typeof isCancelled === 'function';
  const hasTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0;
  if (!hasCancel && !hasTimeout) return promise;

  return new Promise((resolve, reject) => {
    let settled = false;
    let cancelTimer = null;
    let hardTimeout = null;

    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      if (cancelTimer !== null) clearInterval(cancelTimer);
      if (hardTimeout !== null) clearTimeout(hardTimeout);
      fn(val);
    };

    if (hasCancel) {
      if (isCancelled()) {
        finish(resolve, 'cancelled');
        return;
      }
      cancelTimer = setInterval(() => {
        if (isCancelled()) finish(resolve, 'cancelled');
      }, 200);
    }

    if (hasTimeout) {
      hardTimeout = setTimeout(() => {
        finish(resolve, timeoutVal);
      }, timeoutMs);
    }

    promise.then(
      (val) => finish(resolve, val),
      (err) => finish(reject, err)
    );
  });
}

/**
 * 指定タブをリロード（または指定 URL へ復帰遷移）し、読み込み完了・キャンセル・タブ閉鎖まで待機する。
 * - 開始前に既に status === 'loading' であれば sawLoading = true として扱い complete 見逃しを防ぎます。
 * - 200ms 間隔で isCancelled() を監視し、キャンセル時は即座にリスナーを解除して 'cancelled' を返します。
 */
async function reloadTabAndWait(
  tabId,
  { timeoutMs = 20000, isCancelled = () => false, restoreUrl = null } = {}
) {
  if (typeof isCancelled === 'function' && isCancelled()) {
    return 'cancelled';
  }

  let initialLoading = false;
  try {
    const initialTab = await chrome.tabs.get(tabId);
    initialLoading = initialTab?.status === 'loading';
  } catch {
    return 'closed';
  }

  if (typeof isCancelled === 'function' && isCancelled()) {
    return 'cancelled';
  }

  // 単体テストモック等でイベントリスナーが無い場合のフォールバック
  if (!chrome.tabs.onUpdated?.addListener) {
    try {
      if (restoreUrl) {
        await chrome.tabs.update(tabId, { url: restoreUrl });
      } else {
        await chrome.tabs.reload(tabId);
      }
      return 'ok';
    } catch {
      return 'error';
    }
  }

  return new Promise((resolve) => {
    let finished = false;
    let sawLoading = initialLoading;

    const cleanup = (result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearInterval(cancelPoller);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved?.removeListener(onRemoved);
      resolve(result);
    };

    const onUpdated = (id, changeInfo) => {
      if (id !== tabId) return;
      if (changeInfo.status === 'loading') {
        sawLoading = true;
      } else if (changeInfo.status === 'complete' && sawLoading) {
        cleanup('ok');
      }
    };

    const onRemoved = (id) => {
      if (id === tabId) cleanup('closed');
    };

    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved?.addListener(onRemoved);

    const timer = setTimeout(() => cleanup('timeout'), timeoutMs);
    const cancelPoller = setInterval(() => {
      if (typeof isCancelled === 'function' && isCancelled()) {
        cleanup('cancelled');
      }
    }, 200);

    const triggerPromise = restoreUrl
      ? chrome.tabs.update(tabId, { url: restoreUrl })
      : chrome.tabs.reload(tabId);
    Promise.resolve(triggerPromise).catch(() => cleanup('error'));
  });
}

/**
 * 対象タブの読み込み完了・URL変化（tabs.onUpdated）または閉鎖（tabs.onRemoved）をイベント駆動で待機する。
 * - イベントが来ない状態（非ホーム猶予待ち等）でも waitMs 経過後に起床してバックオフ確認を行います。
 * - 単体テストモック等で chrome.tabs.onUpdated が未定義の場合は 250ms ポーリングへ自動フォールバックします。
 */
function waitForTabUpdateOrBackoff(tabId, waitMs, isCancelled) {
  if (!chrome.tabs?.onUpdated?.addListener) {
    return raceWithCancel(sleep(250), isCancelled);
  }
  if (typeof isCancelled === 'function' && isCancelled()) {
    return Promise.resolve('cancelled');
  }

  return new Promise((resolve) => {
    let finished = false;

    const cleanup = (reason) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearInterval(cancelPoller);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved?.removeListener(onRemoved);
      resolve(reason);
    };

    const onUpdated = (id, changeInfo) => {
      if (id !== tabId) return;
      if (changeInfo.status === 'complete' || typeof changeInfo.url === 'string') {
        cleanup('updated');
      }
    };

    const onRemoved = (id) => {
      if (id === tabId) cleanup('removed');
    };

    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved?.addListener(onRemoved);

    const timer = setTimeout(() => cleanup('backoff'), waitMs);
    const cancelPoller = setInterval(() => {
      if (typeof isCancelled === 'function' && isCancelled()) {
        cleanup('cancelled');
      }
    }, 200);
  });
}

/**
 * 対象ホームカラムの起動時タブを選択する。
 * - discarded（メモリ破棄状態）のタブは先に reload して復帰待機します。
 * - tab.status === 'complete' 待ちは tabs.onUpdated イベント駆動＋緩やかなバックオフ（300ms→800ms、上限25秒）で行います。
 * - executeScript に 32000ms の SW ハードタイムアウトを設け、Page Freeze 時の永久ハングを防ぎます。
 * - 非ホーム早期終了判定は Date.now() 実経過ミリ秒（通常非ホーム 3,000ms / ルート SPA 遷移 10,000ms / 空URL 5,000ms）に統一しています。
 */
export async function selectHomeStartupTab(
  record,
  {
    navigate = false,
    isCancelled = () => false,
    maxWaitMs = 25000,
    scriptTimeoutMs = 32000,
    tryWhileLoading = false,
  } = {}
) {
  if (!record.startupTab) return 'skipped';

  const hasTabEvents = Boolean(chrome.tabs?.onUpdated?.addListener);
  let navigated = false;
  let phaseStartedAt = Date.now();
  let reloadedDiscarded = false;
  let scriptAttempts = 0;
  let backoffMs = 300;
  let pollIterations = 0;
  const MAX_POLL_SAFETY = 120;

  while (Date.now() - phaseStartedAt < maxWaitMs && pollIterations < MAX_POLL_SAFETY) {
    pollIterations++;
    if (isCancelled()) return 'cancelled';

    let tab;
    try {
      tab = await chrome.tabs.get(record.tabId);
    } catch {
      return 'missing';
    }
    if (tab.windowId !== record.windowId) return 'missing';

    // メモリ節約等で破棄（discarded）されているタブは先にリロード（または復帰遷移）して待機する
    if (tab.discarded && !reloadedDiscarded) {
      reloadedDiscarded = true;
      const useRestore = navigate && !navigated && (!tab.url || !isHomeColumn({ url: tab.url }));
      if (useRestore) navigated = true;
      const reloadRes = await reloadTabAndWait(record.tabId, {
        timeoutMs: 15000,
        isCancelled,
        restoreUrl: useRestore ? record.url : null,
      });
      if (reloadRes === 'cancelled') return 'cancelled';
      if (reloadRes === 'closed') return 'missing';
      phaseStartedAt = Date.now();
      backoffMs = 300;
      continue;
    }

    const currentUrl = tab.url || '';
    const isComplete = tab.status === 'complete' && !tab.pendingUrl;
    const canInjectOnHome =
      (isComplete || (tryWhileLoading && !tab.pendingUrl)) && isHomeColumn({ url: currentUrl });

    if (canInjectOnHome) {
      try {
        const execPromise = chrome.scripting
          .executeScript({
            target: { tabId: record.tabId },
            func: injectedClickHomeTab,
            args: [record.startupTab],
          })
          .then((results) => results?.[0]?.result);

        const outcome = await raceWithCancel(execPromise, isCancelled, scriptTimeoutMs, 'timeout');
        if (outcome === 'cancelled') return 'cancelled';
        if (outcome === 'timeout') return 'timeout';
        if (outcome) return outcome;

        // フレーム再構築等で一時的に結果が空だった場合はリトライ
        scriptAttempts++;
        if (scriptAttempts >= 3) return 'unconfirmed';
      } catch {
        // SPA リダイレクト直後のフレーム破棄エラー時は少し待って再試行（タブ閉鎖は次の先頭で missing 判定）
        scriptAttempts++;
        if (scriptAttempts >= 3) return 'error';
      }
      const retrySleep = await raceWithCancel(sleep(300), isCancelled);
      if (retrySleep === 'cancelled') return 'cancelled';
      continue;
    }

    // 既存ウィンドウ再利用時、別 X ページまたは chrome-error:// / 外部サイト（!currentUrl）にいる場合はホームへ復帰遷移させる
    if (
      navigate &&
      !navigated &&
      isComplete &&
      currentUrl !== 'about:blank' &&
      (!currentUrl || (safeXUrl(currentUrl) && !isHomeColumn({ url: currentUrl })))
    ) {
      navigated = true;
      phaseStartedAt = Date.now();
      backoffMs = 300;
      try {
        await chrome.tabs.update(record.tabId, { url: record.url });
      } catch {
        return 'missing';
      }
      const navWait = await waitForTabUpdateOrBackoff(record.tabId, 300, isCancelled);
      if (navWait === 'cancelled') return 'cancelled';
      if (navWait === 'removed') return 'missing';
      continue;
    }

    // ルート (https://x.com/) から /home への SPA 自動遷移には 10,000ms の猶予を持たせ、ログイン画面や別ページは実経過ミリ秒で早期終了
    const elapsedMs = Date.now() - phaseStartedAt;
    const isRootX = /^https:\/\/x\.com\/?$/.test(currentUrl);
    if (isComplete && currentUrl !== 'about:blank' && !isHomeColumn({ url: currentUrl })) {
      if (AUTH_FLOW_URL_RE.test(currentUrl) && (!navigate || (navigated && elapsedMs >= 1000))) {
        return 'not-home';
      }
      if (!isRootX && safeXUrl(currentUrl) && elapsedMs >= 3000) {
        return 'not-home';
      }
      if ((isRootX && elapsedMs >= 10000) || (!currentUrl && elapsedMs >= 5000)) {
        return 'not-home';
      }
    }

    const remainingMs = maxWaitMs - (Date.now() - phaseStartedAt);
    if (remainingMs <= 0) break;
    const stepWaitMs = hasTabEvents ? Math.min(backoffMs, remainingMs) : 250;
    const signal = await waitForTabUpdateOrBackoff(record.tabId, stepWaitMs, isCancelled);
    if (signal === 'cancelled') return 'cancelled';
    if (signal === 'removed') return 'missing';
    if (hasTabEvents) {
      backoffMs = signal === 'updated' ? 300 : Math.min(800, Math.round(backoffMs * 1.4));
    }
  }

  return isCancelled() ? 'cancelled' : 'timeout';
}

/**
 * すべての X カラムを最大6並列で最上部へスクロールする。
 * - 先頭の直列 tabs.get ループを廃止し、各ワーカー内で tabs.get → discarded チェック → executeScript を一貫実行します。
 * - 2500ms の SW ハードタイムアウトは各タブの実実行開始時点から計測します。
 */
export async function scrollAllColumnsToTop(aliveXRecords) {
  if (!aliveXRecords.length) {
    return { ok: false, error: t('bg_xa_err_no_target_windows') };
  }

  const SCROLL_CONCURRENCY = 6;

  const results = await runWithConcurrency(aliveXRecords, SCROLL_CONCURRENCY, async (record) => {
    const label = record.title || record.id;
    let tab;
    try {
      tab = await chrome.tabs.get(record.tabId);
    } catch {
      return { ok: false, warning: t('bg_xa_warn_scroll_failed', [label]) };
    }

    if (tab.windowId !== record.windowId) return { skipped: true };
    if (tab.discarded) return { skipped: true };
    if (!safeXUrl(tab.url)) return { skipped: true };

    try {
      const execPromise = chrome.scripting
        .executeScript({
          target: { tabId: record.tabId },
          func: injectedScrollToTop,
        })
        .then((res) => res?.[0]?.result === true);

      const outcome = await raceWithCancel(execPromise, null, 2500, 'timeout');
      if (outcome === true) {
        return { ok: true };
      }
      if (outcome === 'timeout') {
        return { ok: false, warning: t('bg_xa_warn_scroll_timeout', [label]) };
      }
      return { ok: false };
    } catch {
      return { ok: false, warning: t('bg_xa_warn_scroll_failed', [label]) };
    }
  });

  let count = 0;
  const warnings = [];

  for (const res of results) {
    if (!res || res.skipped) continue;
    if (res.ok) count++;
    else if (res.warning) warnings.push(res.warning);
  }

  if (count === 0) {
    return { ok: false, error: warnings.join(' / ') || t('bg_xa_err_no_scrollable_cols') };
  }
  return { ok: true, count, warning: warnings.join(' / ') };
}

/**
 * すべての X カラムを最大4並列のワーカープールで更新する。
 * - 同時ロード数を最大4カラムに制限し、開始タイミングも軽くずらすことで CPU・通信スパイクを抑えます。
 * - キャンセル要求時は未着手カラムを即スキップします。
 * - reloadTabAndWait がタイムアウトした場合も、タブが生存しホーム画面であれば短時間の起動時タブ選択を試みて「おすすめ」放置を防ぎます。
 * - 自動更新（isAuto: true）時はログイン・認証画面のタブをスキップして入力消去を防ぎます。
 * - 手動更新（!isAuto）時はエラーページ等（!tab.url）のタブも元の設定 URL へ復帰させます。
 */
export async function reloadAllColumns(
  aliveXRecords,
  { isCancelled = () => false, isAuto = false } = {}
) {
  if (!aliveXRecords.length) {
    return { ok: false, error: t('bg_xa_err_no_target_windows') };
  }

  const CONCURRENCY = 4;
  const STAGGER_MS = 500;
  let nextSlotAt = 0;

  // ワーカー間でリロード開始時刻を軽くずらし、同時一斉リクエストのバーストを緩和する
  const acquireStartSlot = async () => {
    const now = Date.now();
    const scheduled = Math.max(now, nextSlotAt);
    nextSlotAt = scheduled + STAGGER_MS;
    const waitMs = scheduled - now;
    if (waitMs > 0) {
      await raceWithCancel(sleep(waitMs), isCancelled);
    }
  };

  const results = await runWithConcurrency(
    aliveXRecords,
    CONCURRENCY,
    async (record) => {
      if (isCancelled()) return null;

      const label = record.title || record.id;
      const itemWarnings = [];

      let tab;
      try {
        tab = await chrome.tabs.get(record.tabId);
      } catch {
        itemWarnings.push(t('bg_xa_warn_reload_start_failed', [label]));
        return { reloaded: false, warnings: itemWarnings };
      }

      if (tab.windowId !== record.windowId) {
        return null;
      }

      const currentUrl = tab.url || '';

      // 自動更新時はログイン・アカウント認証フロー中のタブをリロードせず入力内容を保護する
      if (isAuto && AUTH_FLOW_URL_RE.test(currentUrl)) {
        itemWarnings.push(t('bg_xa_warn_auth_skipped', [label]));
        if (record.startupTab > 0) record.startupResult = 'not-home';
        return { reloaded: false, warnings: itemWarnings };
      }

      // 手動更新時に chrome-error:// や外部遷移で URL が取得できないタブは元の URL へ復帰させる
      const needsUrlRestore = !isAuto && !currentUrl && Boolean(safeXUrl(record.url));
      if (!needsUrlRestore && !safeXUrl(currentUrl)) {
        return null;
      }

      await acquireStartSlot();
      if (isCancelled()) return null;

      const outcome = await reloadTabAndWait(record.tabId, {
        timeoutMs: 20000,
        isCancelled,
        restoreUrl: needsUrlRestore ? safeXUrl(record.url) : null,
      });

      if (outcome === 'cancelled') {
        return null;
      }
      if (outcome === 'closed') {
        itemWarnings.push(t('bg_xa_warn_closed_during_reload', [label]));
        return { reloaded: false, warnings: itemWarnings };
      }

      if (outcome !== 'ok') {
        itemWarnings.push(t('bg_xa_warn_load_unconfirmed', [label]));

        // サブフレーム遅延等で complete 待ちがタイムアウトしても、メイン画面がホームで生存していれば
        // 短時間の起動時タブ再選択を試みて「おすすめ」タブのまま放置されるのを防ぐ
        if (outcome === 'timeout' && record.startupTab > 0 && !isCancelled()) {
          try {
            const slowTab = await chrome.tabs.get(record.tabId);
            if (
              slowTab.windowId === record.windowId &&
              isHomeColumn({ url: slowTab.url || '' }) &&
              !isCancelled()
            ) {
              record.startupResult = await selectHomeStartupTab(record, {
                isCancelled,
                maxWaitMs: 6000,
                scriptTimeoutMs: 10000,
                tryWhileLoading: true,
              });
              return { reloaded: false, warnings: itemWarnings };
            }
          } catch {
            // タブ閉鎖時は下のデフォルト timeout 記録へフォールバック
          }
        }

        if (record.startupTab > 0 && isHomeColumn(record)) {
          record.startupResult = 'timeout';
        }
        return { reloaded: false, warnings: itemWarnings };
      }

      try {
        const loaded = await chrome.tabs.get(record.tabId);
        if (loaded.windowId !== record.windowId || !safeXUrl(loaded.url)) {
          itemWarnings.push(t('bg_xa_warn_not_x_page', [label]));
          if (record.startupTab > 0) record.startupResult = 'not-home';
          return { reloaded: false, warnings: itemWarnings };
        }

        // リロード後にログイン・アカウント認証フローへリダイレクトされていた場合は警告を追加
        if (AUTH_FLOW_URL_RE.test(loaded.url)) {
          itemWarnings.push(t('bg_xa_warn_auth_required', [label]));
          if (record.startupTab > 0) record.startupResult = 'not-home';
          return { reloaded: false, warnings: itemWarnings };
        }

        // リロード前の URL ではなく、リロード完了後の実 URL がホームであるかで起動時タブ再選択を判定する
        if (record.startupTab > 0 && isHomeColumn({ url: loaded.url }) && !isCancelled()) {
          record.startupResult = await selectHomeStartupTab(record, { isCancelled });
          if (record.startupResult !== 'selected' && record.startupResult !== 'cancelled') {
            itemWarnings.push(formatStartupTabWarning(record));
          }
        }

        return { reloaded: true, warnings: itemWarnings };
      } catch {
        itemWarnings.push(t('bg_xa_warn_post_check_failed', [label]));
        return { reloaded: false, warnings: itemWarnings };
      }
    },
    { isCancelled }
  );

  let count = 0;
  const warnings = [];

  for (const res of results) {
    if (!res) continue;
    if (res.reloaded) count++;
    if (res.warnings?.length) warnings.push(...res.warnings);
  }

  if (isCancelled()) {
    warnings.push(t('bg_xa_warn_reload_cancelled'));
  }

  if (count === 0) {
    return {
      ok: false,
      count: 0,
      error: warnings.join(' / ') || t('bg_xa_err_no_reloadable_cols'),
    };
  }
  return { ok: true, count, warning: warnings.join(' / ') };
}
