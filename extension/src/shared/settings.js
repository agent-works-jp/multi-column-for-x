/**
 * 設定データスキーマ・バリデーション・部分復旧・旧設定移行ロジック
 * Chrome API に依存しない純粋関数のため、Node.js から直接単体テスト可能です。
 */

import {
  ALLOWED_REFRESH_VALUES,
  DEFAULT_REFRESH_SEC,
  LIMITS,
  PANEL_ACTIONS,
  PRESETS,
  VALID_COLUMN_TYPES,
  VALID_ICON_NAMES,
  X_HOSTNAMES,
  getPresetTitle,
  isRequiredPanelAction,
} from './constants.js';
import { t } from './i18n.js';

const ICON_SET = new Set(VALID_ICON_NAMES);
const TYPE_SET = new Set(VALID_COLUMN_TYPES);
const HOST_SET = new Set(X_HOSTNAMES);
const CURRENT_PANEL_IDS = PANEL_ACTIONS.map((a) => a.id);
const LEGACY_PANEL_IDS = ['scrollTop', 'reload', 'autoRefresh', 'focus', 'retile', 'settings', 'closeAll'];

/** 衝突しない一意のカラム ID を生成する */
export function createColumnId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `c_${globalThis.crypto.randomUUID()}`;
  }
  return `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** 整数を [min, max] の範囲へ丸めて収める */
export function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

/** サロゲートペア（絵文字等）を分断せずに指定文字数（コードポイント数）で切り詰める */
function clipCodePoints(value, maxLength) {
  return Array.from(String(value ?? '')).slice(0, maxLength).join('');
}

/**
 * X（および旧 Twitter）URL を検証し、安全な `https://x.com/...` へ正規化する。
 * - http:// や twitter.com / mobile.x.com も https://x.com へ自動変換
 * - 非文字列・空文字・4096文字超、ユーザー名・パスワード付き URL、/i/redirect 系、外部ドメインは拒否 (null)
 * - クエリ文字列（?q=50%off 等）を壊さないよう u.pathname のみをデコード検査し、ルート URL (/) は /home へ正規化する
 */
export function safeXUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 8192) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 4096) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (u.username || u.password) return null;
    const host = u.hostname.toLowerCase();
    if (!HOST_SET.has(host)) return null;

    u.protocol = 'https:';
    u.hostname = 'x.com';
    u.port = '';

    // u.search や u.href 全体には decodeURIComponent をかけず、検査用ローカル変数で u.pathname のみ検査する
    const rawPathNorm = u.pathname.replace(/\/+/g, '/').toLowerCase();
    if (/^\/i\/redirect(?:\/|$)/i.test(rawPathNorm)) return null;

    let decodedPath;
    try {
      decodedPath = decodeURIComponent(u.pathname.replace(/%2f/gi, '/'));
    } catch {
      return null;
    }
    const decodedPathNorm = decodedPath.replace(/[\\/]+/g, '/').toLowerCase();
    if (/^\/i\/redirect(?:\/|$)/i.test(decodedPathNorm)) return null;

    // ルート URL（クエリ・ハッシュなし）はホームカラムとして認識できるよう /home に正規化
    if (u.pathname === '/' && !u.search && !u.hash) {
      u.pathname = '/home';
    }

    return u.href;
  } catch {
    return null;
  }
}

/** カラムが X のホームタイムライン (/home) かどうか判定する（大文字小文字非依存） */
export function isHomeColumn(item) {
  if (!item || item.type === 'panel') return false;
  const normalized = safeXUrl(item.url);
  if (!normalized) return false;
  try {
    const u = new URL(normalized);
    return /^\/home\/?$/i.test(u.pathname);
  } catch {
    return false;
  }
}

/** ホームカラムの起動時タブ番号（1〜12、既定=1。非ホームは 0）を安全に取得する */
export function getStartupTab(item) {
  if (!isHomeColumn(item)) return 0;
  const n = Number(item.startupTab);
  if (Number.isSafeInteger(n) && n >= 1 && n <= LIMITS.MAX_STARTUP_TAB) {
    return n;
  }
  return 1;
}

/** カラム配列全体の startupTab 属性を整合させる */
export function normalizeStartupTabs(items) {
  if (!Array.isArray(items)) return;
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    if (isHomeColumn(item)) {
      item.startupTab = getStartupTab(item);
    } else {
      delete item.startupTab;
    }
  }
}

/**
 * 既存カラムと表示名が重複する場合に自動で連番（例：ホーム → ホーム2 → ホーム3）を付与する。
 * サロゲートペアを分断せず上限文字数（LIMITS.MAX_TITLE_LENGTH）を超えないよう安全に収めます。
 */
export function resolveUniqueColumnTitle(rawTitle, existingItems = [], maxLength = LIMITS.MAX_TITLE_LENGTH) {
  const limit = Math.max(2, Number(maxLength) || LIMITS.MAX_TITLE_LENGTH);
  const base = clipCodePoints(String(rawTitle || '').trim() || t('editor_card_default_col'), limit);
  const used = new Set(
    (Array.isArray(existingItems) ? existingItems : [])
      .filter((item) => item && item.type !== 'panel')
      .map((item) => String(item.title || '').trim())
  );

  if (!used.has(base)) return base;

  for (let n = 2; n < 1000; n++) {
    const suffix = String(n);
    const clippedBase = clipCodePoints(base, Math.max(1, limit - suffix.length));
    const candidate = `${clippedBase}${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
  return base;
}

/** アカウント ID（ハンドル）を検証・正規化する（先頭の @ / ＠ を除去・互換維持用） */
export function normalizeHandle(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().replace(/^[@＠]+/, '');
  return /^[A-Za-z0-9_]{1,15}$/.test(cleaned) ? cleaned : '';
}

/** 初期設定オブジェクトを生成する（スロット0：標準4カラム） */
export function createDefaultSettings() {
  return createDefaultLayoutForSlot(0);
}

/** スロット番号（0〜2）に応じた初期レイアウト設定を生成する */
export function createDefaultLayoutForSlot(slotIndex = 0) {
  const idx = clampInt(slotIndex, 0, LIMITS.MAX_LAYOUTS - 1, 0);
  const slotPresets = [
    [PRESETS[0], PRESETS[1], PRESETS[5], PRESETS[4]], // レイアウト1：ホーム・通知・ブックマーク・話題
    [PRESETS[0], PRESETS[2], PRESETS[3]],             // レイアウト2：ホーム・メンション・チャット
    [PRESETS[0], PRESETS[4]],                         // レイアウト3：ホーム・話題
  ];
  const initialPresets = slotPresets[idx] || slotPresets[0];
  return {
    name: t('editor_default_layout_name', [idx + 1]),
    items: [
      {
        id: 'panel',
        type: 'panel',
        title: t('panel_title'),
        icon: 'settings',
        url: '',
        width: LIMITS.PANEL_WIDTH,
        enabled: true,
      },
      ...initialPresets.map((p, index) => ({
        id: `c${idx}_${index}`,
        type: 'preset',
        title: getPresetTitle(p),
        icon: p.icon,
        url: `https://x.com${p.path}`,
        width: LIMITS.DEFAULT_WIDTH,
        enabled: true,
        ...(p.path === '/home' ? { startupTab: 1 } : {}),
      })),
    ],
    mode: 'fixed',
    width: LIMITS.DEFAULT_WIDTH,
    align: 'left',
    gap: 0,
    display: 'auto',
    theme: 'light',
    refresh: DEFAULT_REFRESH_SEC,
    panelItems: PANEL_ACTIONS.map((a) => ({ id: a.id, enabled: true })),
  };
}

/** 最大3レイアウトを保持する初期ワークスペースを生成する */
export function createDefaultWorkspace() {
  return {
    version: 2,
    activeIndex: 0,
    theme: 'light',
    layouts: [
      createDefaultLayoutForSlot(0),
      createDefaultLayoutForSlot(1),
      createDefaultLayoutForSlot(2),
    ],
  };
}

/**
 * 操作パネル項目を移行・正規化する（部分復旧対応）。
 * - 現行 6 項目または旧 7 項目 (focus + retile) に対応
 * - 不足項目は末尾に補完し、重複・未知 ID は除去する
 */
export function migratePanelItems(rawItems, warnings = []) {
  const defaults = PANEL_ACTIONS.map((a) => ({ id: a.id, enabled: true }));
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return defaults;
  }

  // 旧 7 項目 (focus / retile) を含む場合の統合
  const hasLegacyPlacement = rawItems.some((x) => x && (x.id === 'focus' || x.id === 'retile'));
  const legacyEnabled = rawItems.some(
    (x) => x && (x.id === 'focus' || x.id === 'retile') && x.enabled === true
  );

  const seen = new Set();
  const result = [];
  let mergedPlacement = false;

  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string') continue;
    let id = entry.id;
    let enabled = typeof entry.enabled === 'boolean' ? entry.enabled : true;

    if (id === 'focus' || id === 'retile') {
      if (mergedPlacement) continue;
      mergedPlacement = true;
      id = 'initialPlacement';
      enabled = legacyEnabled;
    }

    if (!CURRENT_PANEL_IDS.includes(id) || seen.has(id)) continue;
    seen.add(id);
    if (isRequiredPanelAction(id)) {
      enabled = true;
    }
    result.push({ id, enabled });
  }

  // 欠けている必須項目があれば末尾に補完（部分復旧）
  for (const id of CURRENT_PANEL_IDS) {
    if (!seen.has(id)) {
      result.push({ id, enabled: true });
      warnings.push(t('bg_set_warn_panel_item_added', [id]));
    }
  }

  if (hasLegacyPlacement && rawItems.length === LEGACY_PANEL_IDS.length) {
    warnings.push(t('bg_set_warn_legacy_panel_merged'));
  }

  return result;
}

/**
 * 自動更新間隔を正規化する。
 * v0.2.4 以前の 30秒は X の利用制限回避のため最短の 60秒（1分）へ自動補正する。
 */
export function normalizeRefreshSec(raw, warnings = []) {
  const n = Number(raw);
  if (ALLOWED_REFRESH_VALUES.includes(n)) return n;
  if (n === 30) {
    warnings.push(t('bg_set_warn_refresh_clamped', [n]));
    return 60;
  }
  return DEFAULT_REFRESH_SEC;
}

/**
 * 旧 X URL パスを 2026 年実機確認済みの最新 URL へ安全に保持・補正する。
 * - /i/history（ブックマーク）および /i/history/likes（いいね）は最新実機パスとしてそのまま維持。
 * - 旧 /i/bookmarks や /messages もそのまま有効な X URL として維持する。
 */
function migrateLegacyItemUrl(url) {
  return url;
}

/**
 * 設定オブジェクトを検証・正規化し、部分復旧レポート付きで返す。
 * 1 項目が壊れていても設定全体を破棄せず、有効な項目を可能な限り救出する。
 */
export function parseSettingsWithReport(raw) {
  const d = createDefaultSettings();
  const warnings = [];

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { settings: null, warnings: [t('bg_set_err_invalid_format')] };
  }

  let source = raw;

  // さらに古い形式（columns 配列形式）からの移行
  if (!Array.isArray(source.items) && Array.isArray(source.columns)) {
    const width = clampInt(source.columnWidth, LIMITS.MIN_WIDTH, LIMITS.MAX_WIDTH, LIMITS.DEFAULT_WIDTH);
    source = {
      items: source.columns.map((c, idx) => {
        if (c?.kind === 'panel') {
          return { ...d.items[0], enabled: true };
        }
        const normalizedUrl = safeXUrl(c?.url);
        const preset = PRESETS.find((p) => `https://x.com${p.path}` === normalizedUrl || p.title === c?.title);
        return {
          id: `legacy_${idx}`,
          type: preset ? 'preset' : 'custom',
          title: c?.title || (preset ? getPresetTitle(preset) : '') || t('editor_card_fallback_col'),
          icon: preset?.icon || 'link',
          url: normalizedUrl || '',
          width,
          enabled: c?.enabled === false ? false : true,
        };
      }),
      mode: source.widthMode === 'auto' ? 'equal' : 'fixed',
      width,
      align: source.align,
      gap: source.gap,
      display: source.displayId || 'auto',
      theme: source.theme,
      refresh: source.autoRefreshSec,
      panelItems: source.panelItems || d.panelItems,
    };
    warnings.push(t('bg_set_warn_legacy_columns_converted'));
  }

  if (!Array.isArray(source.items)) {
    return { settings: null, warnings: [t('bg_set_err_missing_items')] };
  }

  const seenIds = new Set();
  const items = [];
  let hasPanel = false;
  let xCount = 0;

  for (const entry of source.items) {
    if (!entry || typeof entry !== 'object') {
      warnings.push(t('bg_set_warn_bad_item_skipped'));
      continue;
    }

    // ID の正規化と重複回避
    let id = typeof entry.id === 'string' && /^[-\w]{1,100}$/.test(entry.id)
      ? entry.id
      : createColumnId();
    while (seenIds.has(id)) {
      id = createColumnId();
    }

    if (entry.type === 'panel') {
      if (hasPanel) {
        warnings.push(t('bg_set_warn_dup_panel_skipped'));
        continue;
      }
      hasPanel = true;
      seenIds.add(id);
      items.push({
        id,
        type: 'panel',
        title: t('panel_title'),
        icon: 'settings',
        url: '',
        width: LIMITS.PANEL_WIDTH,
        enabled: true,
      });
      continue;
    }

    // 旧 JSON で非表示（enabled: false）だった X カラムは幽霊化を防ぐため読み込み時に除外する
    if (entry.enabled === false) {
      const droppedTitle = typeof entry.title === 'string' && entry.title.trim()
        ? clipCodePoints(entry.title.trim(), LIMITS.MAX_TITLE_LENGTH)
        : id;
      warnings.push(t('bg_set_warn_hidden_col_dropped', [droppedTitle]));
      continue;
    }

    if (xCount >= LIMITS.MAX_COLUMNS) {
      warnings.push(t('bg_set_warn_max_cols_exceeded', [LIMITS.MAX_COLUMNS]));
      continue;
    }

    const normalizedUrl = safeXUrl(entry.url);
    if (!normalizedUrl) {
      const badTitle = typeof entry.title === 'string' && entry.title.trim()
        ? clipCodePoints(entry.title.trim(), LIMITS.MAX_TITLE_LENGTH)
        : id;
      warnings.push(t('bg_set_warn_bad_url_skipped', [badTitle]));
      continue;
    }

    const migratedUrl = migrateLegacyItemUrl(normalizedUrl);
    if (!migratedUrl) {
      continue;
    }

    const title = typeof entry.title === 'string' && entry.title.trim()
      ? clipCodePoints(entry.title.trim(), LIMITS.MAX_TITLE_LENGTH)
      : t('editor_card_default_col');

    const type = TYPE_SET.has(entry.type) && entry.type !== 'panel' ? entry.type : 'custom';
    const icon = ICON_SET.has(entry.icon) ? entry.icon : 'link';
    const width = clampInt(entry.width, LIMITS.MIN_WIDTH, LIMITS.MAX_INDIVIDUAL_WIDTH, LIMITS.DEFAULT_WIDTH);

    const item = {
      id,
      type,
      title,
      icon,
      url: migratedUrl,
      width,
      enabled: true,
    };

    if (isHomeColumn(item)) {
      item.startupTab = getStartupTab({ url: item.url, startupTab: entry.startupTab });
    }

    seenIds.add(id);
    items.push(item);
    xCount++;
  }

  // 操作パネル項目が存在しなければ常に enabled: true で先頭に補完
  if (!hasPanel) {
    let panelId = 'panel';
    while (seenIds.has(panelId)) panelId += '_';
    items.unshift({
      id: panelId,
      type: 'panel',
      title: t('panel_title'),
      icon: 'settings',
      url: '',
      width: LIMITS.PANEL_WIDTH,
      enabled: true,
    });
  }

  const layoutName = typeof source.name === 'string' && source.name.trim()
    ? clipCodePoints(source.name.trim(), LIMITS.MAX_LAYOUT_NAME_LENGTH)
    : d.name;

  // 旧 JSON の frameOffset / handle / margin はエラーにせず無視し、出力オブジェクトにも保持しない
  const settings = {
    name: layoutName,
    items,
    mode: ['equal', 'fixed', 'individual'].includes(source.mode) ? source.mode : d.mode,
    width: clampInt(source.width, LIMITS.MIN_WIDTH, LIMITS.MAX_WIDTH, d.width),
    align: ['left', 'center', 'right'].includes(source.align) ? source.align : d.align,
    gap: clampInt(source.gap, LIMITS.MIN_GAP, LIMITS.MAX_GAP, d.gap),
    display: typeof source.display === 'string' && source.display.length > 0 && source.display.length <= 200
      ? source.display
      : 'auto',
    theme: source.theme === 'dark' ? 'dark' : 'light',
    refresh: normalizeRefreshSec(source.refresh, warnings),
    panelItems: migratePanelItems(source.panelItems, warnings),
  };

  return { settings, warnings };
}

/**
 * 3レイアウトワークスペース設定を検証・正規化する。
 * - 3レイアウト形式（layouts 配列）だけでなく、旧単一設定形式（items 配列）もレイアウト1へ自動移行する。
 * - layouts 配列が空または有効スロットが 0 件の場合は初期値で無言上書きせず workspace: null を返す。
 */
export function parseWorkspaceWithReport(raw) {
  const warnings = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { workspace: null, warnings: [t('bg_set_err_invalid_ws_format')] };
  }

  // 3レイアウト形式
  if (Array.isArray(raw.layouts)) {
    if (raw.layouts.length === 0) {
      return { workspace: null, warnings: [t('bg_set_err_no_valid_layouts')] };
    }

    const sharedTheme = raw.theme === 'dark' ? 'dark' : 'light';
    if (raw.layouts.length > LIMITS.MAX_LAYOUTS) {
      warnings.push(t('bg_set_warn_max_layouts_exceeded', [LIMITS.MAX_LAYOUTS]));
    }

    const layouts = [];
    let validCount = 0;

    for (let i = 0; i < LIMITS.MAX_LAYOUTS; i++) {
      if (i < raw.layouts.length) {
        const entry = raw.layouts[i];
        if (entry && typeof entry !== 'object' && Array.isArray(entry)) {
          // fallthrough
        } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
          const parsed = parseSettingsWithReport({
            ...entry,
            theme: sharedTheme,
          });
          if (parsed.settings) {
            validCount++;
            const fallbackName = t('editor_default_layout_name', [i + 1]);
            parsed.settings.name =
              typeof entry.name === 'string' && entry.name.trim()
                ? clipCodePoints(entry.name.trim(), LIMITS.MAX_LAYOUT_NAME_LENGTH)
                : fallbackName;
            layouts.push(parsed.settings);
            warnings.push(...parsed.warnings);
            continue;
          }
        }
        const fallback = createDefaultLayoutForSlot(i);
        fallback.theme = sharedTheme;
        layouts.push(fallback);
        warnings.push(t('bg_set_warn_slot_corrupted', [i + 1]));
      } else {
        const fallback = createDefaultLayoutForSlot(i);
        fallback.theme = sharedTheme;
        layouts.push(fallback);
        warnings.push(t('bg_set_warn_slot_missing', [i + 1]));
      }
    }

    if (validCount === 0) {
      return { workspace: null, warnings: [t('bg_set_err_no_valid_layouts')] };
    }

    const activeIndex = clampInt(raw.activeIndex, 0, LIMITS.MAX_LAYOUTS - 1, 0);
    return {
      workspace: {
        version: 2,
        activeIndex,
        theme: sharedTheme,
        layouts,
      },
      warnings,
    };
  }

  // 旧単一設定形式からの自動移行（レイアウト1へ取り込み、2・3は初期テンプレート）
  const single = parseSettingsWithReport(raw);
  if (!single.settings) {
    return { workspace: null, warnings: single.warnings };
  }
  const ws = createDefaultWorkspace();
  ws.theme = single.settings.theme;
  ws.layouts[0] = single.settings;
  ws.layouts[1].theme = ws.theme;
  ws.layouts[2].theme = ws.theme;
  return { workspace: ws, warnings: single.warnings };
}

/**
 * ブックマーク起動用 URL のクエリパラメータ（?layout=1&autolaunch=1）を解析する。
 * @param {string} search - location.search 形式のクエリ文字列
 * @returns {{ layoutIndex: number | null, autoLaunch: boolean }}
 */
export function parseAutoLaunchParams(search) {
  const params = new URLSearchParams(typeof search === 'string' ? search : '');
  const rawLayout = params.get('layout');
  let layoutIndex = null;
  if (rawLayout !== null && /^[1-9]\d*$/.test(rawLayout.trim())) {
    const n = Number(rawLayout.trim());
    if (n >= 1 && n <= LIMITS.MAX_LAYOUTS) {
      layoutIndex = n - 1;
    }
  }
  const rawAuto = (params.get('autolaunch') || '').trim().toLowerCase();
  const autoLaunch = rawAuto === '1' || rawAuto === 'true';
  return { layoutIndex, autoLaunch };
}

/**
 * 指定レイアウト（0始まりスロット番号）のブックマーク起動用 URL を生成する。
 * @param {string} editorBaseUrl - editor.html のベース URL（クエリ・ハッシュなし）
 * @param {number} slotIndex - 0〜2
 */
export function buildAutoLaunchUrl(editorBaseUrl, slotIndex) {
  const idx = clampInt(slotIndex, 0, LIMITS.MAX_LAYOUTS - 1, 0);
  const cleanBase = String(editorBaseUrl || '').split(/[?#]/)[0];
  return `${cleanBase}?layout=${idx + 1}&autolaunch=1`;
}

/** 設定オブジェクトのみを返す簡易ラッパー（無効時は null） */
export function normalizeSettings(raw) {
  return parseSettingsWithReport(raw).settings;
}

/** 論理的なレイアウト構成の同一性比較用シグネチャを生成する */
export function layoutSignature(settings) {
  if (!settings || !Array.isArray(settings.items)) return '';
  return JSON.stringify([
    settings.display ?? 'auto',
    settings.mode ?? 'fixed',
    settings.width ?? LIMITS.DEFAULT_WIDTH,
    settings.align ?? 'left',
    settings.gap ?? 0,
    settings.items
      .filter((x) => x && (x.type === 'panel' || x.enabled !== false))
      .map((x) => [
        x.id,
        x.type === 'panel' ? 'panel' : 'x',
        x.type === 'panel' ? '' : (safeXUrl(x.url) || x.url || ''),
        x.type === 'panel' ? LIMITS.PANEL_WIDTH : x.width,
        getStartupTab(x),
      ]),
  ]);
}
