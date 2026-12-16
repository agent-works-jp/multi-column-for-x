/**
 * 拡張機能全体で共有する定数定義
 * ※ Chrome API 不在時でも i18n.js のフォールバック経由で安全に動作します。
 */

import { t } from './i18n.js';

export const EXTENSION_VERSION = '1.0.0';

/** chrome.storage.local の設定保存キー（v0.2.4 互換・アクティブレイアウト同期用） */
export const STORAGE_KEY = 'xMultiColumnSettings';

/** chrome.storage.local の3レイアウトワークスペース保存キー */
export const WORKSPACE_STORAGE_KEY = 'xMultiColumnWorkspace';

/** chrome.storage.session の管理キー */
export const SESSION_KEYS = Object.freeze({
  RECORDS: 'managedLayoutItems',
  APPLIED: 'appliedLayout',
  SETTINGS_TAB: 'settingsTabId',
  AUTO_REFRESH: 'autoRefreshState',
  AUTO_FEEDBACK: 'autoRefreshFeedback',
});

/** chrome.alarms のアラーム名 */
export const ALARM_NAME = 'xmc-auto-refresh';

/** 各種数値の制限値・初期値 */
export const LIMITS = Object.freeze({
  MAX_LAYOUTS: 3,
  MAX_LAYOUT_NAME_LENGTH: 24,
  MAX_COLUMNS: 20,
  MIN_WIDTH: 200,
  MAX_WIDTH: 600,
  MAX_INDIVIDUAL_WIDTH: 800,
  DEFAULT_WIDTH: 360,
  WIDTH_STEP: 20,
  PANEL_WIDTH: 176,
  MIN_GAP: -16,
  MAX_GAP: 40,
  MIN_FRAME_OFFSET: -24,
  MAX_FRAME_OFFSET: 0,
  DEFAULT_FRAME_OFFSET: -12,
  MIN_MARGIN: 0,
  MAX_MARGIN: 160,
  MAX_TITLE_LENGTH: 80,
  MAX_STARTUP_TAB: 12,
  MAX_UNDO_HISTORY: 80,
});

/**
 * 自動更新間隔の選択肢（秒）
 * Chrome MV3 の alarms API で安定動作する 1 分（60秒）〜15 分（900秒）を設定可能とします。
 */
export const REFRESH_OPTIONS = Object.freeze([
  { value: 60, label: '1分ごと', labelKey: 'refresh_every_1m', shortWarn: true },
  { value: 180, label: '3分ごと', labelKey: 'refresh_every_3m', shortWarn: false },
  { value: 300, label: '5分ごと', labelKey: 'refresh_every_5m', shortWarn: false },
  { value: 600, label: '10分ごと', labelKey: 'refresh_every_10m', shortWarn: false },
  { value: 900, label: '15分ごと', labelKey: 'refresh_every_15m', shortWarn: false },
]);

export const DEFAULT_REFRESH_SEC = 180;
export const ALLOWED_REFRESH_VALUES = Object.freeze(REFRESH_OPTIONS.map((o) => o.value));

/**
 * 基本ページプリセット（8種・すべてアカウントID不要・2026年実機確認済み直リンク）
 */
export const PRESETS = Object.freeze([
  { key: 'home', title: 'ホーム', titleKey: 'preset_home', icon: 'home', path: '/home' },
  { key: 'notifications', title: '通知', titleKey: 'preset_notifications', icon: 'bell', path: '/notifications' },
  { key: 'mentions', title: 'メンション', titleKey: 'preset_mentions', icon: 'at', path: '/notifications/mentions' },
  { key: 'chat', title: 'チャット', titleKey: 'preset_chat', icon: 'mail', path: '/i/chat' },
  { key: 'explore', title: '話題', titleKey: 'preset_explore', icon: 'search', path: '/explore' },
  { key: 'bookmarks', title: 'ブックマーク', titleKey: 'preset_bookmarks', icon: 'bookmark', path: '/i/history' },
  { key: 'likes', title: 'いいね', titleKey: 'preset_likes', icon: 'heart', path: '/i/history/likes' },
  { key: 'grok', title: 'Grok', titleKey: 'preset_grok', icon: 'grok', path: '/i/grok' },
]);

/**
 * 旧互換エクスポート（マイページ枠は廃止済み）
 */
export const MY_PAGES = Object.freeze([]);

/** 独立操作パネルに配置できる 6 つの機能定義（デフォルトの並び順を兼ねる） */
export const PANEL_ACTIONS = Object.freeze([
  {
    id: 'reload',
    label: 'すべて更新',
    labelKey: 'panel_act_reload',
    icon: 'reload',
    description: 'すべての X カラムを再読み込みします',
    descKey: 'panel_act_reload_desc',
  },
  {
    id: 'scrollTop',
    label: '最上部へ',
    labelKey: 'panel_act_scroll_top',
    icon: 'top',
    description: 'すべての X カラムを最上部へ移動します',
    descKey: 'panel_act_scroll_top_desc',
  },
  {
    id: 'initialPlacement',
    label: '初期配置',
    labelKey: 'panel_act_initial_placement',
    icon: 'columns',
    description: '設定済みの構成・位置に戻して前面に再表示します（開いている画面は再読み込みなし）',
    descKey: 'panel_act_initial_placement_desc',
  },
  {
    id: 'autoRefresh',
    label: '自動更新',
    labelKey: 'panel_act_auto_refresh',
    icon: 'clock',
    description: '指定した間隔（1分〜15分）で自動更新します',
    descKey: 'panel_act_auto_refresh_desc',
  },
  {
    id: 'settings',
    label: 'Chrome表示',
    labelKey: 'panel_act_settings',
    icon: 'browser',
    description: '通常の Chrome ウィンドウを前面に表示し、設定画面を開きます',
    descKey: 'panel_act_settings_desc',
    required: true,
  },
  {
    id: 'closeAll',
    label: 'すべて閉じる',
    labelKey: 'panel_act_close_all',
    icon: 'close',
    description: '展開中のウィンドウをすべて終了します',
    descKey: 'panel_act_close_all_desc',
    required: true,
  },
]);

/** 操作パネルで常に ON 固定（非表示不可）とする必須アクション ID 集合 */
export const REQUIRED_PANEL_ACTION_IDS = Object.freeze(
  new Set(PANEL_ACTIONS.filter((a) => a.required).map((a) => a.id))
);

/** 指定 ID が操作パネルの必須（常時 ON）アクションか判定する */
export function isRequiredPanelAction(id) {
  return REQUIRED_PANEL_ACTION_IDS.has(id);
}

/** 自動更新間隔の選択肢ラベルを現在の表示言語で取得する */
export function getRefreshOptionLabel(option) {
  if (!option) return '';
  return option.labelKey ? t(option.labelKey) : String(option.label || '');
}

/** プリセットの表示名を現在の表示言語で取得する */
export function getPresetTitle(preset) {
  if (!preset) return '';
  return preset.titleKey ? t(preset.titleKey) : String(preset.title || '');
}

/** 操作パネルボタンのラベルを現在の表示言語で取得する */
export function getPanelActionLabel(action) {
  if (!action) return '';
  return action.labelKey ? t(action.labelKey) : String(action.label || '');
}

/** 操作パネルボタンのツールチップ説明文を現在の表示言語で取得する */
export function getPanelActionDesc(action) {
  if (!action) return '';
  return action.descKey ? t(action.descKey) : String(action.description || '');
}

/** 許可するカラム種別 */
export const VALID_COLUMN_TYPES = Object.freeze([
  'panel',
  'preset',
  'user',
  'list',
  'search',
  'url',
  'my',
  'custom',
]);

/** 許可するアイコン名一覧（settings.js のバリデーションで UI モジュールに依存しないよう定義） */
export const VALID_ICON_NAMES = Object.freeze([
  'columns', 'home', 'bell', 'at', 'bookmark', 'hash', 'mail', 'users',
  'user', 'heart', 'list', 'search', 'link', 'grok', 'plus', 'minus', 'monitor',
  'undo', 'redo', 'sun', 'moon', 'check', 'play', 'close', 'grip',
  'eye', 'eyeoff', 'copy', 'trash', 'settings', 'top', 'reload', 'focus',
  'clock', 'info', 'left', 'center', 'right', 'up', 'down', 'download',
  'upload', 'fit', 'ruler', 'pointer', 'chevronRight', 'arrowLeft', 'arrowRight',
]);

/** 自動正規化の対象とする X / Twitter ホスト名 */
export const X_HOSTNAMES = Object.freeze([
  'x.com',
  'www.x.com',
  'mobile.x.com',
  'twitter.com',
  'www.twitter.com',
  'mobile.twitter.com',
]);
