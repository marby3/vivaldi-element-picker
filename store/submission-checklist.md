# Chrome Web Store 提出チェックリスト（限定公開）

Marby がやること（アカウントと支払いが要る部分だけ）:

1. Chrome Web Store Developer Dashboard に Google アカウントで登録
   - 開発者登録料 **一回だけ $5**（年会費なし）
   - アカウントの2段階認証を有効化（必須）
2. 「新しいアイテム」→ `store/element-picker-store.zip` をアップロード
3. 掲載情報を入力（文面は store/listing-ja.md からコピペ）
   - アイコン128px: icons/icon128.png
   - スクリーンショット: store/screenshot-picker.png / screenshot-popup.png
   - カテゴリ・言語（日本語）・サポートURL・プライバシーポリシーURL
4. プライバシー欄: store/permission-justifications.md の文面を使う
5. 配信: **限定公開（Unlisted）** を選択、無料
6. 審査に提出（数日〜数週間かかることがある。更新のたびに再審査）

審査が通ったら:
- 限定公開リンクから各端末（デスクトップ／Android）にインストール
- 以後の更新は、ボクが store zip を作り直すので、ダッシュボードに
  アップロードして再提出するだけ。端末側は自動更新される
- ルールは旧版からJSONエクスポート→新版でインポートして移行

注意:
- ストア版には自己更新（updater.js）を含めていない（リモートコード規約のため）。
  フォルダ版／CRX版とは別チャネルとして並行運用できる
- 名前は商標回避のため "Element Picker — 要素ブロック" に差し替え済み
- 新規開発者アカウントは拡張スロットが2つまで（2026年8月〜の仕様）らしいので、
  無駄なアイテムを作らないこと
