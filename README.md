# 謎解き予定 → カレンダー

Notion「謎解き予定」から、選んだメンバーが参加する予定を .ics にして、各自のカレンダー（iPhone / Mac / Google カレンダーなど）に追加するページです。

公開ページ: https://sprite1603.github.io/nazotoki-calendar/

## しくみ

```
GitHub Actions（scripts/build.mjs）──▶ Notion API
        │  メンバーごとの .ics と data.json を作る
        ▼
GitHub Pages（index.html が data.json を読んで表示、ボタンで .ics を開く）
```

- push したとき、1 時間ごと、Actions タブの「Run workflow」を押したときに Notion の最新を取り直します
- Notion のキーはリポジトリの Secrets に保存するので、ページやコードには出ません

## 初期設定（最初の 1 回だけ）

1. **Secrets にキーを登録**
   Settings → Secrets and variables → Actions → New repository secret
   - Name: `NOTION_API_KEY`
   - Secret: Notion インテグレーションのキー（`ntn_...`）
2. **Pages の公開方法を Actions にする**
   Settings → Pages → Build and deployment → Source を **GitHub Actions** にする
3. **初回の公開**
   Actions タブ →「Notion から予定を取得して公開」→「Run workflow」

※ Notion 側で、インテグレーションが「謎解き予定」DB に接続されている必要があります（DB の「…」→「接続」）。

## 使い方

- メンバーを選ぶと、追加される予定の一覧が表示されます（初期状態は今日以降のみ。「過去の予定も含める」にチェックで全件）
- 「カレンダーに追加」を押すと .ics が開きます
  - iPhone: Safari で押す →「すべてを追加」
  - Mac: ダウンロードした .ics を開く → 追加先カレンダーを選択
  - Google カレンダー: 設定 →「インポート」で .ics を選択

## メモ

- 終了時刻のない予定は、「所要時間（分）」があればその長さ、無ければ 120 分で登録されます（`scripts/build.mjs` の `DEFAULT_MINUTES`）
- 各予定には Notion のページ ID から作った固定の UID が付いています。2 回目以降に追加すると、アプリによっては既存の予定が更新されますが、重複して入ることもあります
- 更新間隔は `.github/workflows/pages.yml` の `cron` で変えられます（公開リポジトリなので Actions は無料）
- 公開リポジトリで 60 日間 push が無いと、GitHub が定期実行を自動で止めます。止まったら Actions タブから再開してください
