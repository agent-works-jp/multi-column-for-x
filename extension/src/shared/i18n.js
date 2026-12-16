/**
 * 拡張機能共通の多言語化（chrome.i18n）ヘルパーモジュール
 *
 * - Chrome 拡張環境では標準の chrome.i18n.getMessage() / getUILanguage() を使用します。
 * - Node.js 単体テストやローカル HTML 直開きプレビュー（Chrome API 不在環境）では、
 *   内蔵の日本語フォールバック辞書（JA_FALLBACK：_locales/ja/messages.json と完全一致）を使用して
 *   プレースホルダー（$1〜$9）を安全に展開します。
 */

/** Chrome API 不在時（単体テスト・ローカルプレビュー）用の日本語フォールバック辞書 */
export const JA_FALLBACK = Object.freeze({
  "ext_description": "X（旧Twitter）の複数ページを独立ウィンドウとして自動整列し、一括操作できる非公式拡張機能です（X Corp. とは無関係）。",
  "ext_action_title": "Multi-Column for X を開く",
  "preset_home": "ホーム",
  "preset_notifications": "通知",
  "preset_mentions": "メンション",
  "preset_chat": "チャット",
  "preset_explore": "話題",
  "preset_bookmarks": "ブックマーク",
  "preset_likes": "いいね",
  "preset_grok": "Grok",
  "refresh_every_1m": "1分ごと",
  "refresh_every_3m": "3分ごと",
  "refresh_every_5m": "5分ごと",
  "refresh_every_10m": "10分ごと",
  "refresh_every_15m": "15分ごと",
  "refresh_badge_min": "$1分",
  "refresh_select_min": "$1分",
  "panel_page_title": "操作パネル - Multi-Column for X",
  "panel_title": "操作パネル",
  "panel_status_idle": "待機中",
  "panel_status_open_count": "$1 カラム展開中",
  "panel_empty_note": "表示する操作がありません",
  "panel_empty_open_settings": "設定画面を開く",
  "panel_act_scroll_top": "最上部へ",
  "panel_act_scroll_top_desc": "すべての X カラムを最上部へ移動します",
  "panel_act_reload": "すべて更新",
  "panel_act_reload_desc": "すべての X カラムを再読み込みします",
  "panel_act_auto_refresh": "自動更新",
  "panel_act_auto_refresh_desc": "指定した間隔（1分〜15分）で自動更新します",
  "panel_act_initial_placement": "初期配置",
  "panel_act_initial_placement_desc": "設定済みの構成・位置に戻して前面に再表示します（開いている画面は再読み込みなし）",
  "panel_act_settings": "Chrome表示",
  "panel_act_settings_desc": "通常の Chrome ウィンドウを前面に表示し、設定画面を開きます",
  "panel_act_close_all": "すべて閉じる",
  "panel_act_close_all_desc": "展開中のウィンドウをすべて終了します",
  "panel_auto_toggle_aria": "自動更新を開始・停止",
  "panel_auto_interval_aria": "自動更新の間隔",
  "panel_auto_state_paused": "一時停止中",
  "panel_auto_state_next": "稼働中 · 次 $1",
  "panel_auto_state_refreshing": "稼働中 · 更新中…",
  "panel_auto_short_warn": "短い間隔は X の利用制限に注意",
  "panel_err_no_response": "応答がありません。",
  "panel_err_stop_auto_failed": "自動更新の停止に失敗しました。",
  "panel_err_no_columns_to_refresh": "更新する X カラムがありません。",
  "panel_err_start_auto_failed": "自動更新を開始できませんでした。",
  "panel_msg_auto_started": "自動更新を開始しました",
  "panel_err_action_failed": "操作に失敗しました。",
  "panel_done_scroll_top": "$1 カラムを最上部へ移動しました",
  "panel_done_reload": "$1 カラムを更新しました",
  "panel_done_initial_placement": "初期配置に戻しました",
  "panel_done_open_settings": "Chrome を表示しました",
  "panel_done_close_all": "ウィンドウを終了しました",
  "panel_err_save_interval_failed": "間隔の保存に失敗しました。",
  "panel_err_load_settings_failed": "設定を読み込めませんでした。",
  "editor_page_title": "Multi-Column for X — レイアウトエディター",
  "editor_tabs_aria": "レイアウト切り替え（最大3つ）",
  "editor_default_layout_name": "レイアウト $1",
  "editor_tab_col_count": "$1列",
  "editor_tab_rename_input_aria": "レイアウト $1 の名前",
  "editor_tab_rename_btn_aria": "$1の名前を変更",
  "editor_tab_rename_btn_title": "名前を変更",
  "editor_menu_btn": "メニュー",
  "editor_menu_aria": "メニュー",
  "editor_menu_active_layout": "選択中レイアウト",
  "editor_menu_copy_launch_url": "ブックマーク起動用URLをコピー",
  "editor_menu_copy_hint": "ブックマークバーを右クリック →「ページを追加」のURL欄に貼り付けてください",
  "editor_menu_reset_layout": "このレイアウトを初期状態に戻す",
  "editor_menu_backup_heading": "全3レイアウトのバックアップ",
  "editor_menu_export_json": "JSON書き出し",
  "editor_menu_import_json": "JSON読み込み",
  "editor_theme_toggle_aria": "ライト・ダークテーマ切替",
  "editor_theme_toggle_title": "テーマ切替",
  "editor_btn_launch": "マルチカラムを起動",
  "editor_btn_launching": "起動中...",
  "editor_btn_closing": "終了中...",
  "editor_bezel_aria": "モニター空間と配置設定",
  "editor_monitor_select_aria": "対象モニター選択",
  "editor_monitor_current": "現在のモニター",
  "editor_monitor_disconnected": "未接続のモニター（現在のモニターに切替推奨）",
  "editor_preview_display_main": "メイン ($1)",
  "editor_preview_display_wqhd": "WQHD ($1)",
  "editor_preview_display_ultrawide": "ウルトラワイド ($1)",
  "editor_preview_display_laptop": "ノートPC ($1)",
  "editor_width_mode_aria": "カラム幅モード",
  "editor_width_equal": "画面均等",
  "editor_width_fixed": "固定幅",
  "editor_width_fixed_select_aria": "固定幅のサイズを選択",
  "editor_width_individual": "個別に調整",
  "editor_align_aria": "寄せ位置",
  "editor_align_left": "左寄せ",
  "editor_align_center": "中央",
  "editor_align_right": "右寄せ",
  "editor_gap_label": "カラム間隔",
  "editor_capacity_overflow": " / $1 px（$2 px 超過）",
  "editor_track_aria": "モニター内カラム配置",
  "editor_drag_move_here": "ここに移動",
  "editor_card_drag_tooltip": "ドラッグして順番を入れ替え",
  "editor_card_delete_aria": "$1 を削除",
  "editor_card_delete_title": "削除",
  "editor_card_edit_panel_aria": "操作パネルの表示ボタンを編集",
  "editor_card_panel_empty": "表示ボタンなし（クリックして選択）",
  "editor_card_edit_col_aria": "$1 を編集",
  "editor_card_untitled_col": "無題のカラム",
  "editor_card_default_col": "X カラム",
  "editor_card_fallback_col": "カラム",
  "editor_card_startup_tab_label": "起動時タブ",
  "editor_home_tab_nth": "$1 番目",
  "editor_card_resize_tooltip": "ドラッグして幅を調整",
  "editor_add_slot_label": "カラムを追加",
  "editor_add_slot_limit_label": "上限 $1 カラム",
  "editor_add_slot_limit_tooltip": "追加できるカラムは最大 $1 件までです",
  "editor_popover_title_col": "カラムを編集",
  "editor_popover_title_panel": "操作パネルの表示ボタン",
  "editor_btn_close": "閉じる",
  "editor_panel_row_drag_tooltip": "上下にドラッグして並び替え",
  "editor_panel_row_required": "必須",
  "editor_field_display_name": "表示名",
  "editor_field_url": "URL",
  "editor_field_startup_tab": "起動時のタブ",
  "editor_field_startup_tab_aria": "起動時のタブ番号（1〜12）",
  "editor_home_tab_help_nth": "$1 番目のタブを開く（例 1:おすすめ / 2:フォロー中 / 3〜:固定リスト）",
  "editor_field_col_width": "このカラムの幅",
  "editor_field_col_width_unit": "px（200〜800）",
  "editor_add_modal_title": "カラムを追加",
  "editor_add_basic_section": "基本ページ",
  "editor_add_custom_section": "検索・ユーザー・リスト・URL",
  "editor_add_custom_tabs_aria": "指定方法",
  "editor_custom_tab_search": "検索",
  "editor_custom_tab_user": "ユーザー",
  "editor_custom_tab_list": "リスト",
  "editor_custom_tab_url": "URL",
  "editor_btn_add": "追加",
  "editor_col_title_search": "検索: $1",
  "editor_col_title_list_id": "リスト #$1",
  "editor_col_title_list_slug": "リスト: $1",
  "editor_running_badge": "マルチカラム起動中",
  "editor_running_title": "「$1」を表示しています",
  "editor_running_desc": "レイアウトを編集するには、一度すべて閉じてください。",
  "editor_launching_title": "「$1」を起動しています",
  "editor_launching_desc": "ウィンドウを準備しています。完了までそのままお待ちください。",
  "editor_running_btn_refocus": "再表示",
  "editor_toast_undo": "元に戻す",
  "form_placeholder_search": "検索キーワード（例: AI エージェント）",
  "form_placeholder_user": "ユーザーID（例: @XDevelopers）",
  "form_placeholder_list": "リストID または URL（例: 123456789）",
  "form_placeholder_url": "任意の X ページ URL（例: https://x.com/explore/tabs/trending）",
  "form_err_invalid_x_url_inline": "有効な x.com の URL を入力してください",
  "form_err_invalid_x_url_toast": "有効な X（x.com）の URL を指定してください",
  "form_err_empty_input": "値を入力してください。",
  "form_err_invalid_search": "有効な検索キーワード、または X の検索ページ URL を入力してください。",
  "form_err_not_search_url": "検索ページ以外の X URL です。「URL」タブに切り替えて追加してください。",
  "form_err_user_has_slash": "ユーザーIDのみ（例: @XDevelopers）を入力してください。個別ページは「URL」タブから追加できます。",
  "form_err_user_reserved": "X の機能ページ名はユーザーIDに指定できません。「基本ページ」または「URL」タブを使ってください。",
  "form_err_user_format": "有効なユーザーID（半角英数字と _ で 1〜15 文字）を入力してください。",
  "form_err_invalid_list": "5〜25桁のリストID、または有効な X リスト URL（x.com/i/lists/...）を入力してください。",
  "form_err_invalid_custom_url": "有効な x.com の URL を指定してください（外部サイトやリダイレクトは不可）。",
  "form_err_malformed_url": "有効な URL 形式で入力してください。",
  "toast_no_bg_response": "バックグラウンドからの応答がありません。",
  "toast_save_failed": "設定の保存に失敗しました：$1",
  "toast_locked_cannot_switch": "起動中はレイアウトを切り替えられません",
  "toast_url_reverted": "無効な URL のため変更前の URL に戻しました",
  "toast_col_deleted": "「$1」を削除しました",
  "toast_launch_url_copied": "「$1」の起動用URLをコピーしました",
  "toast_copy_url_failed": "URLコピーに失敗しました：$1",
  "toast_json_exported": "全3レイアウトの設定JSONを書き出しました",
  "toast_import_blocked_running": "マルチカラム起動中は JSON を読み込めません。一度終了してから読み込んでください",
  "toast_import_file_too_large": "ファイルサイズが大きすぎます（上限 1MB 以下の JSON を選択してください）",
  "toast_import_read_error": "JSONファイルの読み込みに失敗しました",
  "toast_import_invalid_json": "有効なレイアウトJSONではありません",
  "toast_import_warn_note": "（一部設定を自動補正：$1件）",
  "toast_imported_workspace": "3レイアウトの設定JSONを読み込みました$1",
  "toast_imported_single": "「$1」に設定JSONを読み込みました$2",
  "toast_import_parse_error": "JSONの解析に失敗しました",
  "toast_layout_reset": "「$1」を初期状態に戻しました",
  "toast_launch_need_col": "起動するには X カラムを 1 件以上追加してください",
  "toast_launch_overflow": "画面幅を $1 px 超過しています。「画面均等」にするか、固定幅・カラム数を減らしてください",
  "toast_launched_preview": "「$1」を起動しました（操作パネル＋$2カラム・合計 $3 px）",
  "toast_launch_failed": "マルチカラムの起動に失敗しました",
  "toast_launched_with_warn": "「$1」を起動しました（$2）",
  "toast_launched_ok": "「$1」を起動しました（$2カラム）",
  "toast_closed_all": "マルチカラムのウィンドウをすべて閉じました",
  "toast_close_partial_error": "一部のウィンドウを閉じられませんでした",
  "toast_refocused_preview": "展開中の全ウィンドウを初期配置で前面に表示しました（プレビュー）",
  "toast_refocus_failed": "展開中のウィンドウを再表示できませんでした",
  "toast_refocused_with_warn": "展開中のウィンドウを前面に表示しました（$1）",
  "toast_refocused_ok": "展開中のウィンドウを前面に表示しました",
  "toast_already_running": "「$1」が起動中です。切り替えるには「すべて閉じる」を押してください",
  "bg_geo_err_overflow": "作業領域の横幅を超えています。カラム幅・台数・間隔を調整してください。",
  "bg_geo_err_no_columns": "表示する X カラムを 1 件以上設定してください。",
  "bg_set_warn_panel_item_added": "操作パネルの不足項目「$1」を自動補完しました。",
  "bg_set_warn_legacy_panel_merged": "旧バージョンの操作パネル項目（前面表示・再整列）を「初期配置」に統合しました。",
  "bg_set_warn_refresh_clamped": "自動更新間隔（$1秒）は X の利用制限回避のため 1分（60秒）へ自動調整しました。",
  "bg_set_err_invalid_format": "設定データの形式が正しくありません。",
  "bg_set_warn_legacy_columns_converted": "旧バージョンのレイアウト形式を現行形式へ変換しました。",
  "bg_set_err_missing_items": "カラム一覧（items）が見つかりません。",
  "bg_set_warn_bad_item_skipped": "不正なカラム要素をスキップしました。",
  "bg_set_warn_dup_panel_skipped": "重複していた操作パネル項目を整理しました。",
  "bg_set_warn_hidden_col_dropped": "非表示設定だった旧カラム「$1」を除外しました。",
  "bg_set_warn_max_cols_exceeded": "上限（$1カラム）を超えた項目を省略しました。",
  "bg_set_warn_bad_url_skipped": "無効な URL のカラム「$1」をスキップしました。",
  "bg_set_err_invalid_ws_format": "ワークスペースデータの形式が正しくありません。",
  "bg_set_err_no_valid_layouts": "有効なレイアウト設定が含まれていません。",
  "bg_set_warn_max_layouts_exceeded": "上限（$1レイアウト）を超えたレイアウト設定を切り捨てました。",
  "bg_set_warn_slot_corrupted": "レイアウト $1 の設定が破損していたため初期設定で補完しました。",
  "bg_set_warn_slot_missing": "不足していたレイアウト $1 を初期設定で補完しました。",
  "bg_sw_err_reload_in_progress": "更新処理を実行中です。",
  "bg_sw_err_invalid_refresh": "無効な更新間隔です（1分〜15分から選択してください）。",
  "bg_sw_err_unknown_action": "不明な操作です。",
  "bg_auto_err_alarms_unavailable": "自動更新のスケジュール機能（alarms）を利用できません。",
  "bg_auto_err_stopped": "自動更新は停止されました。",
  "bg_auto_err_no_panel_or_col": "自動更新できる操作パネルまたは X カラムがありません。",
  "bg_auto_fb_reloaded": "$1 カラムを自動更新しました",
  "bg_auto_fb_unknown_detail": "詳細不明",
  "bg_auto_fb_stopped_failures": "自動更新が $1 回連続で失敗したため停止しました（$2）",
  "bg_auto_fb_retry": "自動更新に失敗しました（$1/$2回目・次回再試行します）",
  "bg_wm_warn_corrupt_settings_reset": "保存済み設定の形式が不正だったため、初期設定で起動しました。",
  "bg_wm_err_save_settings_invalid": "無効な設定データのため保存できませんでした。",
  "bg_wm_warn_corrupt_ws_reset": "保存済みワークスペースの形式が不正だったため、初期構成で起動しました。",
  "bg_wm_err_save_ws_invalid": "無効なワークスペースデータのため保存できませんでした。",
  "bg_wm_pos_left": "・左",
  "bg_wm_pos_right": "・右",
  "bg_wm_pos_top": "・上",
  "bg_wm_pos_bottom": "・下",
  "bg_wm_pos_x": "・X:$1",
  "bg_wm_pos_primary": "・メイン",
  "bg_wm_err_display_info": "ディスプレイ情報を取得できませんでした。",
  "bg_wm_display_label": "モニター $1 ($2×$3$4)",
  "bg_wm_display_label_coords": "モニター $1 ($2×$3$4 [$5,$6])",
  "bg_wm_notice_fallback_display": "選択モニターが未接続のため現在のモニターに表示しました",
  "bg_wm_err_measure_window": "ウィンドウの実測寸法を確認できませんでした。",
  "bg_wm_notice_os_min_width_overflow": "OS の最小ウィンドウ幅補正により作業領域を $1px 超過したため、重なりを抑えて配置しました。",
  "bg_wm_adjust_item": "$1：$2→$3px",
  "bg_wm_adjust_joiner": "、",
  "bg_wm_warn_os_width_adjust": "OS幅補正：$1",
  "bg_wm_err_invalid_layout": "無効なレイアウト設定です。",
  "bg_wm_err_launch_aborted": "起動を中断しました。",
  "bg_wm_err_create_window": "ウィンドウを作成できませんでした。",
  "bg_wm_warn_close_old_partial": "一部の旧ウィンドウを閉じられませんでした。",
  "bg_wm_err_no_open_windows": "展開中のウィンドウがありません。",
  "bg_wm_err_apply_layout_first": "設定画面でレイアウトを適用してください。",
  "bg_wm_err_realign_aborted": "再配置を中断しました。",
  "bg_wm_err_rollback_note": "$1（可能な範囲で元の配置に戻しました）",
  "bg_wm_err_close_partial": "一部のウィンドウを閉じられませんでした。",
  "bg_wm_warn_windows_moved": "ウィンドウの配置が変更されています（「初期配置」で戻せます）。",
  "bg_wm_tab_selected_ok": "選択確認済み",
  "bg_xa_tab_reason_not_found": "タブが見つかりません",
  "bg_xa_tab_reason_unconfirmed": "選択を確認できませんでした",
  "bg_xa_tab_reason_not_home": "ホーム画面が表示されていません",
  "bg_xa_tab_reason_timeout": "読み込み待ち時間が超過しました",
  "bg_xa_tab_reason_error": "実行エラーが発生しました",
  "bg_xa_tab_reason_missing": "対象ウィンドウが閉じられました",
  "bg_xa_tab_reason_cancelled": "中断されました",
  "bg_xa_tab_reason_pending": "未確認",
  "bg_xa_tab_warning_fmt": "$1：タブ$2（$3）",
  "bg_xa_err_no_target_windows": "対象の X ウィンドウがありません。",
  "bg_xa_warn_scroll_failed": "$1：スクロール失敗",
  "bg_xa_warn_scroll_timeout": "$1：スクロール応答タイムアウト",
  "bg_xa_err_no_scrollable_cols": "操作できる X カラムがありません。",
  "bg_xa_warn_reload_start_failed": "$1：更新開始に失敗しました",
  "bg_xa_warn_auth_skipped": "$1：ログイン・認証画面のため自動更新をスキップしました",
  "bg_xa_warn_closed_during_reload": "$1：更新中に閉じられました",
  "bg_xa_warn_load_unconfirmed": "$1：読み込み未確認",
  "bg_xa_warn_not_x_page": "$1：X ページを確認できません",
  "bg_xa_warn_auth_required": "$1：ログインまたはアカウント認証が必要です",
  "bg_xa_warn_post_check_failed": "$1：更新後の確認に失敗しました",
  "bg_xa_warn_reload_cancelled": "更新処理を中断しました（開始済みの読み込みを除く）。",
  "bg_xa_err_no_reloadable_cols": "更新できる X カラムがありません。"
});

/**
 * 現在の UI ロケールを BCP 47 形式（例: "en", "ja", "zh-TW", "pt-BR"）で取得する。
 * Chrome API 不在時はフォールバック言語 "ja" を返す。
 * @returns {string}
 */
export function getUiLocale() {
  try {
    if (typeof chrome !== 'undefined' && typeof chrome.i18n?.getUILanguage === 'function') {
      const raw = String(chrome.i18n.getUILanguage() || '').trim();
      if (raw) {
        return raw.replace(/_/g, '-');
      }
    }
  } catch (_) {}
  return 'ja';
}

/**
 * 翻訳キーから現在の表示言語のメッセージを取得する。
 *
 * @param {string} key - _locales/<locale>/messages.json のキー名
 * @param {string | number | Array<string | number> | undefined} [substitutions] - $1..$9 へ埋め込む値
 * @param {string} [fallback=''] - JA_FALLBACK にもキーが無い場合の明示フォールバック文字列
 * @returns {string}
 */
export function t(key, substitutions = undefined, fallback = '') {
  const subs =
    substitutions === undefined || substitutions === null
      ? undefined
      : Array.isArray(substitutions)
        ? substitutions.map((v) => String(v ?? ''))
        : [String(substitutions)];

  try {
    if (typeof chrome !== 'undefined' && typeof chrome.i18n?.getMessage === 'function') {
      const translated =
        subs !== undefined
          ? chrome.i18n.getMessage(key, subs)
          : chrome.i18n.getMessage(key);
      if (typeof translated === 'string' && translated.length > 0) {
        return translated;
      }
    }
  } catch (_) {}

  const template =
    fallback !== ''
      ? fallback
      : Object.hasOwn(JA_FALLBACK, key)
        ? JA_FALLBACK[key]
        : String(key ?? '');

  if (!subs) {
    return template.replace(/\$\$/g, '$');
  }

  // 1パス置換により、引数文字列内に "$2" 等が含まれていても二重展開されないよう保護する
  return template.replace(/\$(\$|\d)/g, (match, token) => {
    if (token === '$') return '$';
    const index = Number(token) - 1;
    if (index >= 0 && index < subs.length) {
      return subs[index];
    }
    return match;
  });
}

/**
 * 数値を現在の UI ロケールに応じた桁区切り文字列へ整形する。
 * @param {number} value
 * @returns {string}
 */
export function formatNumber(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return String(value ?? '');
  try {
    return num.toLocaleString(getUiLocale());
  } catch (_) {
    return num.toLocaleString('ja-JP');
  }
}

/**
 * HTML ドキュメント（または部分ルート要素）内の data-i18n 系属性を一括翻訳し、
 * <html lang="..."> および document.title を現在の UI 言語に同期する。
 *
 * 対応属性:
 * - data-i18n="key"             -> textContent
 * - data-i18n-placeholder="key" -> placeholder 属性
 * - data-i18n-title="key"       -> title 属性
 * - data-i18n-aria-label="key"  -> aria-label 属性
 *
 * @param {Document | Element} [root]
 * @param {string} [pageTitleKey='']
 */
export function applyDocumentI18n(root = globalThis.document, pageTitleKey = '') {
  const doc = globalThis.document;
  if (doc?.documentElement) {
    doc.documentElement.lang = getUiLocale();
  }
  if (pageTitleKey && doc) {
    const nextTitle = t(pageTitleKey, undefined, doc.title || '');
    if (nextTitle) {
      doc.title = nextTitle;
    }
  }
  if (!root || typeof root.querySelectorAll !== 'function') return;

  root.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (key) {
      el.textContent = t(key, undefined, el.textContent || '');
    }
  });

  root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    const key = el.getAttribute('data-i18n-placeholder');
    if (key) {
      el.setAttribute('placeholder', t(key, undefined, el.getAttribute('placeholder') || ''));
    }
  });

  root.querySelectorAll('[data-i18n-title]').forEach((el) => {
    const key = el.getAttribute('data-i18n-title');
    if (key) {
      el.setAttribute('title', t(key, undefined, el.getAttribute('title') || ''));
    }
  });

  root.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
    const key = el.getAttribute('data-i18n-aria-label');
    if (key) {
      el.setAttribute('aria-label', t(key, undefined, el.getAttribute('aria-label') || ''));
    }
  });
}
