# プライバシーポリシー / Privacy Policy

最終更新日 / Last Updated: 2026-12-13  
対象拡張機能 / Target Extension: **Multi-Column for X**

---

## 日本語

### 1. ユーザーデータの収集について
**Multi-Column for X**（以下「本拡張機能」）は、ユーザーの個人情報、X（旧 Twitter）のアカウント情報、認証情報（パスワード・Cookie・トークン等）、投稿内容、閲覧履歴、IP アドレス、利用統計データを**一切収集・取得・記録しません**。

### 2. データの保存と外部送信について
- ユーザーが設定したレイアウト情報（表示する X ページの URL、カラム幅、配置、自動更新間隔、テーマ設定など）は、お使いのブラウザ内のローカル領域（`chrome.storage.local`）および一時的なセッション領域（`chrome.storage.session`）のみに保存されます。
- 保存された設定データが開発者や第三者のサーバーへ送信・共有・販売されることは一切ありません。
- 本拡張機能は外部サーバーとの通信、アクセス解析ツール（Google Analytics 等）、広告配信、および外部からのリモートコード読み込みを一切行いません。各カラムのウィンドウは公式の `https://x.com/` ページを直接開くのみで、X 上でのログイン状態や通信はブラウザと X との間で直接処理されます。

### 3. 使用する権限（Permissions）の目的
本拡張機能は、機能提供に必要な最小限の権限のみを使用します。

- **`storage`**：ユーザーが作成したレイアウト設定（`chrome.storage.local`）と、起動中のウィンドウ管理状態（`chrome.storage.session`）をブラウザ内に保存するために使用します。
- **`system.display`**：接続されているモニターの作業領域（サイズと座標）を取得し、複数のウィンドウを画面からはみ出さずに整列させるために使用します。
- **`scripting`** および **`host_permissions` (`https://x.com/*`)**：操作パネルから「最上部へ」を実行した際の画面スクロール処理、および「ホーム」カラムの起動時および更新時に指定したタブ（フォロー中や固定リスト等）を選択する処理のみに使用します。`https://x.com/*` 以外のサイトには一切アクセスしません。
- **`alarms`**：ユーザーが操作パネルで「自動更新」をオンにした間のみ、指定された間隔（1分〜15分）でカラムを再読み込みするタイマーとして使用します。

### 4. 免責事項・非公式表記
本拡張機能は独立して開発された非公式ツールであり、X Corp. とは一切関係ありません（提携・承認・支援を受けたものではありません）。

### 5. お問い合わせ
本プライバシーポリシーまたは本拡張機能に関するご質問・不具合報告は、本リポジトリの **GitHub Issues** よりご連絡ください。

---

## English

### 1. Data Collection
**Multi-Column for X** ("the Extension") **does NOT collect, store, or log** any personal information, X (formerly Twitter) account credentials (passwords, cookies, tokens), post contents, browsing history, IP addresses, or usage analytics.

### 2. Local Storage and No External Transmission
- All user preferences—such as layout configurations, column URLs, widths, alignment, auto-refresh intervals, and theme settings—are stored strictly locally within your browser using `chrome.storage.local` and `chrome.storage.session`.
- No user data or settings are ever transmitted to, shared with, or sold to the developer or any third party.
- The Extension does not use external servers, analytics/tracking SDKs, advertisements, or remote code execution. Each column simply opens official `https://x.com/` pages directly in browser popup windows.

### 3. Permissions Justification
The Extension requests only the minimum permissions required for its single purpose:

- **`storage`**: Used solely to save user layout settings (`chrome.storage.local`) and track active managed popup windows during a session (`chrome.storage.session`) locally in the browser.
- **`system.display`**: Used to read display work-area dimensions and coordinates so popup windows can be tiled accurately across single or multi-monitor setups.
- **`scripting`** and **`host_permissions` (`https://x.com/*`)**: Used strictly on `https://x.com/*` pages to perform user-initiated "Scroll to Top" actions and to select the user-configured tab when launching or reloading a Home column. No other websites are accessed.
- **`alarms`**: Used only when the user explicitly turns on "Auto Refresh" in the control panel to schedule periodic column reloads (1 to 15 minutes).

### 4. Disclaimer
This Extension is an independent, unofficial project and is not affiliated with, endorsed by, or sponsored by X Corp.

### 5. Contact
If you have any questions or issues regarding this Privacy Policy or the Extension, please open an issue via **GitHub Issues** in this repository.
