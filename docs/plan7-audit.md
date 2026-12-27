# 計画書 第7版との突合点検（2026-12-27）

点検の基準は `テスト等練習サイト_設計書_第7版.pdf`（26ページ、抽出テキストで全章を確認）。対象は `main` の `e4d11a4` 時点の実装（Worker・出題エンジン・画面・GAS・スキーマ・マイグレーション）。`DESIGN.md` は見た目の基準であり、この点検の基準には使っていない。

## 1. 計画書と一致していた主な項目

| 計画書 | 実装 | 確認先 |
| --- | --- | --- |
| 5.3 重みの式（未出題×4、誤答上限12・半減期7日、経過上限4、直近600秒×0.05、遅さ上限3、速さ下限0.25、FAST/SLOW 2000/5000・4000/10000ms） | `computeWeight` が同じ式・定数。選択式/入力式/書き込みで FAST/SLOW を切替 | `src/engine/scoring.ts`, `src/engine/types.ts` |
| 5.4 セット5/10/20（標準10）、再出題2〜4問後・最大2回・最大2問延長、初回のみ状態更新、飛ばすは再出題なし | `SetSession` / `planSet` / `scheduleRetry`、`SetupView` の `SIZES=[5,10,20]` | `src/engine/session.ts`, `src/views/SetupView.tsx` |
| 5.5 習熟段階 L0〜L3、別日2回正解で L1→L2、入力式2回で L2→L3、誤答で1段階下がる（L1据え置き）、入力式オフは L1止まり | `applyAnswer` / `modeForLevel` | `src/engine/scoring.ts` |
| 5.6 期限逆算（残り2日以下は新規0、ceil(未習/(残り日数−2)) を日付ごとに固定） | `SetupView` と `deadlinePlans` | `src/views/SetupView.tsx`, `src/App.tsx` |
| 5.7 1.2秒未満は端末・サーバ双方で無効、解答時間0〜60秒、総時間整合 | `isTooFast` / `clampAnswerMs` / `timeSuspicious` / `applyEvents` | `src/engine/scoring.ts`, `worker/index.ts` |
| 5.8 書き込み型の自己採点（○/△/×）、△は err+0.5・再出題1回、日次は自力に計上 | `submitWriting` / `applyAnswer` / `applyEvents` | `src/views/QuizView.tsx`, `src/engine/scoring.ts` |
| 5.9 タイマー25分＋5分休憩、4回ごと20分、教科別設定、離席時間はタイマーを止める | `QuizView` の `timerPhase` と `visibilitychange` | `src/views/QuizView.tsx`, `src/App.tsx` |
| 6.1〜6.4 正規化（大小文字・空白、かな統一、分数小数）、数学 Mulberry32 と seed 再現、式型は選択のみ | `normalizeWord` / `normalizeReading` / `parseNumberLoose` / `math.ts` | `src/engine/scoring.ts`, `src/engine/math.ts` |
| 6.5 自作テスト（作成・共有範囲・ニックネーム表示・ゲスト不可） | `/api/my-tests`、`MyTestsView` | `worker/index.ts`, `src/views/MyTestsView.tsx` |
| 8.3 同期規則（event_id 冪等、未来5分補正、30日より古いもの拒否、回数加算・状態は新しい順、時間上限、認証エラーでキュー保持） | `validateEvents` / `applyEvents` / `flush` | `worker/index.ts`, `src/App.tsx` |
| 8.5 起動時に user_id が変わったら端末内データを消す、進行中セットは1日で破棄 | `adoptUser` / `activeSession.savedAt` 判定 | `src/lib/store.ts`, `src/App.tsx` |
| 9.1 主要エンドポイントとレート制限（bootstrap 10/分、books 20/分、sync 30/分・256KB、progress 20/分、メール送信 3/時・IP20/時、コード5回、link 5/日、claim IP10/時・学籍番号5/日、notices 10/分、ranking 10/分、devices 10/分、class analytics 10/分、export 5/日） | 実装済み。差分は §2 に記載 | `worker/index.ts` |
| 9.2 応答形式 `{ok,data}` / `{ok,code,message}`、権限はサーバ側ロール、他人の user_id は 403 | `json` / `fail` / `foreignUser` / `role` 判定 | `worker/index.ts` |
| 10.1 IDトークンの署名・iss・aud・期限・hd・sub 検証、初回は名簿メール照合、以後 google_sub | `verifyGoogleIdToken` / `/api/auth/school` | `worker/index.ts`, `tests/auth.test.ts` |
| 10.3 6桁・10分・1回・5回（DB側で加算）、応答は登録有無で同じ、仮アカウントは統合まで集計・ランキング除外、統合・破棄でメール削除 | `email/start` / `email/verify` / `claim/start` / `claims/:id/resolve` | `worker/index.ts` |
| 10.4 Cookie HttpOnly・Secure・SameSite=Strict・`__Host-`、絶対期限90日、端末5台で最古を自動失効、解除は即時無効 | `setCookie` / `createSession` / `currentSession` | `worker/index.ts` |
| 11.2/11.3 CSP・HSTS・nosniff・Referrer-Policy、同一オリジンのみ、出力エスケープ | `void.config.ts` の本番ヘッダー、React の文字列描画 | `void.config.ts` |
| 11.4 ゲストは同梱サンプルのみ・サーバへ送らない・ランキング等に含めない | `loadBooks`（同梱JSON）、`subject !== "my"` の送信条件 | `src/lib/books.ts`, `src/App.tsx` |
| 11.5 同意者のみ `research_data` に pid で保存、撤回時は同じ pid を削除、鍵は Secret 分離 | `pseudonymId` / `/api/me` / `/api/export/research` | `worker/index.ts` |
| 11.7 保管期間削除（sessions 30日、audit_log 1年、sync_events 30日、rate_limits） | `retentionPlan` と毎日 Cron `17 3 * * *` | `worker/retention.ts`, `crons/retention.ts` |
| 4.5 ランキングの対象（ゲスト・仮アカウント・自作テスト・無効解答・再出題を除く）と指標（初回正解数、クラスは1人あたり平均、個人は上位10名＋自分の順位） | `cnt_ranked` の加算条件と `/api/ranking` の SQL。集計方法の差分は D1 | `worker/index.ts` |

## 2. 計画書との差分・未実装・計画外変更

| # | 計画書 | 計画書の内容 | 実装の現状 | 影響 | 優先度 |
| --- | --- | --- | --- | --- | --- |
| D1 | 4.5 / 8.2 / 12.1 | ランキングは1時間ごとの Cron Trigger で `ranking_cache` に集計し、表示時は読むだけ | `ranking_cache` テーブルはあるが読み書きなし。`/api/ranking` が毎回 `daily_log` を全件集計し、個人順位も全参加者を取得して算出。Cron は保持期間削除のみ | 計画書が明記する「表示の都度、全件を走査しない」に反する。利用者増で読み取りが増える | 高 |
| D2 | 3.3 / 9.2 | 全APIの入力検証を Valibot の型で行い、想定外の項目は拒否 | `valibot` は依存にあるが未使用。`worker/index.ts` と `worker/import.ts` の手書き検証。未知フィールドは黙って無視 | 検査漏れの温床。計画書の技術選定と不一致 | 中 |
| D3 | 3.3 / 11.2 S7 | D1 は Drizzle のパラメータ化クエリのみ | Drizzle 未使用。`env.DB.prepare(...).bind(...)` の手書きSQL。文字列連結はユーザー入力を含まない箇所のみ | S7（SQLインジェクション）は実質満たすが、技術選定と不一致 | 低 |
| D4 | 8.1 / 8.2 | `sets` / `set_problems` / `device_sessions` テーブル | 3テーブルなし。学習範囲は端末内 `activeSession`、端末は `sessions` で代替 | 計画書のデータ関係図と不一致。端末解除・セッションは `sessions` で機能する | 中 |
| D5 | 10.4 | セッションは30日（使うたびに延長）、絶対期限90日 | `currentSession` は `revoked_at` と `absolute_expires_at` のみ判定し、`last_seen_at` の30日失効を判定しない。Cookie の `Max-Age=30日` はログイン時のみ設定で、利用のたびに延長しない。毎日の保持期間 Cron が古い行を削除するため遅延は最大約1日 | 30日を超えて使われなかったセッションが最大1日弱有効になり得る。延長仕様とも不一致 | 中 |
| D6 | 9.3 / 10.1 | 中継は毎回 IDトークンを Authorization に付けて転送。Chromebook は毎回認証し Cookie を残さない | IDトークンを付けるのは `/api/auth/school` のみ。同エンドポイントが通常のセッション Cookie を発行し、GAS はユーザープロパティに Cookie を保存して以後の要求に付ける | Chromebook も Cookie セッションで動作し、端末解除の対象になる。計画書の「Cookie を残さない」と不一致 | 中 |
| D7 | 9.1 | `POST /api/auth/claim/verify` で仮アカウントのコードを検証 | 専用パスはなく、`claim/start` が作った `email_auth` を `POST /api/auth/email/verify` で検証して仮アカウントのセッションを発行 | 機能は同等。API パスが計画書と異なる | 低 |
| D8 | 9.2 | JSON のみ。Content-Type が異なるものは拒否 | `req.json()` をそのまま呼び、Content-Type の必須チェックがない（`foreignUser` の判定に使うだけ） | `text/plain` などでも JSON 本文なら受理される。CSRF は Origin と CSRF ヘッダーで別途防いでいる | 中 |
| D9 | 9.1 | `claims` 1分10回、`devices` 1分10回、`import` 1分5回 | `claims`（一覧・resolve）と `DELETE /api/devices/:id` にレート制限なし。`import` は10回/分 | 計画書の制限表と不一致 | 低 |
| D10 | 11.5 | 研究用記録は別テーブルで、保存時点から利用者IDを持たず pid のみ | `research_data` は計画どおりだが、`/api/export/research` が `daily_log` と `item_state` も利用者IDで読み出して書き出し時に pid へ置換して返す | 保存は分離されているが、書き出し時に利用者IDと結びつく処理が残る。計画書の「保存する時点から持たない」と表現が揃わない | 中 |
| D11 | 8.4 | 削除された項目の学習状態は90日残してから消す。答えだけ変わった項目は引き継ぐか確認 | 削除項目は `items` だけ削除し `item_state` は残したまま（90日後の削除処理なし）。答え変更は `answerChanged` を集計・表示するが確認ダイアログはなく自動で引き継ぐ | 削除済み項目の記録が残り続ける。答え変更の確認フローが簡略 | 低 |
| D12 | 6.2 | 英単語の `distractors` は項目IDの配列（JSON）、候補上位から重み付きで5語 | 文字列（意味）の配列を保存。出題時は一様シャッフルで必要数選ぶ | 意味を直したとき候補側の表記が古くなり得る。重み付き選択ではない | 低 |
| D13 | 5.8 | 書き込み型の×は最大2回再出題、ただし「×を2回続けたら答えを表示し再出題しない」 | `SetSession.answer` は `maxRetries=2` で、初回×のあと2回再出題（計3回誤答）まで予約し得る。答えの表示は毎回行う | 計画書内の記述（最大2回と2回連続で打ち切り）が両立しないため、実装は「最大2回」を採用 | 低 |
| D14 | 5.7 | 総時間の整合は経過時間×1.05超で時間項目を破棄 | `timeSuspicious` は `+2000ms` の余裕を加える | 不正判定が計画書より2秒緩い | 低 |
| D15 | 5.7 | 1.2秒未満は端末とサーバ双方で無効 | 書き込み型（自己採点）は1.2秒未満でも無効にしない（端末・サーバとも） | 書き込み型は時間を評価に使わないため実害は小さいが、文言とは差 | 低 |
| D16 | 4.2 | 誤答フィードバックの「次へ」は最短0.8秒後 | フィードバック直後から「次へ」を押せる（待ち時間なし） | 誤タップで先に進み得る。UX の差 | 低 |
| D17 | 8.5 / 3.4 | 教材は版つきで IndexedDB に保存し、通信できなくても取得済み教材で学習継続 | IndexedDB 未使用。同梱JSONのみ端末内にあり、サーバ登録教材（`target1900ver6` など）は `/api/books/:id` の取得結果を保持しない | オフライン時はサーバ登録教材を出題できない | 中 |
| D18 | 5.9 | `study_sec` は学習した時間（離席時間を含めない） | 解答時間 `ms` の合計から算出。タイマーの休憩・待機時間は含まない | 学習時間の定義が計画書より狭い | 低 |
| D19 | 6.2 | 効果音3つ（合計約92KB）を本体に含める | 外部ファイルなしで WebAudio のサイン波を合成 | 容量・オフライン要件は満たすが、音源は計画書と別物 | 低 |
| D20 | 11.4 | 体験の途中と結果画面にログインを促す表示 | ホーム・ログイン導線にはあるが、結果画面と出題画面に専用の促しはない | ゲストが記録を残すにはログインが必要と気づきにくい | 低 |
| D21 | 4.4 / 9.1 | 画面一覧・エンドポイント表にない追加 | 4択/6択切替（`books.choice_count`）、番号範囲指定、`/api/health`、`/api/auth/school`、`/api/auth/logout`、`/api/my-tests`、`/api/me`、`/api/exams`、`/api/notices/read`、`/api/teacher/notices/:id`、`/api/teacher/books/:id/settings`、`/api/audit`、`/api/teacher/daily-activity`、試験カレンダー、音声読み上げ・音声入力、テーマ3択、左バー折りたたみ | 要件で追加したもの（4択/6択・番号範囲）と、運用に必要な追加。計画書には未記載 | 低（計画書側の更新が必要） |
| D22 | 12.2 | 授業の一斉起動に備え、起動時の通信は画面側で0〜3秒の乱数の待ちを入れて分散 | `src/App.tsx` の `boot` は待ちを入れず即時に学校ログインと bootstrap を送る | GAS の同時実行上限に対する分散が未実装 | 低 |
| D23 | 13.2 / 13.3 | 実測・安全テストの記録 | V5（40台同時起動）、V15（学校IDトークンの実測）、GAS実画面、V13（選択肢目視）、V14（メール到達時間）は未実施または学校アカウント待ち | 計画書の完了条件に対して未測定が残る | 中 |
| D24 | 3.4 / 8.2 | ドキュメントと実装の整合 | `docs/implementation-cloudflare.md` のマイグレーション範囲が `0008` までだった（`0009_book_choice_count.sql` 未反映） | 今回の点検で修正 | — |

## 3. 判定

- 出題エンジン・同期・認証・権限・保持期間・画面の主要機能は計画書の数値・規則と一致している。
- 計画書の必須技術・運用に照らして優先的に埋めるべき差分は D1（ランキングの Cron 集計と `ranking_cache`）、D2（Valibot）、D5（30日無使用失効）、D8（Content-Type 拒否）。
- D4・D6・D7・D10 は設計判断の差分であり、機能は代替手段で成立している。計画書を正とするか実装に合わせて計画書を改訂するかを決める必要がある。
- D21 の計画外追加は、ユーザー要件（4択/6択切替・番号範囲指定）と運用拡張によるもの。計画書の機能一覧・API表に追記するのが望ましい。
- 未検証の D23 は、学校アカウント・実機が必要な項目として残る。
