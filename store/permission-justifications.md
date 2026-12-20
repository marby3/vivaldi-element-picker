# 権限の正当化・データ申告（提出フォーム用）

## 単一目的（Single purpose）
Let the user pick an element on a web page and hide it, with the rule
saved per site. Nothing else.

## 権限ごとの理由

- **storage**: Save blocking rules (domain + selector), per-block
  enabled/disabled state, and paused sites; sync them between the
  user's devices via browser sync.
- **activeTab**: Identify the current tab so the popup can show rules
  for the current site and start the picker on it.
- **contextMenus**: Add a right-click menu item to start the picker.
- **scripting**: Inject the picker into tabs that were already open
  before the extension was installed/updated, where the content script
  is not yet present.
- **declarativeNetRequest**: Optional, user-opted-in network blocking.
  When the user explicitly checks "also block network" for a picked
  element, block only that resource type (sub_frame or image) from that
  source domain, only when initiated by that one site. Off by default.
- **Host permission <all_urls>**: The user may pick elements on any
  site; the content script must run at document_start on any site to
  hide previously blocked elements before first paint and to run the
  picker UI. Page content is processed locally only to build a selector
  for the element the user selected. No content is transmitted anywhere.

## リモートコード
No. The store package contains all code locally and does not load or
execute remote code. (The folder-install build has a self-updater; it
is excluded from the store package.)

## データ利用の申告
- 収集するデータ: なし（開発者へ送信されるデータはありません）
- ルール（ドメイン＋セレクタ）は端末内／ブラウザ同期のみ
- フォームで「ウェブサイトのコンテンツ」「閲覧履歴」の扱いを聞かれた場合は、
  「端末内でのみ処理し、収集・送信しない」旨を備考に書く。
  チェック必須の形式なら該当項目にチェックし、上記を明記する。
- 認証情報・個人情報・位置情報・金融情報: 一切扱わない
- データの販売・第三者提供: なし
- 目的外利用: なし
