# Multi-Column for X

[日本語](#日本語) | [English](#english)

---

## 日本語

X（旧 Twitter）の複数ページを独立したブラウザウィンドウとしてモニター上に自動整列し、マルチカラム形式で閲覧・一括操作できる Chrome 拡張機能（Manifest V3）です。

> **免責事項**：本拡張機能は個人で開発された非公式ツールであり、X Corp. とは一切関係ありません。

### 主な機能

- **モニター直感レイアウトエディター**
  - モニター画面を模した1画面のエディター上で、カラムの追加・削除・ドラッグ＆ドロップ並べ替え・表示名や URL の編集ができます。
  - 対象モニター（現在のモニター／個別モニター）、幅モード（画面均等／固定幅 `200〜600px`／個別に調整）、寄せ位置（左寄せ／中央／右寄せ）、カラム間隔（`-16〜40px`）をリアルタイムに調整できます。
  - ライトモード／ダークモード（Lights Out）の両方に対応しています。
  - Chrome の表示言語に合わせて **全 7 言語**（日本語・英語・インドネシア語・韓国語・繁体字中国語・スペイン語・ポルトガル語［ブラジル］）で自動表示されます。
- **最大 3 つのレイアウト保存 ＆ ブックマーク 1 クリック起動**
  - 用途に合わせて最大 3 パターンのレイアウトを切り替え・名前変更できます。
  - 右上の「メニュー → ブックマーク起動用URLをコピー」から Chrome のブックマークに登録すると、1 クリックで指定レイアウトを直接起動できます。
- **アカウント ID 設定不要のプリセット 8 種 ＋ カスタム追加**
  - **基本ページ**：ホーム（起動時のタブ `1〜12` 指定に対応）、通知、メンション、チャット、話題、ブックマーク、いいね、Grok
  - **カスタム追加**：検索キーワード、ユーザー（`@ID`）、リスト（ID または URL）、任意の `x.com` ページ URL
- **独立操作パネル**
  - **すべて更新**：開いている全カラムを再読み込み（通信負荷を抑える並列制御付き）
  - **最上部へ**：開いている全カラムを一括で一番上へスクロール
  - **初期配置**：閉じてしまったカラムや位置がずれたウィンドウを、開いている画面は再読み込みせずに元の配置へ整列・前面表示
  - **自動更新**：`1分 / 3分 / 5分 / 10分 / 15分`（初期値 `3分`）の間隔で自動更新
  - **Chrome表示** ／ **すべて閉じる**
- **バックアップ機能**
  - 全 3 レイアウトの設定を JSON ファイルとして書き出し・読み込みできます。

### インストール方法（開発者モードでの読み込み）

1. このリポジトリをダウンロード（または `git clone`）します。
2. Google Chrome のアドレスバーに `chrome://extensions` と入力して開きます。
3. 画面右上の **デベロッパー モード** をオンにします。
4. 画面左上の **パッケージ化されていない拡張機能を読み込む** をクリックし、本リポジトリ内の **`extension`** フォルダを選択します。
5. Chrome 右上の拡張機能アイコンから **Multi-Column for X** をクリックすると、レイアウトエディターが開きます。

### リポジトリ構成

```text
.
├── extension/                  # Chrome 拡張機能本体（Manifest V3 / 外部ライブラリ不使用）
│   ├── manifest.json           # 拡張機能マニフェスト（default_locale: en）
│   ├── _locales/               # 多言語辞書（en / ja / id / ko / zh_TW / es / pt_BR）
│   ├── icons/                  # アイコン画像（16 / 48 / 128 px）
│   └── src/
│       ├── background/         # Service Worker・ウィンドウ整列・Xページ操作・自動更新
│       ├── editor/             # レイアウトエディター（HTML / CSS / ES Modules）
│       ├── panel/              # 独立操作パネル（HTML / CSS / ES Modules）
│       ├── shared/             # 定数・設定正規化・ジオメトリ計算・多言語i18n・SVGアイコン
│       └── styles/             # 共通カラートークン（ライト／ダーク対応）
├── PRIVACY.md                  # プライバシーポリシー（日本語 / English）
├── LICENSE                     # MIT ライセンス
└── README.md                   # 本ドキュメント
```

### プライバシーと安全性

- 個人情報、X のログイン情報、閲覧履歴、利用統計などの収集や外部送信は**一切行いません**。
- レイアウト設定はお使いのブラウザ内（`chrome.storage.local` / `chrome.storage.session`）のみに保存されます。
- 詳細は [PRIVACY.md](./PRIVACY.md) をご覧ください。

### 不具合報告・ご要望

不具合の報告や機能のご要望は、本リポジトリの **GitHub Issues** よりお知らせください。

### ライセンス

[MIT License](./LICENSE)

---

## English

A Chrome Extension (Manifest V3) that arranges multiple X (formerly Twitter) pages as independent, auto-tiled browser windows across your display, complete with a unified control panel.

> **Disclaimer**: This is an independent, unofficial project and is not affiliated with, endorsed by, or sponsored by X Corp.

### Key Features

- **Visual Monitor Layout Editor**
  - Add, remove, drag-and-drop reorder, and edit column titles or URLs in a single-screen visual editor modeled after your monitor.
  - Configure target display (current or specific monitor), column width mode (fit screen / fixed `200–600px` / individual), alignment (left / center / right), and column gap (`-16–40px`) in real time.
  - Supports both Light and Dark (Lights Out) themes.
  - Automatically localized in **7 languages**: English, Japanese, Indonesian, Korean, Traditional Chinese, Spanish, and Portuguese (Brazil).
- **Up to 3 Saved Layouts & 1-Click Bookmark Launch**
  - Save, switch, and rename up to 3 distinct multi-column layouts.
  - Copy a layout launch URL via "Menu → Copy bookmark launch URL" to launch your workspace in one click from Chrome's bookmarks bar.
- **8 Built-in Presets (No Account ID Required) + Custom Pages**
  - **Built-in presets**: Home (supports selecting startup tab `1–12`), Notifications, Mentions, Chat, Explore, Bookmarks, Likes, and Grok.
  - **Custom additions**: Search keywords, user profiles (`@username`), Lists (ID or URL), or any `x.com` URL.
- **Dedicated Control Panel**
  - **Reload All**: Refresh all open columns with concurrency control to keep network load light.
  - **Scroll to Top**: Scroll all open columns back to the top at once.
  - **Reset Layout**: Restore moved or closed columns to their saved positions and bring them to the front without reloading existing windows.
  - **Auto Refresh**: Periodically reload columns at `1 / 3 / 5 / 10 / 15 min` intervals (default `3 min`).
  - **Show Chrome** / **Close All**
- **Backup & Restore**
  - Export and import all 3 layouts as a local JSON file.

### Installation (Load Unpacked)

1. Download or `git clone` this repository.
2. Open `chrome://extensions` in Google Chrome.
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select the **`extension`** folder inside this repository.
5. Click the **Multi-Column for X** icon in the Chrome toolbar to open the layout editor.

### Privacy & Security

- This extension **does not collect or transmit** any personal information, X credentials, browsing history, or analytics.
- All layout settings are stored strictly locally in your browser (`chrome.storage.local` / `chrome.storage.session`).
- See [PRIVACY.md](./PRIVACY.md) for full details and permission justifications.

### Feedback & Issues

To report bugs or share feature requests, please open an issue in **GitHub Issues**.

### License

[MIT License](./LICENSE)
