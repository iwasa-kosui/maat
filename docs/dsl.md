# maat の DSL

maat のモデルは `.maat` ファイルに書きます。利用者は、次の4つの DSL を別のファイルに書きます。

- `decisions.maat`: 要求と決定と預かりを書く中心の DSL
- `rdra.maat`: RDRA の要素を書く手法の DSL
- `plan.maat`: 計画を書く DSL
- `figures.maat`: 図の内容を書く DSL

## 共通の書き方

識別子は、小文字の英数字とハイフンで書きます。文字列は `"` で囲みます。文字列の中では `\"` `\\` `\n` `\t` `\r` を使えます。`#` から行末まではコメントです。

システムは、書式を正規化して出力します。コメントは、書いた位置に残します。書いた行がモデルから消えた場合、システムはコメントをファイルの末尾に移します。

## 中心の DSL

```
requirement extend-online "会員は、来館せずに貸出を延長したい" {
  from member
}

question extension-scope "予約が入っている本の延長を認めるか" {
  requirement extend-online
  criterion fairness "予約者の待ち時間"
  option reject "認めない" {
    affects can-extend
    assess fairness "予約者の待ち時間は延びない"
  }
  option allow-once "1回だけ認める" { affects can-extend, loan }
  assumption few-reserved "予約が入る本は少ない" unverified
  evidence reservation-count "予約件数の集計" { supports reject }
}

decision extension-scope decided {
  adopt reject
  reason "予約者の待ち時間を優先する"
  accept "延長できない会員が来館する"
}
```

### 要求

`requirement` は要求を定義します。`from` には、要求の出どころである手法の要素を書きます。

### 問い

`question` は問いを定義します。ブロックには次の行を書きます。

- `requirement`: 問いが答える要求。必須です
- `phase`: 問いを扱う工程。任意です
- `criterion`: 比較の基準
- `option`: 選択肢。`affects` には、選択肢が影響する手法の要素を書きます。`assess` には、比較の基準ごとの評価を書きます
- `assumption`: 前提。末尾に `unverified` `verified` `falsified` のいずれかを書きます
- `evidence`: 根拠。`supports` には、根拠が支持する選択肢を書きます

### 選択肢の評価

利用者は、選択肢のブロックに `assess 基準の識別子 "評価の文章"` の形で評価を書きます。評価は任意です。利用者は、一部の基準だけに評価を書けます。

システムは、次の評価を拒否します。

- 1つの選択肢の中にある、同じ基準の2つ目の評価
- 選択肢の問いにない基準の評価

システムは、評価がある選択肢を複数行で出力します。システムは、`affects` の行を先に出力し、評価を問いの基準の順に並べます。システムは、評価がない選択肢を1行で出力します。

利用者やエージェントは、評価が残っている基準を削除できません。利用者やエージェントが基準を削除する場合は、先にその基準の評価を削除します。

システムは、採用案の評価が変更または削除されると、決定を「見直しが必要」にします。システムは、評価の追加では決定の状態を変えません。評価の追加は、根拠の追加と同じ扱いです。

### 決定

`decision` は、同じ識別子の問いに対する決定です。状態は `drafted` `decided` `needs-review` `withdrawn` のいずれかです。

- `drafted`: 決定の案です。`adopt` `reason` `said` を書きます。`accept` と `cause` と `needs-review` のブロックは任意です
- `decided`: `adopt` `reason` `accept` を書きます
- `needs-review`: `decided` の3行と `cause` を書きます。`cause` は `cause changed element loan` の形で、変更か削除と、その対象を示します。変更は `changed`、削除は `removed` です。対象の種類は `element` `requirement` `question` `assumption` `evidence` `option` です。`question` は、問いの表示名の変更を示します。`option` は、採用案の表示名、`affects`、評価のいずれかの変更と、採用案の削除を示します。評価の追加は、この変更に含みません
- `withdrawn`: `reason` だけを書きます

決定の案は、次の形で書きます。

```
decision extension-scope drafted {
  adopt allow-once
  reason "待っている人を優先しながら、1回は延ばせるようにする"
  accept "次の予約者の受け取りが遅くなる"
  said "基本は待ってる人優先、でも1回くらいは延ばしたい"
}
```

`said` には、案のもとになった利用者の発言を書きます。利用者が受け入れる代償をまだ話していない案は、`accept` の行を持ちません。システムは、`adopt` `reason` `accept` `said` `cause` `needs-review` の順に出力します。

「見直しが必要」の決定から作った案は、`needs-review` のブロックに以前の内容を持ちます。ブロックには `adopt` `reason` `accept` `cause` の4行を全て書きます。ブロックの外の `cause` は案を作った後の変更を示し、ブロックの中の `cause` は見直しの契機を示します。案を取り消すと、システムはブロックの内容で「見直しが必要」の決定に戻します。

```
decision extension-scope drafted {
  adopt allow-once
  reason "1回だけなら待つ人の影響が小さい"
  said "1回くらいは延ばしたい"
  needs-review {
    adopt reject
    reason "予約者の待ち時間を優先する"
    accept "延長できない会員が来館する"
    cause changed assumption few-reserved
  }
}
```

案を作った後に、案が参照する要素・要求・前提・根拠・選択肢か問いの題名が変わると、システムは `cause` の行を追加します。`cause` の行の形は `needs-review` と同じです。システムは、案の状態を「見直しが必要」にしません。システムは、案が採用する選択肢の削除を拒否します。システムは、`needs-review` のブロックの採用案の削除も拒否します。

### 工程

工程は、次の語で書きます。

- 企画: `planning`
- 要求分析: `analysis`
- 要件定義: `definition`
- 設計: `design`
- 開発計画: `roadmap`
- テスト: `testing`
- 運用: `operation`

利用者は、問いの工程を `phase analysis` の形で書きます。工程の変更は、決定の状態を変えません。

### 預かり

`parked` は、いまの工程と違うために預かった話を定義します。

```
parked extension-count "延長回数の持ち方" {
  phase design
  said "貸出テーブルに延長回数のカラムを足すだけじゃない?"
}
```

ブロックには次の行を書きます。

- `phase`: この話を取り上げる工程。必須です
- `said`: 利用者の元の発言。任意です
- `taken`: 取り上げた印。同じ行に関連する問いの識別子を書けます
- `dropped "理由"`: 不要になった印

`taken` と `dropped` の行がない項目は、預かり中です。エージェントは、預かり中の項目だけを取り上げるか不要にできます。システムは、預かりを問いと決定の後ろに出力します。

## 図の内容の DSL

ファイルの先頭に `figures` を書きます。

```
figures

voices extension-voices "予約が入っている本の延長" {
  focus waiter
  requirements extend-online
  voice borrower "借りている会員" "もうちょっと読みたい" {
    guess
  }
  voice waiter "予約して待っている会員" "早く回してほしい" {
    evidence reserver-voices
  }
  clash borrower waiter
}
```

図は `種類 識別子 "題名" { }` の形で定義します。種類は `journey` `blueprint` `table` `robustness` `voices` の5つです。

どの図にも、次の行を書けます。

- `focus`: 注目させる項目の識別子
- `elements`: 関係する RDRA の要素
- `requirements`: 関係する要求

段階や項目の識別子は、1つの図の中で一意です。

### 根拠と推測

利用者は、次の項目に根拠の行を1つ書けます。対象は段階・ブループリントの項目・規則・ロバストネス図の項目・声です。

- `evidence 根拠の識別子`: 中心の DSL の根拠
- `source "出どころ"`: 出どころの短い文
- `guess`: 推測

行がない項目は推測です。システムは、推測の項目に `guess` を出力します。

### カスタマージャーニーマップ

`journey` には、次の行を書きます。

- `tense`: 現状は `as-is`、これからの姿は `to-be` です。省くと現状です
- `persona "名称" "状況"`: 人物像。必須です
- `stage 識別子 "名称" { }`: 段階

段階には `action` `touchpoint` `thought` `pain` `opportunity` を繰り返し書けます。`feeling` には `-2` から `2` の整数を1つ書けます。

### サービスブループリント

`blueprint` には `tense` と `stage 識別子 "名称"` と `item 識別子 "名称" { }` を書きます。項目には次の行を書きます。

- `stage`: 属する段階。必須です
- `layer`: 層。必須です
- `duration "時間"`: 所要時間
- `failure-prone`: 失敗しやすい箇所
- `wait`: 待ちが生じる箇所
- `next`: つながる項目

層の語は次の5つです。

- `artifact`: 客が目にする物
- `customer`: 客の行動
- `frontstage`: 窓口の対応
- `backstage`: 裏側の作業
- `support`: 支える仕組み

### デシジョンテーブル

`table` には次の行を書きます。

- `condition-element`: 対応する RDRA の条件
- `result "名称"`: 結果の名称
- `condition 識別子 "名称" values "値", "値"`: 条件と取りうる値
- `rule 識別子 { }`: 規則

規則には `when 条件の識別子 "値"` と `then "結果"` を書きます。結果が決まっていない規則には `undecided` を書きます。規則に書かない条件は、どの値にも当てはまります。

システムは、どの規則にも当てはまらない組み合わせを抜けとして報告します。システムは、同じ組み合わせで結果が異なる規則を矛盾として報告します。条件の値の組み合わせは512件までです。

### ロバストネス図

`robustness` には次の行を書きます。

- `usecases`: 対応するユースケース
- `node 識別子 種類 "名称" { }`: 項目。種類は `actor` `boundary` `control` `entity` です
- `link 識別子 識別子`: 接続

エンティティには `attributes "属性"` と `information 要素の識別子` を書けます。

システムは、次の組み合わせ以外の接続を違反として報告します。システムは、違反がある図も読み込みます。

- アクターとバウンダリ
- バウンダリとコントロール
- コントロールとコントロール
- コントロールとエンティティ

### 要望の対立

`voices` には `voice 識別子 "立場" "声"` と `clash 識別子 識別子` を書きます。

### 図の内容の検査

システムは、次の内容を拒否します。

- 重複した図と項目の識別子
- 図の中にない項目への参照
- 中心の DSL にない要求と根拠への参照
- 条件にない値を書いた規則
- エンティティでない項目の属性と情報

利用者やエージェントは、図が参照している要求と根拠を削除できません。システムは定義のない手法の要素への参照を拒否せず、不整合として報告します。システムは、図の内容と RDRA の要素の種類の一致を検査しません。

## 計画の DSL

ファイルの先頭に `plan` を書きます。計画の DSL のファイルは `plan.maat` です。

```
plan

theme self-service "来館せずに使えるようにする" {
  achieves extend-online
}

epic online-extension "貸出の延長をオンラインで受け付ける" {
  theme self-service
  based-on extension-scope
  milestone spring-release
  touches loan, can-extend
}

milestone spring-release "春の公開" due 2027-03-31

task extend-api "延長の処理を追加する" in-progress {
  epic online-extension
  assignee "開発担当"
  start 2027-01-12
  due 2027-02-05
  after define-limit
}

task define-limit "延長の上限を定義する" done 2027-01-08

task old-form "紙の申込書を廃止する" cancelled "窓口の運用で継続するため"

task notify "会員に案内する"
```

定義の順は自由です。利用者は、後で定義する識別子を参照できます。システムは、テーマ、エピック、マイルストーン、タスクの順に出力します。ブロックの行は、各項目で1回だけ書けます。

日付は `YYYY-MM-DD` の形で書きます。システムは、実在しない日付と、1970年から2199年までの範囲を外れる日付を構文エラーにします。

### テーマ

`theme` はサービス提供で目指す方向を定義します。ブロックには次の行を書けます。

- `aim`: 狙いの文章
- `achieves`: 達成する要求

### エピック

`epic` は決定を実行するまとまりを定義します。ブロックには次の行を書けます。

- `aim`: 狙いの文章
- `theme`: 属するテーマ
- `based-on`: 基づく問い。複数の問いを書けます
- `milestone`: マイルストーン
- `touches`: 対象の手法の要素

### マイルストーン

`milestone` は日付の節目を1行で定義します。`due` には目標日を書きます。目標日は任意です。

### タスク

`task` は作業を定義します。表示名の後ろには、状態を書きます。状態を省くと、タスクは未着手です。

- `in-progress`: 進行中
- `done 完了日`: 完了
- `cancelled "理由"`: 中止

ブロックには次の行を書けます。

- `description`: 説明
- `epic`: 属するエピック
- `based-on`: 基づく問い。エピックに指定していない問いを1つだけ書けます
- `milestone`: マイルストーン。省くと、タスクはエピックのマイルストーンを使います
- `assignee`: 担当者
- `start` と `due`: 開始日と期限
- `after`: 先行タスク。複数のタスクを書けます。システムは、中止した先行タスクを待つ対象から外します
- `touches`: 対象の手法の要素

### 計画の検査

システムは、次の内容を拒否します。

- 同じ種類の中の重複した識別子
- 定義のないテーマ、エピック、マイルストーン、先行タスクへの参照
- 中心の DSL にない問いと要求への参照
- 循環する先行関係
- 期限より後の開始日
- エピックに指定済みの問いを書いたタスク

システムは、定義のない手法の要素への参照を拒否せず、不整合として報告します。利用者は、他の項目が参照しているテーマ、エピック、マイルストーン、タスクを削除できません。利用者は、テーマが参照している要求も削除できません。

### タスクの状態の変更

画面とエージェントは、次の変更だけを実行できます。

- 未着手から進行中、完了、中止
- 進行中から完了、未着手、中止
- 完了から進行中
- 中止から未着手

利用者がファイルを手作業で編集する場合、システムはこの制限を適用せず、編集の前後の状態を変更履歴に記録します。

## RDRA の DSL

ファイルの先頭に `method rdra` を書きます。

```
method rdra

actor member "会員"
information loan "貸出"
condition can-extend "延長可否" { uses loan-kind }
variation loan-kind "貸出区分" { "通常" "短期" }

usecase extend-loan "貸出を延長する" {
  information loan
  condition can-extend
}
```

### 要素の定義

要素は `種類 識別子 "表示名"` で定義します。内容がある要素は、続けて `{ }` のブロックを書きます。識別子は、全ての要素で一意です。

`description "説明"` は、どの要素のブロックにも1行だけ書けます。

関連は、関連元の要素のブロックに1行ずつ書きます。多くの行は `種類 識別子` の形で、関連先を示します。

定義のない識別子への参照は書けます。システムは、この参照を不整合として報告します。定義した要素と異なる種類での参照は、エラーになります。

### 利用者と外部システム

```
actor-group people "利用者" {
  actor member
}

actor member "会員" {
  information loan
}

external-group partners "連携先" {
  external mail
}

external mail "メール配信"
```

- `actor-group` には `actor` を書きます
- `external-group` には `external` を書きます
- `actor` には `information` を書けます。公式の仕様書だけにある任意の関連です

### 業務

```
business lending "貸出業務" {
  buc borrow
}

buc borrow "本を借りる" {
  activity apply
  activity approve
  scene counter
}

activity apply "申し込む" {
  actor member
  usecase lend
  screen form
  next approve "在庫がある場合"
}

scene counter "窓口" {
  actor member
  usecase lend
}
```

- `business` には `buc` を書きます
- `buc` には `activity` と `scene` を書きます
- `activity` には `usecase` `screen` `actor` を書きます。任意の関連として `information` と `timer` も書けます
- `next` は次のアクティビティを示します。分岐の条件は、後ろに文字列で書きます
- 条件が異なれば、同じ遷移先の `next` を複数書けます
- `scene` には `usecase` `screen` `actor` を書きます

### システムとの境界

```
usecase lend "貸し出す" {
  screen form
  event notify
  information loan create, update
  condition can-extend
  timer daily
}

screen form "申込画面" {
  actor member
  external mail
}

event notify "通知する" {
  external mail
  actor member
}

timer daily "毎日"
```

- `usecase` には `screen` `event` `information` `condition` `timer` を書きます
- `usecase` の `information` には、操作を `create` `read` `update` `delete` で書けます。システムは、操作をこの順に並べて出力します
- `screen` には `actor` と `external` を書きます
- `event` には `external` を書きます。任意の関連として `actor` も書けます

### 情報と状態

```
context circulation "流通" {
  information loan
  state-model loan-state
  condition can-extend
  variation loan-kind
}

information loan "貸出" {
  attribute "返却期限"
  information book
  state-model loan-state
  variation loan-kind
}

state-model loan-state "貸出状態" {
  state lent
  state returned
}

state lent "貸出中" initial {
  to returned by give-back
}

state returned "返却済み" final

condition can-extend "延長可否" {
  uses loan-kind
  uses loan-state
}

variation loan-kind "貸出区分" {
  "通常"
  "短期"
}
```

- `context` には `information` `state-model` `condition` `variation` を書きます
- `information` には、属性を `attribute` で書きます。関連先は `information` `state-model` `variation` です
- `state-model` には `state` を書きます
- `state` の表示名の後ろには、開始の印 `initial` と終了の印 `final` を書けます
- `to` は状態遷移の遷移先を示します。`by` には契機のユースケースを書きます。`by` は省略できます
- `condition` は、`uses` でバリエーションか状態モデルを示します
- `variation` には、値を文字列で並べます

## 親子関係と状態遷移の制約

子は、親を1つだけ持ちます。遷移元と遷移先の状態が別々の状態モデルに属する場合は、エラーになります。どちらかの状態がどの状態モデルにも属さない場合、システムは不整合として報告します。

## 不整合

システムは次の内容を不整合として報告します。

- 参照はあるが定義がない要素
- どの関連にも現れず、中心のモデルと計画からも参照されない要素
- どのユースケースも参照しない情報
- 定義済みのユースケースを契機に持たない状態遷移
- 状態モデルに属さない状態を含む状態遷移
- 中心のモデルか計画が参照しているが、定義がない要素

## 影響範囲

システムは、起点の要素から関連を双方向にたどります。直接の関連の距離は1です。状態遷移は、遷移元、遷移先、契機のユースケースを互いに結びます。

親子関係は、親から子へも、子から親へもたどります。ただし、子から上って届いただけの親からは、ほかの子へ下りません。

親が、子から上る以外の関連でも起点とつながる場合は、その親のほかの子も影響範囲に含めます。親自身を経由するつながりは数えません。起点が親の場合は、その子を全て含めます。ほかの子の距離は、子から上る以外の関連で親に届く経路をもとに数えます。
