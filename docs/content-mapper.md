# TypeScript から `.maat` を参照する

maat の content mapper は、`.maat` ファイルを仮想の TypeScript に変換します。TypeScript のコードは、要求や決定の識別子を型として参照できます。存在しない識別子の参照は、型エラーになります。

## 前提

- TypeScript は 7.1 以降を使います。自動テストは 7.1.2 を使います
- content mapper は macOS arm64 と Linux x64 に対応します
- 実行ファイルのビルドには Blood 0.0.26 が必要です

## 設定の手順

1. リポジトリの直下で、実行ファイルをビルドします。

   ```sh
   node npm/content-mapper/build.js
   ```

2. 利用するプロジェクトに、`@iwasa-kosui/maat-content-mapper` を依存として追加します。このパッケージは npm に公開していません。`link:` でディレクトリを指定します。

   ```json
   {
     "devDependencies": {
       "@iwasa-kosui/maat-content-mapper": "link:../../npm/content-mapper"
     }
   }
   ```

3. `tsconfig.json` に content mapper を登録します。

   ```json
   {
     "include": ["src"],
     "contentMappers": [{ "package": "@iwasa-kosui/maat-content-mapper", "extensions": [".maat"] }]
   }
   ```

4. `--runExternalCode` を付けて型検査を実行します。

   ```sh
   tsc --noEmit --runExternalCode
   ```

`tsc` は、content mapper という外部のプログラムを起動します。利用者が `--runExternalCode` を指定しない場合、`tsc` はエラー TS18068 を出力します。

動く例は [examples/typescript](../examples/typescript) にあります。

## 参照の書き方

content mapper は JavaScript を出力しません。TypeScript のコードは、`import type` で `.maat` を読み込みます。

```ts
import type { decisions, RequirementId } from "./library.maat";

export const implemented = "extend-online" satisfies RequirementId;
export const status: (typeof decisions)["extension-scope"]["status"] = "decided";
```

論点と決定の DSL のファイルは、次の名前を公開します。

- `requirements`・`questions`・`decisions`
- `RequirementId`・`QuestionId`・`DecisionId`
- `CriterionId`・`OptionId`・`AssumptionId`・`EvidenceId`

要求の型は、要求元の要素を `sources` に持ちます。`source` を書いた要求の型は、出典を `citations` に持ちます。出典は文書名を持ち、指定した場合は節と URL も持ちます。`goal` を書いた要求の型は、上位の目的の識別子を `goal` に持ちます。content mapper は、要求の説明を公開しません。

```ts
import type { requirements } from "./library.maat";

export const upper: (typeof requirements)["extend-online"]["goal"] = "reduce-overdue";
export const cited: (typeof requirements)["extend-online"]["citations"][0]["document"] = "窓口の記録";
```

選択肢の型は、評価がある基準の識別子を `assessed` に持ちます。content mapper は、識別子を論点の基準の順に並べます。content mapper は、評価の文章を公開しません。

```ts
import type { questions } from "./library.maat";

export const assessed: (typeof questions)["extension-scope"]["options"]["reject"]["assessed"] = ["fairness"];
```

論点の型は、前提の論点の識別子を `dependsOn` に持ちます。前提の論点がない論点の `dependsOn` は、空の配列です。

```ts
import type { questions } from "./library.maat";

export const prerequisites: (typeof questions)["extension-scope"]["dependsOn"] = [];
```

制約を定義した論点と決定の DSL のファイルは、`constraints` と `ConstraintId` も公開します。各制約は、強さを `level` に、確認の状態を `verification` に、出典を `source` に持ちます。対象者を指定した制約は、`audience` も持ちます。選択肢の型は、適合する制約を `satisfies` に、違反する制約を `violates` に持ちます。論点の型は、指定した制約を `constraints` に、適用外の制約を `exempted` に持ちます。定義のない制約への参照は、制約の定義が1件もないファイルでも型エラーになります。

```ts
import type { constraints, questions } from "./library.maat";

export const level: (typeof constraints)["any-port"]["level"] = "must";
export const violated: (typeof questions)["port"]["options"]["exact"]["violates"] = ["any-port"];
```

RDRA の DSL のファイルは、要素の種類ごとの一覧を公開します。一覧の名前は `actors` や `usecases` です。識別子の型の名前は `ActorId` や `UsecaseId` です。全ての要素の識別子の型は `ElementId` です。

計画の DSL のファイルは、次の名前を公開します。

- `themes`・`epics`・`milestones`・`sprints`・`tasks`
- `ThemeId`・`EpicId`・`MilestoneId`・`SprintId`・`TaskId`
- `TaskStatus`

`TaskStatus` は、`"not-started"` `"in-progress"` `"done"` `"cancelled"` のいずれかです。各タスクの `status` は、そのタスクの状態のリテラル型です。

```ts
import type { tasks, TaskStatus } from "./plan.maat";

export const state: (typeof tasks)["extend-api"]["status"] = "in-progress" satisfies TaskStatus;
```

論点と決定の DSL のファイルは、工程と保留事項も公開します。

- `Phase`: 工程の語の型
- `parked` と `ParkedId`: 保留事項の一覧と識別子の型

工程を書いた論点は、`phase` を持ちます。保留事項は `phase` と `status` を持ちます。`status` は `"held"` `"taken"` `"dropped"` のいずれかです。

図の内容の DSL のファイルは、次の名前を公開します。

- `figures`: 図の一覧
- `FigureId` と `FigureItemId`: 図と項目の識別子の型

図は `kind` `items` `focus` `pairs` `elements` `requirements` を持ちます。`items` の各項目は、参照する項目を `refs` に持ちます。`elements` と `requirements` は別のファイルを指すので、文字列になります。content mapper は題名と名称を JSDoc に出力し、その他の本文を公開しません。

```ts
import type { figures } from "./figures.maat";

export const voice: (typeof figures)["extension-voices"]["items"]["waiter"]["id"] = "waiter";
```

`decisions` の各項目の `status` は、`"drafted"` `"decided"` `"needs-review"` `"withdrawn"` のいずれかです。決定案は、`adopted` を持ちます。案が参照する内容が変わった場合は、`cause` も持ちます。「要見直し」の決定から作った案は、以前の採用案と見直しの理由を `needsReview` に持ちます。論点の選択肢にない案の採用案は、型エラーになります。

## `.maat` の中の検査

content mapper は、次の3つを `.maat` の型エラーにします。

- content mapper は `assess` の基準の識別子を同じ論点の評価基準への参照として出力します。論点にない基準は、型エラーになります。エディターはこの参照を定義ジャンプ・参照の検索・改名の対象にします。
- content mapper は DSL が拒否する重複を2つ目の記述の位置の型エラー TS2344 にします。対象は識別子・決定・参照・関連・属性・値・操作・評価・要求の出典の重複です。content mapper は重複した2つ目の定義を公開する一覧に含めません。
- content mapper は、次の参照を同じファイルの定義への参照として出力します。対象は保留事項の `taken` の論点と図の中の項目です。定義がない識別子は、型エラーになります。
- content mapper は要求の `goal` を同じファイルの要求への参照として出力します。定義がない識別子は、型エラーになります。エディターはこの参照も定義ジャンプ・参照の検索・改名の対象にします。
- content mapper は論点の `depends-on` を同じファイルの論点への参照として出力します。定義がない識別子は、型エラーになります。エディターはこの参照も定義ジャンプ・参照の検索・改名の対象にします。
- content mapper は計画の DSL の `theme`・`epic`・`milestone`・`sprint`・`after` を同じファイルの定義への参照として出力します。定義がない識別子は、型エラーになります。エディターはこの参照も定義ジャンプ・参照の検索・改名の対象にします。
- content mapper は計画の DSL の `goal-target task` と `goal-target epic` を同じファイルの定義への参照として出力します。定義がない識別子は、型エラーになります。`goal-target question` は、`based-on` と同じく別のファイルの論点を指すので、検査と改名の対象にしません。

## 要見直しな決定

maat は、`cause changed` の対象や以前の採用案を削除したファイルも読み込めます。そのため、content mapper はこれらの削除を型エラーにしません。

- `cause changed` の対象は要求・論点・前提条件・根拠・選択肢です。同じファイルに定義がある対象は、定義への参照になります。content mapper は、選択肢を決定の論点の中で探します。エディターはこの参照を定義ジャンプ・参照の検索・改名の対象にします。定義がない対象は、文字列になります。
- `needs-review` の決定の採用案が論点の選択肢にない場合、採用案は文字列になります。`decided` の決定では、論点の選択肢にない採用案は型エラーになります。

## VS Code での設定

1. TypeScript 7 の拡張機能 `TypeScriptTeam.native-preview` を有効にします。
2. ワークスペースを信頼します。信頼していないワークスペースでは、TypeScript は content mapper を起動しません。
3. 設定 `js/ts.contentMappers.enabled` が `true` であることを確認します。既定値は `true` です。
4. TypeScript のファイルを1つ開きます。maat は、`.maat` を開くだけで拡張機能を起動する仕組みを提供していません。

筆者は、言語サーバー `tsc --lsp --stdio` の応答を自動テストで確認しました。VS Code の画面上の動作は未確認です。

## できないこと

- content mapper は、実行時に読める値を出力しません
- エディターは、`.maat` の中のキーワードを補完しません
- content mapper は、論点と決定の DSL から手法のファイルの要素への参照を検査しません。改名もこの参照に反映されません
- content mapper は計画の DSL から別のファイルの論点・要求・要素への参照を検査しません。改名もこの参照に反映されません
- content mapper は先行関係の循環・開始日と期限の前後・エピックとタスクの論点の重複を検出しません
- content mapper は、要求自身を指す `goal` と `goal` の循環を検出しません
- content mapper は、RDRA の DSL の定義のない参照をエラーにしません
- content mapper は、種類の合わない要素への参照のような DSL の意味の誤りを検出しません。重複だけは型エラーになります
- content mapper は、`cause removed` の対象と `cause changed element` の対象を検査しません。改名もこの対象に反映されません
- content mapper は TypeScript が `@` をタグと解釈しないように、表示名や説明の `@` の前に `\` を追加します。閉じたコードスパンの中の `@` には追加しません。hover を Markdown として表示しないエディターは、この `\` を表示します
- `decisions` は、`decision` ブロックがある論点だけを持ちます
- 論点の改名は、TypeScript のコードの `decisions["..."]` に反映されません
- 言語サーバーは型の中の添字だけで識別子を参照するファイルを、参照の検索と改名の対象にしないことがあります。content mapper を使わない TypeScript でも同じ動作になります
- 構文エラーがある間の `tsc` は構文エラーだけを出力し、型検査の結果を出力しません
