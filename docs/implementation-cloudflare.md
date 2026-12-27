# Cloudflare 側の実装・運用

## 担当範囲

このアプリのサーバー側の正本は Cloudflare Worker と D1 です。画面から同一オリジンの `/api/*` を呼び、Worker が認証・権限確認・入力検証を行って D1 を読み書きします。`worker/index.ts` が API と静的ファイル配信の入口です。画面側は `src/` と `pages/`、出題ロジックは `src/engine/`、API 呼び出しと端末内状態は `src/lib/` にあります。

ブラウザーの `localStorage` は画面設定、ゲストの端末内データ、ログイン中に送信待ちの学習イベントなどを保持します。アカウントと同期済みの学習状態は D1 を正本とします。ログイン利用者の学習イベントは `/api/sync` で同期し、`event_id` で再送を重複排除します。自作テストの解答は端末内のみで、同期・ランキング・クラス集計・研究データには入りません。

## D1 のデータ構成

全体スキーマの正本は [`../worker/schema.sql`](../worker/schema.sql) です。主なテーブルは次のとおりです。

| 用途 | テーブル | 内容 |
| --- | --- | --- |
| 利用者・ログイン | `users`, `email_auth`, `sessions`, `rate_limits` | 名簿・権限・同意、メール認証状態、セッションのハッシュ、レート制限 |
| 教材 | `books`, `items` | 教科・教材・問題。自作テストも `books` / `items` で管理 |
| 学習 | `item_state`, `daily_log`, `daily_book_log`, `sync_events` | 利用者ごとの習熟状態、日次集計、教材別集計、同期イベントの重複排除 |
| 教員機能 | `notices`, `notice_reads`, `exam_events`, `audit_log` | お知らせと既読、共有・個人試験日程、権限操作の監査記録 |
| 研究・集計 | `research_data`, `ranking_cache`, `settings` | 研究セット記録、ランキング用キャッシュ、アプリ設定 |

学習状態や日次記録は `user_id` で利用者データに結びつきます。研究用セット記録は別テーブル `research_data` に仮名 ID (`pid`) で保存し、利用者 ID や名簿情報を格納しません。管理者の研究用エクスポートでは、研究協力に同意した生徒に限定し、学習集計も HMAC-SHA256 の `pid` に置き換えます。鍵 `RESEARCH_PID_KEY` は他の鍵と分けて Secret として管理します。

個人メールの認証用には `email_hash` を使い、通常の認証フローでは画面表示用の `email_enc` 列にマスク済みアドレスを保存します（暗号化済みメールアドレスを保存するという意味ではありません）。ローカル用のデモ seed には架空のデモアドレスが含まれます。学校メールの名簿照合には `school_email_hash` を使い、初回照合後は Google の不変 ID `google_sub` で紐づけます。

## 新規 DB と既存 DB の更新

- 新しい D1 を作る場合は `worker/schema.sql` を適用します。
- 既存 DB の更新は `worker/migrations/` の SQL を番号順に適用します。現在の追加分は `0001_init.sql` から `0009_book_choice_count.sql` までです。
- これらのマイグレーションはこのリポジトリで管理する SQL です。**対象 DB に適用済みのファイルを再適用しないでください。** `npm run deploy` の前に、本番 DB の現在のスキーマと次に適用すべきファイルを確認します。

ローカル開発では:

```sh
npm ci
npm run db:schema
npm run db:seed
npm run dev
```

本番の例（適用状況を確認し、バックアップ後に未適用のファイルを1つずつ実行）:

```sh
node scripts/backup.mjs --remote
npx void db execute --remote --file worker/migrations/0006_daily_book_log.sql
npx void db execute --remote --file worker/migrations/0007_exam_events.sql
```

上の2つは、対象 DB にまだ適用されていない場合だけ実行する例です。ファイル名を推測して一括実行したり、初期化用 `worker/schema.sql` を稼働中の DB に上書き適用したりせず、適用後に列・インデックスと関連 API を確認してください。

### seed の注意

`npm run db:seed` は `scripts/seed.mjs` で `worker/seed.sql` を生成し、デモデータを入れます。この SQL は教材・アカウント・ログなど複数テーブルの**全レコードを削除**してから再投入するため、**ローカル専用です。本番 D1 で絶対に実行しないでください。** 本番教材の更新は教員画面の管理機能または内容をレビューした個別の更新 SQL を使います。

## Cloudflare の設定値

Worker の D1 バインディング `DB` と Worker 名・公開設定は [`../void.config.ts`](../void.config.ts) にあります。以下の設定は Cloudflare の Variables / Secrets で管理し、値をソースや README に書かないでください。

| 名前 | 種別 | 用途 |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID` | Variable | GAS が中継する Google ID トークンの `aud` 検証 |
| `SCHOOL_DOMAIN` | Variable | 許可する学校ドメイン |
| `GOOGLE_JWKS_URL` | Variable（任意） | Google 署名鍵 URL。未設定時は既定 URL を使う |
| `RESEND_API_KEY` | Secret | メール確認コードの送信 |
| `EMAIL_FROM` | Variable | 送信元メールアドレス |
| `RESEARCH_PID_KEY` | Secret | 研究用仮名 ID の HMAC 鍵 |
| `DEMO_EMAILS` | ローカル専用 Variable | デモ宛先へのログインコードを開発応答に含める。本番には設定しない |

ローカル専用の `.env` は `.gitignore` 対象です。`RESEARCH_PID_KEY` は本番バックアップや公開設定とは分けて保管してください。設定の追加・変更後は、ログイン、メール送信、研究データ出力の各 API を対象環境で確認します。

## ビルド・配備

```sh
npm test
npm run typecheck
npm run build
npm run deploy
```

GitHub Actions は `main` への push または手動実行で `npm ci`、テスト、型チェック、`npm run deploy` を実行します。Actions から配備するには `CLOUDFLARE_API_TOKEN` を Repository Secret に登録します。`CLOUDFLARE_WORKERS_SUBDOMAIN` は Repository Variable で指定します（ソースに書かない）。

配備後は少なくとも `/api/health` の DB 接続と教材数を確認し、認証が必要な画面/API と静的画面の読み込みを検証します。Worker コードに保持期間削除の `scheduled` handler はありますが、実行頻度は Cloudflare 側の Cron Trigger 設定でも確認してください。ハンドラーがあるだけでは定期実行の設定済みを意味しません。

## バックアップと保持期間

```sh
node scripts/backup.mjs --remote
node scripts/backup.mjs --remote --r2
node scripts/retention.mjs --remote              # dry-run
node scripts/retention.mjs --run --remote        # 承認後に削除
```

バックアップは `backups/` に保存され、R2 にも置く場合は既定の DB 名に対応する `<DB_NAME>-backups` バケットが必要です。バックアップ実物は Git に含めません。復元確認には [`../scripts/restore-check.mjs`](../scripts/restore-check.mjs) を使います。

保持期間処理の対象は `sessions`、`audit_log`、`sync_events`、期限切れの `rate_limits` です。`item_state` と `daily_log` はこの処理で削除しません。`--run --remote` は本番データを変更するため、実行前に対象件数とバックアップを確認してください。

## 実装状況の読み方

P1〜P3 の機能実装・テスト記録は [`verification.md`](./verification.md) にあります。本番デプロイ記録にある版と現在のソース・マイグレーションが同じとは限りません。変更を配備する前に、差分、D1 の適用状況、外部サービスの設定を個別に照合してください。
