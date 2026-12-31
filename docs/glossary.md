# 用語集

画面の文言・図の見出し・エージェントの返事は、次の用語を使います。文体は簡潔な業務文の「です・ます調」です。

画面に新しい用語を追加する場合は、同じ変更でこの文書にも追加します。

## 論点と決定

| 画面の用語 | DSL のキーワード |
| --- | --- |
| 論点 | `question` |
| 決定事項 | `decision ... decided` |
| 決定案 | `decision ... drafted` |
| 要見直し | `decision ... needs-review` |
| 取り下げ | `decision ... withdrawn` |
| 未決事項 | `decision` がない `question` |
| 保留事項 | `parked` |
| 選択肢 | `option` |
| 採用案 | `adopt` |
| 採用理由 | `reason` |
| デメリット | `accept` |
| 元の発言 | `said` |
| 見直しの理由 | `cause` |
| 評価基準 | `criterion` |
| 根拠 | `evidence` |
| 前提条件 | `assumption` |

## 制約

| 画面の用語 | DSL のキーワード |
| --- | --- |
| 制約 | `constraint` |
| 出典 | `source` |
| 対象者 | `audience` |
| 強さ | `level` |
| 必須 | `level must` |
| 禁止 | `level must-not` |
| 推奨 | `level should` |
| 非推奨 | `level should-not` |
| 任意 | `level may` |
| 規定なし | `level unspecified` |
| 規格 | `kind standard` |
| 法令 | `kind law` |
| 社内規程 | `kind internal-rule` |
| 契約 | `kind contract` |
| 技術上の制約 | `kind technical` |
| 適合 | `satisfies` |
| 違反 | `violates` |
| 逸脱 | `deviate` |
| 適用外 | `exempt` |
| 確認済み | `verified` |
| 未確認 | `unverified` |

- 制約は、規格や法令のように利用者が選べない内容です。評価基準は案を比較し、制約は案を除外します。
- 出典は、制約を定めた文書の名前と節や条です。
- 対象者は、制約が誰に対する要求かを示します。
- 適合は、選択肢が制約を満たすことです。
- 違反は、選択肢が制約を満たさないことです。
- 逸脱は、推奨か非推奨の制約に反する案を、理由を付けて採用することです。
- 適用外は、人が論点ごとに制約を適用しないと判断することです。
- 未確認は、人が出典を確認していない状態です。

## 画面の名称

画面の名称は、制約の一覧・制約により確定・残る案は確認が必要・適合する案なし・影響範囲・不整合・変更履歴・チャット履歴・チャットに戻る・一括で決定・後で決める・決定案を破棄・再検討・要注意です。

工程名は、企画・要求分析・要件定義・設計・開発計画・テスト・運用です。

## チャット

利用者とエージェントの1つの対話の単位は、チャットと呼びます。画面と API の文言は、会話と呼びません。コードの識別子は `conversation` です。

- 最初のチャットは、`conversation.jsonl` に記録するチャットです。
- 題名は、チャットを区別する名称です。
- 最終更新は、チャットの最後の発言の時刻です。
- 応答中は、エージェントが応答を生成している状態です。
- 回答待ちは、示した論点に利用者がまだ回答していない状態です。

## 図

| 画面の用語 | DSL のキーワード |
| --- | --- |
| 現状（As-Is） | `tense as-is` |
| あるべき姿（To-Be） | `tense to-be` |
| カスタマージャーニーマップ | `journey` |
| ペルソナ | `persona` |
| 行動 | `action` |
| タッチポイント | `touchpoint` |
| 思考 | `thought` |
| 感情 | `feeling` |
| 課題 | `pain` |
| 改善機会 | `opportunity` |
| サービスブループリント | `blueprint` |
| 物的エビデンス | `layer artifact` |
| 顧客の行動 | `layer customer` |
| フロントステージ | `layer frontstage` |
| バックステージ | `layer backstage` |
| サポートプロセス | `layer support` |
| 失敗ポイント | `failure-prone` |
| 待ち時間 | `wait` |
| ステークホルダーの要望 | `voices` |
| 対立 | `clash` |
| デシジョンテーブル | `table` |
| 条件 | `condition` |
| 結果 | `result` |
| 規則 | `rule` |
| 未決 | `undecided` |
| 仮説 | `guess` |

サービスブループリントの線の名称は、インタラクションライン・可視境界線・内部インタラクションラインです。デシジョンテーブルの指摘の名称は、漏れと矛盾です。仮説の印の説明は「未検証」です。

## 計画

| 画面の用語 | DSL のキーワード |
| --- | --- |
| テーマ | `theme` |
| エピック | `epic` |
| タスク | `task` |
| マイルストーン | `milestone` |
| 担当者 | `assignee` |
| 期限 | `due` |
| 先行タスク | `after` |
| 目的 | `aim` |

タスクの状態は、未着手・進行中・完了・中止です。期限を超えたタスクは期限超過と表示します。
