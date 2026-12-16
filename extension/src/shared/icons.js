/**
 * UI 専用の HTML エスケープおよびインライン SVG アイコン定義（単一情報源）
 * - レイアウトエディター（EDITOR_ICONS）と独立操作パネル（ICON_PATHS / renderIcon）の双方で共有します。
 * - 青色や直書きカラーコードは一切使用せず、すべて `currentColor`（親要素の文字色に追従）で描画します。
 * ※ Service Worker からは読み込みません（責務分離）。
 */

/** HTML 特殊文字を安全にエスケープする */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

/** ドラッグハンドル用 6 ドットの共通図形（fill="currentColor" で描画） */
const GRIP_DOTS_SVG =
  '<circle cx="9" cy="6" r="1.8"/><circle cx="15" cy="6" r="1.8"/>' +
  '<circle cx="9" cy="12" r="1.8"/><circle cx="15" cy="12" r="1.8"/>' +
  '<circle cx="9" cy="18" r="1.8"/><circle cx="15" cy="18" r="1.8"/>';

/**
 * 24x24 viewBox のインライン SVG 内部パス定義
 * `renderIcon(name)`（操作パネル等）および `EDITOR_ICONS`（レイアウトエディター）の共通図形ソースです。
 */
export const ICON_PATHS = Object.freeze({
  columns: '<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="15" y1="3" x2="15" y2="21"/>',
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20h14V9.5"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
  at: '<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94"/>',
  bookmark: '<path d="m19 21-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>',
  hash: '<path d="M10 3 8 21m8-18-2 18M4 9h16M3 15h16"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><polyline points="3 7 12 13 21 7"/>',
  users: '<circle cx="9" cy="7" r="3"/><path d="M2 20v-2a7 7 0 0 1 14 0v2M17 4a3 3 0 0 1 0 6m2 4a6 6 0 0 1 3 6"/>',
  user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  heart: '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>',
  list: '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>',
  search: '<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  grok: '<path d="M18.4 7.6A8 8 0 1 0 19.6 14"/><line x1="8.5" y1="15.5" x2="19.5" y2="4.5"/>',
  plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  minus: '<path d="M5 12h14"/>',
  monitor: '<rect x="3" y="3" width="18" height="14" rx="2"/><path d="M12 17v4M7 21h10"/>',
  undo: '<path d="m9 5-6 6 6 6M3 11h12a5 5 0 0 1 5 5"/>',
  redo: '<path d="m15 5 6 6-6 6m6-6H9a5 5 0 0 0-5 5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/>',
  moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  play: '<path d="m8 5 12 7-12 7Z"/>',
  close: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
  grip: `<g fill="currentColor" stroke="none">${GRIP_DOTS_SVG}</g>`,
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  eyeoff: '<path d="m3 3 18 18M10 5a12 12 0 0 1 12 7 18 18 0 0 1-4 4M6 6a18 18 0 0 0-4 6s4 7 10 7a10 10 0 0 0 4-1"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/>',
  settings: '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/>',
  browser: '<rect x="3" y="4" width="18" height="16" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="7" y1="6.5" x2="7.01" y2="6.5"/><line x1="10" y1="6.5" x2="10.01" y2="6.5"/>',
  top: '<line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/>',
  reload: '<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>',
  focus: '<rect x="3" y="3" width="12" height="12" rx="2"/><path d="M9 15v6h12V9h-6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 15"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10h.01"/>',
  left: '<path d="M3 4v16M6 7h12v10H6"/>',
  center: '<path d="M3 4v16m18-16v16M7 7h10v10H7"/>',
  right: '<path d="M21 4v16M6 7h12v10H6"/>',
  up: '<path d="m6 15 6-6 6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4"/>',
  upload: '<path d="M12 15V3M7 8l5-5 5 5M4 17v4h16v-4"/>',
  fit: '<path d="M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6"/>',
  ruler: '<rect x="3" y="8" width="18" height="8" rx="2"/><path d="M7 8v4m5-4v3m5-3v4"/>',
  pointer: '<path d="m5 3 14 10-7 1-3 7z"/>',
  chevronRight: '<path d="m9 6 6 6-6 6"/>',
  arrowLeft: '<path d="M19 12H5m7-7-7 7 7 7"/>',
  arrowRight: '<path d="M5 12h14m-7-7 7 7-7 7"/>',
});

/**
 * レイアウトエディター用のサイズ・線幅付き SVG 文字列を組み立てる内部ヘルパー
 */
function buildEditorStrokeSvg(name, size, strokeWidth, ariaHidden = true) {
  const ariaAttr = ariaHidden ? ' aria-hidden="true"' : '';
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"${ariaAttr}>${ICON_PATHS[name]}</svg>`;
}

/**
 * レイアウトエディター（editor.js）で使用する全24種の完成済み SVG 文字列マップ
 * `import { EDITOR_ICONS as ICONS } from '../shared/icons.js';` でそのまま利用できます。
 */
export const EDITOR_ICONS = Object.freeze({
  grip: `<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${GRIP_DOTS_SVG}</svg>`,
  close: buildEditorStrokeSvg('close', 14, 2.2),
  lock: buildEditorStrokeSvg('lock', 11, 2.2),
  edit: buildEditorStrokeSvg('edit', 13, 2),
  plus: buildEditorStrokeSvg('plus', 18, 2.2),
  sun: buildEditorStrokeSvg('sun', 17, 2, false),
  moon: buildEditorStrokeSvg('moon', 16, 2, false),
  home: buildEditorStrokeSvg('home', 16, 2),
  bell: buildEditorStrokeSvg('bell', 16, 2),
  at: buildEditorStrokeSvg('at', 16, 2),
  bookmark: buildEditorStrokeSvg('bookmark', 16, 2),
  search: buildEditorStrokeSvg('search', 16, 2),
  mail: buildEditorStrokeSvg('mail', 16, 2),
  list: buildEditorStrokeSvg('list', 16, 2),
  user: buildEditorStrokeSvg('user', 16, 2),
  heart: buildEditorStrokeSvg('heart', 16, 2),
  grok: buildEditorStrokeSvg('grok', 16, 2.1),
  link: buildEditorStrokeSvg('link', 16, 2),
  top: buildEditorStrokeSvg('top', 13, 2.2),
  reload: buildEditorStrokeSvg('reload', 13, 2.2),
  clock: buildEditorStrokeSvg('clock', 13, 2.2),
  columns: buildEditorStrokeSvg('columns', 13, 2.2),
  settings: buildEditorStrokeSvg('settings', 13, 2.2),
  browser: buildEditorStrokeSvg('browser', 13, 2.2),
});

/** SVG アイコンの HTML 文字列を生成する（`svg.icon` クラス付き） */
export function renderIcon(name) {
  const path = Object.hasOwn(ICON_PATHS, name) ? ICON_PATHS[name] : ICON_PATHS.link;
  return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
}

/** 汎用ボタンの HTML 文字列を生成する */
export function renderButton(action, label, icon = '', className = '', extraAttrs = '') {
  const iconHtml = icon ? renderIcon(icon) : '';
  const labelHtml = label ? `<span>${escapeHtml(label)}</span>` : '';
  return `<button type="button" class="${escapeHtml(className)}" data-act="${escapeHtml(action)}" ${extraAttrs}>${iconHtml}${labelHtml}</button>`;
}

/** アイコンのみのボタン HTML 文字列を生成する */
export function renderIconButton(action, icon, label, extraAttrs = '') {
  const safeLabel = escapeHtml(label);
  return renderButton(action, '', icon, 'icon ghost', `title="${safeLabel}" aria-label="${safeLabel}" ${extraAttrs}`);
}
