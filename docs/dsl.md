# maat の DSL

maat のモデルは `.maat` ファイルに書きます。利用者は、次の4つの DSL を別のファイルに書きます。

- `decisions.maat`: 要求と制約と決定と保留事項を書く論点と決定の DSL
- `rdra.maat`: RDRA の要素を書く手法の DSL
- `plan.maat`: 計画を書く DSL
- `figures.maat`: 図の内容を書く DSL

## 共通の書き方

識別子は、小文字の英数字とハイフンで書きます。文字列は `"` で囲みます。文字列の中では `\"` `\\` `\n` `\t` `\r` を使えます。`#` から行末まではコメントです。

システムは、書式を正規化して出力します。コメントは、書いた位置に残します。書いた行がモデルから消えた場合、システムはコメントをファイルの末尾に移します。

## 論点と決定の DSL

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

### 制約

`constraint` は、利用者が選べない内容を定義します。評価基準は案を比較し、制約は案を除外します。

```
constraint loopback-any-port "loopback の redirect_uri は、リクエスト時の任意のポートを許可する" {
  kind standard
  source "RFC 8252" section "7.3"
  url "https://www.rfc-editor.org/rfc/rfc8252#section-7.3"
  level must
  verified
  applies redirect-destination
}

question loopback-port "ポート番号をどう照合するか" {
  requirement native-sign-in
  constraint loopback-any-port
  option exact-port "ポート番号も完全一致を求める" {
    violates loopback-any-port "登録時と異なるポートを拒否する"
  }
  option any-port "ポート番号の違いを認める" {
    satisfies loopback-any-port
  }
}
```

制約のブロックには次の行を書きます。

- `kind`: 種別。必須です。`standard` `law` `internal-rule` `contract` `technical` のいずれかです
- `source "文書名" section "節や条"`: 出典。必須です
- `url`: 出典の URL。任意です。`http://` か `https://` で始めます
- `audience "対象者"`: 誰に対する要求か。任意です。認可サーバーやクライアントのように書きます
- `level`: 強さ。必須です。`must` `must-not` `should` `should-not` `may` `unspecified` のいずれかです
- `verified` か `unverified`: 出典の確認の状態。必須です
- `applies`: 適用対象の要素。任意です
- `applies-requirement`: 適用対象の要求。任意です

論点のブロックには次の行を書けます。

- `constraint 識別子`: この論点に適用する制約
- `exempt 識別子 "理由"`: この論点で適用しないと人が判断した制約

選択肢のブロックには次の行を書けます。

- `satisfies 識別子 "理由"`: 制約に適合します。理由は任意です。理由は同じ行に書きます
- `violates 識別子 "理由"`: 制約に違反します。理由は必須です

決定のブロックには `deviate 識別子 "理由"` を書けます。この行は、推奨か非推奨の制約に反する案を採用した理由です。`needs-review` のブロックにも同じ行を書けます。システムは、1つのブロックの中にある同じ制約の2つ目の `deviate` の行を拒否します。

利用者が制約を削除すると、システムは適合・違反・指定・適用外の行も削除します。システムは、決定の `deviate` の行を決定の記録として残します。

システムは次の内容を拒否します。

- 重複した制約の識別子
- 定義のない制約を指す `constraint` `exempt` `satisfies` `violates`
- 1つの選択肢の中にある、同じ制約の2つ目の判定
- `applies-requirement` の定義のない要求
- 制約の適用対象の要求の削除

システムは、手作業の編集で違反する案の決定を書いたファイルも読み込みます。直前の版と比べて違反が新しい場合、システムはその決定を要見直しにします。

### 制約の取り込み

利用者は、画面の制約の一覧に、`constraint` だけを書いた断片を貼り付けて取り込めます。システムは、識別子が同じで内容が異なる制約の変更前と変更後を示し、利用者が置き換えるかを選びます。確認の状態は、断片の記載のとおりになります。

### 論点

`question` は論点を定義します。ブロックには次の行を書きます。

- `requirement`: 論点が答える要求。必須です
- `phase`: 論点を扱う工程。任意です
- `constraint` と `exempt`: 適用する制約と適用外の制約。任意です
- `criterion`: 評価基準
- `option`: 選択肢。`affects` には、選択肢が影響する手法の要素を書きます。`assess` には、評価基準ごとの評価を書きます
- `assumption`: 前提。末尾に `unverified` `verified` `falsified` のいずれかを書きます
- `evidence`: 根拠。`supports` には、根拠が支持する選択肢を書きます

### 選択肢の評価

利用者は、選択肢のブロックに `assess 基準の識別子 "評価の文章"` の形で評価を書きます。評価は任意です。利用者は、一部の基準だけに評価を書けます。

システムは、次の評価を拒否します。

- 1つの選択肢の中にある、同じ基準の2つ目の評価
- 選択肢の論点にない基準の評価

システムは、評価がある選択肢を複数行で出力します。システムは `affects` の行を先に出力し、評価を論点の評価基準の順に並べます。システムは、評価がない選択肢を1行で出力します。

利用者やエージェントは、評価が残っている基準を削除できません。利用者やエージェントが基準を削除する場合は、先にその基準の評価を削除します。

システムは採用案の評価が変更または削除されると、決定を「要見直し」にします。システムは、評価の追加では決定の状態を変えません。評価の追加は、根拠の追加と同じ扱いです。

### 決定

`decision` は、同じ識別子の論点に対する決定です。状態は `drafted` `decided` `needs-review` `withdrawn` のいずれかです。

- `drafted`: 決定案です。`adopt` `reason` `said` を書きます。`accept` と `cause` と `needs-review` のブロックは任意です
- `decided`: `adopt` `reason` `accept` を書きます
- `needs-review`: `decided` の3行と `cause` を書きます。`cause` は `cause changed element loan` の形で変更か削除とその対象を示します。変更は `changed`、削除は `removed` です。対象の種類は `element` `requirement` `question` `assumption` `evidence` `option` `constraint` です。`question` は、論点の表示名の変更を示します。`option` は採用案の削除か、表示名・`affects`・評価のいずれかの変更を示します。評価の追加は、この変更に含みません
- `withdrawn`: `reason` だけを書きます

決定案は、次の形で書きます。

```
decision extension-scope drafted {
  adopt allow-once
  reason "待っている人を優先しながら、1回は延ばせるようにする"
  accept "次の予約者の受け取りが遅くなる"
  said "基本は待ってる人優先、でも1回くらいは延ばしたい"
}
```

`said` には、案のもとになった利用者の発言を書きます。利用者がデメリットをまだ話していない案は、`accept` の行を持ちません。システムは、`adopt` `reason` `accept` `said` `cause` `needs-review` の順に出力します。

「要見直し」の決定から作った案は、`needs-review` のブロックに以前の内容を持ちます。ブロックには `adopt` `reason` `accept` `cause` の4行を全て書きます。ブロックの外の `cause` は案を作った後の変更を示し、ブロックの中の `cause` は見直しの理由を示します。案を取り消すと、システムはブロックの内容で「要見直し」の決定に戻します。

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

案を作った後に参照先の要素・要求・前提・根拠・選択肢か論点の題名が変わると、システムは `cause` の行を追加します。`cause` の行の形は `needs-review` と同じです。システムは、案の状態を「要見直し」にしません。システムは、案が採用する選択肢の削除を拒否します。システムは、`needs-review` のブロックの採用案の削除も拒否します。

### 工程

工程は、次の語で書きます。

- 企画: `planning`
- 要求分析: `analysis`
- 要件定義: `definition`
- 設計: `design`
- 開発計画: `roadmap`
- テスト: `testing`
- 運用: `operation`

利用者は、論点の工程を `phase analysis` の形で書きます。工程の変更は、決定の状態を変えません。

### 保留事項

`parked` は、現在の工程と違うために保留した事項を定義します。

```
parked extension-count "延長回数の持ち方" {
  phase design
  said "貸出テーブルに延長回数のカラムを足すだけじゃない?"
}
```

ブロックには次の行を書きます。

- `phase`: この話を取り上げる工程。必須です
- `said`: 利用者の元の発言。任意です
- `taken`: 取り上げた印。同じ行に関連する論点の識別子を書けます
- `dropped "理由"`: 不要になった印

`taken` と `dropped` の行がない項目は、保留中です。エージェントは、保留中の項目だけを取り上げるか不要にできます。システムは、保留事項を論点と決定の後ろに出力します。

## 図の内容の DSL

ファイルの先頭に `figures` を書きます。

```
figures

voices extension-voices "予約が入っている本の延長" {
  focus waiter
  requirements extend-online
  voice borrower "借りている会員" "読み終えるまで借りたい" {
    guess
  }
  voice waiter "予約して待っている会員" "早く回してほしい" {
    evidence reserver-voices
  }
  clash borrower waiter
}
```

図は `種類 識別子 "題名" { }` の形で定義します。種類は `journey` `blueprint` `table` `robustness` `voices` `scenario` `dfd` `er` `sequence` の9つです。

どの図にも、次の行を書けます。

- `focus`: 注目させる項目の識別子
- `elements`: 関係する RDRA の要素
- `requirements`: 関係する要求
- `compare`: 選択肢ごとに図を切り替える論点。利用者は `blueprint` と `dfd` と `er` と `sequence` と `scenario` にだけ書けます。`scenario` では必須です

段階や項目の識別子は、1つの図の中で一意です。利用者は、`variant` の項目・データの流れ・エンティティ・関連・参加者・メッセージ・枠に本体と同じ識別子を使えます。利用者は、`plan` の手順に別の `plan` の手順と同じ識別子を使えます。

### 根拠と仮説

利用者は、次の項目に根拠を1つ書けます。対象は段階・ブループリントの項目・規則・ロバストネス図の項目・声・入力値・固定値・データフロー図の項目とデータの流れ・ER図のエンティティと関連・シーケンス図の参加者とメッセージと枠です。利用者は、入力値と固定値の根拠を同じ行の末尾に書きます。

- `evidence 根拠の識別子`: 論点と決定の DSL の根拠
- `source "出どころ"`: 出どころの短い文
- `guess`: 仮説

利用者が根拠を書かない項目は、仮説です。システムは、仮説の項目に `guess` を出力します。

利用者は、固定値に限り、根拠の代わりに `definition` を書けます。`definition` は定義値を示します。定義値は、単位の換算の係数、割合の分母、案の定義から決まる値です。システムは、定義値を仮説として扱いません。利用者は、入力値に `definition` を書けません。利用者は、測定か確認が必要な値に `definition` を書きません。

### カスタマージャーニーマップ

`journey` には、次の行を書きます。

- `tense`: 現状は `as-is`、あるべき姿は `to-be` です。省くと現状です
- `persona "名称" "状況"`: ペルソナ。必須です
- `stage 識別子 "名称" { }`: 段階

段階には `action` `touchpoint` `thought` `pain` `opportunity` を繰り返し書けます。`feeling` には `-2` から `2` の整数を1つ書けます。

### サービスブループリント

`blueprint` には `tense` と `stage 識別子 "名称"` と `item 識別子 "名称" { }` を書きます。項目には次の行を書きます。

- `stage`: 属する段階。必須です
- `layer`: 層。必須です
- `duration "時間"`: 所要時間
- `failure-prone`: 失敗ポイント
- `wait`: 待ちが生じる箇所
- `next`: つながる項目

層の語は次の5つです。

- `artifact`: 物的エビデンス
- `customer`: 顧客の行動
- `frontstage`: フロントステージ
- `backstage`: バックステージ
- `support`: サポートプロセス

#### 選択肢で切り替える図

利用者は、論点の選択肢ごとに内容が変わるブループリントを書けます。図は `compare 論点の識別子` と `variant 選択肢の識別子 { }` を持ちます。

```
blueprint check "画像の確認" {
  compare image-check
  stage register "登録"
  item inspect "画像の不備を自動で検査" {
    stage register
    layer support
    guess
  }
  variant accountant {
    drop inspect
    item look "経理が全件を目視" {
      stage register
      layer backstage
      guess
    }
  }
}
```

利用者は、図の本体に選択肢で変わらない内容を書きます。`variant` には次の行を書きます。

- `drop`: その選択肢で表示しない本体の項目
- `item`: その選択肢で置き換える項目と追加する項目。本体と同じ識別子の `item` は本体の項目を置き換えます

システムは、選択肢ごとに次の内容を表示します。

- 本体から `drop` の項目を除いた内容
- 同じ識別子の項目を置き換えた内容
- 新しい識別子の項目を追加した内容

システムは、`drop` の項目を指す `next` を表示から除きます。システムは、`variant` がない選択肢に本体を表示します。

システムは、`variant` がない選択肢も含めて全ての選択肢の表示を比べます。システムは、次の内容を「案によって変わる箇所」として示します。

- 名称・段階・層・所要時間・印のいずれかが異なる項目
- 一部の選択肢にない項目
- 一部の選択肢にない矢印

システムは、`next` や根拠だけが異なる項目を強調しません。システムは、表示中の選択肢にない項目の名称を図の下に示します。

利用者は、`compare` をブループリントとデータフロー図と ER図とシーケンス図と案の流れと試算に指定できます。システムは、ブループリントの次の内容を拒否します。

- `variant` がない `compare`
- `compare` がない `variant`
- 存在しない論点と、その論点にない選択肢
- 同じ選択肢の `variant` の重複
- 本体にない項目の `drop`
- 1つの `variant` で同じ項目を2回指定した内容
- 差分を適用した後に、存在しない段階や項目を参照する内容

利用者やエージェントは、図が参照している選択肢を削除できません。削除する場合は、先に図を置換します。

### デシジョンテーブル

`table` には次の行を書きます。

- `condition-element`: 対応する RDRA の条件
- `result "名称"`: 結果の名称
- `condition 識別子 "名称" values "値", "値"`: 条件と取りうる値
- `rule 識別子 { }`: 規則

規則には `when 条件の識別子 "値"` と `then "結果"` を書きます。結果が決まっていない規則には `undecided` を書きます。規則に書かない条件は、どの値にも当てはまります。

システムは、どの規則にも当てはまらない組み合わせを漏れとして報告します。システムは、同じ組み合わせで結果が異なる規則を矛盾として報告します。条件の値の組み合わせは512件までです。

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

### ステークホルダーの要望

`voices` には `voice 識別子 "立場" "声"` と `clash 識別子 識別子` を書きます。

### 案の流れと試算

`scenario` は、1つの論点の選択肢ごとに、手順と比較項目の値を並べて比べる図です。利用者は `compare` を必ず書きます。

```
scenario disposal "廃棄までの流れと紙の量" {
  compare disposal-timing
  input receipts "1か月の領収書" unit "枚" range 100 2000 step 50 default 600 guess
  input days "確認までの日数" unit "営業日" range 1 20 step 1 default 3 guess
  constant workdays "1か月の営業日数" unit "日" value 20 guess
  metric held "社員が保管する紙" unit "枚" round nearest
  metric retake "紙からの撮り直し"
  plan after-check {
    step shoot "領収書を撮影して登録" by "社員"
    step check "画像と申請を確認" by "経理"
    step shred "紙を廃棄" by "社員" mark change
    step redo "紙から撮り直して再登録" by "社員" when exception
    value held "receipts / workdays * days"
    text retake "できる"
  }
}
```

利用者は、`scenario` に次の行を書きます。

- `input 識別子 "名称" unit "単位" range 最小値 最大値 step 刻み default 既定値`: 利用者が画面で変える値
- `constant 識別子 "名称" unit "単位" value 値`: 固定の値。利用者は、定義値の行の末尾に `definition` を書きます
- `metric 識別子 "名称"`: 比較項目。利用者は `unit "単位"` を省けます。利用者は数値の比較項目に `round nearest` を書きます
- `plan 選択肢の識別子 { }`: 1つの選択肢の案

利用者は、数値を整数で書きます。利用者は小数を書けないので、割合には整数で表せる基準を使います。利用者は、「1000件あたり」のような基準を入力値か比較項目の名称に書きます。利用者は、単位には「件」のような数え方だけを書きます。利用者は、すべての選択肢の `plan` をそろえる必要はありません。

利用者は、`plan` に次の行を書きます。

- `step 識別子 "名称"`: 手順。利用者は、担当者を `by "名称"`、案によって変わる手順を `mark change`、例外の場合の手順を `when exception` で示します
- `value 比較項目の識別子 "式"`: 数値の比較項目の値
- `text 比較項目の識別子 "文章"`: 文章の比較項目の値

利用者は、`plan` で一部の比較項目の値を省けます。

式は、入力値と固定値の識別子を `+` `-` `*` `/` と括弧でつないだものです。利用者は、演算子の前後に空白を置きます。利用者は、式に数値を直接書けません。利用者は、割る数に識別子を1つだけ書きます。システムは、順序を示すのに必要な括弧だけを出力します。

システムは、割る数の名前の積を分母として持ち、最後に1回だけ四捨五入します。システムは、加算と減算で分母の名前の最小の共通の積を使います。システムは、値による約分をしません。

システムは、既定値で式を計算して、四捨五入した試算値を示します。式が仮説の入力値か固定値を参照する場合、システムは試算値にも仮説の印を付けます。

システムは、`scenario` の次の内容を拒否します。

- `compare` がない内容
- `plan` が1件もない内容
- 存在しない論点と、その論点にない選択肢
- 同じ選択肢の `plan` の重複
- 1つの `plan` で重複した手順の識別子と、重複した比較項目の値
- `metric` にない比較項目の値
- 数値の比較項目の `text` と、文章の比較項目の `value`

数値の規則は次の6つです。

- 入力値の最小値は既定値以下で、既定値は最大値以下です
- 入力値の刻みは0より大きい値です
- 入力値の既定値は、最小値に刻みの整数倍を足した値です
- 式が参照する識別子は、入力値か固定値の識別子です
- 式の割る数は最小値が正の値です
- 式の計算結果と途中の計算の値と丸めの値は、-9007199254740991 から 9007199254740991 までの範囲です。システムは、入力値の範囲の全体についてこの上限を検査します。検査では、減算を加算として数え、分子の2倍に分母を足した値も上限の対象にします

エージェントが追加か置換する図が数値の規則に反する場合、システムは変更を拒否します。利用者が手で編集したファイルが数値の規則に反する場合、システムはファイルを読み込み、不整合として示します。

件数の上限は次の3つです。

- 入力値と固定値は、合わせて8件
- 比較項目は8件
- 1つの `plan` の手順は12件

システムは、上限を超える図の追加と置換を拒否します。システムは、上限を超える保存済みの図を不整合として示します。

### データフロー図

`dfd` は、外部実体と処理とデータの保存先の間のデータの流れを示す図です。利用者は次の行を書きます。

- `external 識別子 "名称" { }`: 外部実体
- `process 識別子 "名称" { }`: 処理
- `store 識別子 "名称" { }`: データの保存先
- `flow 識別子 送り元の識別子 送り先の識別子 "データの名称" { }`: データの流れ

利用者は `{ }` に根拠を1つ書けます。利用者は `{ }` を省けます。

```
dfd accounting "会計への連携" {
  compare accounting-link
  process journal "仕訳を作成" {
    guess
  }
  store claims "経費申請" {
    guess
  }
  flow f1 claims journal "確認済みの申請" {
    guess
  }
  variant csv {
    external accountant "経理" {
      guess
    }
    flow f2 journal accountant "仕訳のCSV" {
      guess
    }
  }
}
```

項目とデータの流れの識別子は、1つの図の中で重ねません。利用者は、`compare` を指定した図に `variant 選択肢の識別子 { }` を書きます。`variant` には次の行を書きます。

- `drop`: その選択肢で表示しない本体の項目とデータの流れ
- `external` `process` `store` `flow`: その選択肢で置き換える内容と追加する内容。本体と同じ識別子は本体の内容を置き換えます

システムは、`drop` した項目につながる本体のデータの流れを表示から除きます。システムは、`variant` がない選択肢に本体を表示します。システムは、次の内容を「案によって変わる箇所」として示します。

- 名称か種類が異なる項目
- 送り元か送り先かデータの名称が異なるデータの流れ
- 一部の選択肢にない項目とデータの流れ

システムは、次の内容を本体と差分の適用後の両方で拒否します。システムは、手で編集したファイルの内容も拒否します。

- `variant` がない `compare` と、`compare` がない `variant`
- 存在しない論点と、その論点にない選択肢
- 同じ選択肢の `variant` の重複と、1つの `variant` で同じ内容を2回指定した内容
- 図にない項目を送り元か送り先にしたデータの流れ
- 送り元と送り先が同じデータの流れ
- 本体にない内容の `drop`
- 項目とデータの流れの両方に使った識別子

データの流れの片側は、必ず処理にします。システムは、エージェントが追加か置換する図に、外部実体どうし、データの保存先どうし、外部実体とデータの保存先を直接つなぐデータの流れがある場合、変更を拒否します。利用者が手で編集したファイルの同じ内容は、システムが読み込んで不整合として示します。

システムは、入力か出力のデータの流れがない処理を不整合として示します。システムは、この指摘を理由に変更を拒否しません。

件数の上限は次の2つです。

- 外部実体と処理とデータの保存先は、合わせて24件
- データの流れは40件

### ER図

`er` は、データのエンティティごとの属性とエンティティの間の関連を示す図です。利用者は次の行を書きます。

- `entity 識別子 "名称" { }`: エンティティ
- `relation 識別子 端1の識別子 端1の多重度 端2の識別子 端2の多重度 { }`: 関連

利用者は、エンティティの属性を `{ }` の中の `attribute "属性名"` の行で書きます。利用者は、エンティティと関連の `{ }` に根拠を1つ書けます。利用者は `{ }` を省けます。利用者は、属性がないエンティティも定義できます。

```
er lending "貸出のデータ" {
  compare extension-record
  entity member "会員" {
    attribute "会員番号" pk
    attribute "メールアドレス" unique
    guess
  }
  entity loan "貸出" {
    attribute "貸出番号" pk
    attribute "会員番号" fk
    guess
  }
  relation borrows member one loan zero-many {
    guess
  }
  variant column {
    entity loan "貸出" {
      attribute "貸出番号" pk
      attribute "会員番号" fk
      attribute "延長回数"
      guess
    }
  }
  variant table {
    entity extension "延長" {
      attribute "延長番号" pk
      attribute "貸出番号" fk
      guess
    }
    relation extends loan one extension zero-many {
      guess
    }
  }
}
```

利用者は、属性名の後ろに次の印を書けます。

- `pk`: 主キー
- `fk`: 外部キー
- `unique`: 一意

利用者は、1つの属性に複数の印を書けます。利用者は、複合主キーを複数の属性の `pk` で表します。システムは、図の属性の行に印を `PK` `FK` `一意` と表示します。

利用者は、端の識別子の後ろにその端の多重度を次の語で書きます。

- `one`: 1
- `zero-one`: 0または1
- `one-many`: 1以上
- `zero-many`: 0以上

システムは、自己参照の関連と多対多の関連を受け付けます。システムは、同じ2つのエンティティの間の複数の関連も受け付けます。

利用者は、エンティティと関連の識別子を1つの図の中で重ねません。利用者は、`compare` を指定した図に `variant 選択肢の識別子 { }` を書きます。`variant` には次の行を書きます。

- `drop`: その選択肢で表示しない本体のエンティティと関連
- `entity` `relation`: その選択肢で置き換える内容と追加する内容。本体と同じ識別子は本体の内容を置き換えます

システムは、本体と同じ識別子のエンティティを属性も含めて置き換えます。利用者は、置き換える `entity` に全ての属性を書きます。システムは、`drop` したエンティティにつながる本体の関連を表示から除きます。システムは、`variant` がない選択肢に本体を表示します。

システムは、表示中の選択肢の図を他の全ての選択肢の図と比べます。システムは、次の内容を「案によって変わる箇所」として示します。

- 名称が異なるエンティティ
- 端のエンティティか多重度が異なる関連
- 一部の選択肢にないエンティティと関連
- 名称と印が同じ属性が他の選択肢の同じエンティティにない属性

システムは、属性だけが異なるエンティティについて属性の行だけを強調します。システムは、属性の順序だけの違いと根拠だけの違いを強調しません。システムは、端1と端2を入れ替えただけの関連も強調しません。

システムは、表示中の選択肢にないエンティティと関連の名称を図の下に示します。システムは、関連の名称を「会員と貸出の関連」の形で示します。システムは表示中の選択肢と他の選択肢の両方にあるエンティティについて、他の選択肢だけにある属性も図の下に示します。システムは、属性を「貸出の延長回数」の形で示します。システムは、印だけが異なる属性を図の下に示しません。

システムは、次の内容を本体と差分の適用後の両方で拒否します。システムは、手で編集したファイルの内容も拒否します。

- `variant` がない `compare` と、`compare` がない `variant`
- 存在しない論点と、その論点にない選択肢
- 同じ選択肢の `variant` の重複と、1つの `variant` で同じ内容を2回指定した内容
- 図にないエンティティを端にした関連
- 本体にない内容の `drop`
- エンティティと関連の両方に使った識別子

システムは、同じ印を2回書いた属性と4種類以外の多重度の語を構文エラーにします。

エージェントが追加か置換する図の同じエンティティに属性名の重複がある場合、システムは変更を拒否します。利用者が手で編集したファイルの同じ内容は、システムが読み込んで不整合として示します。

システムは、次のエンティティを不整合として示します。システムは、この指摘を理由に変更を拒否しません。

- 属性があるのに `pk` の属性がないエンティティ
- `fk` の属性があるのに、関連が1本もないエンティティ

件数の上限は次の3つです。

- エンティティは12件
- 関連は20件
- 1つのエンティティの属性は20件

システムは、上限を超える図の追加と置換を拒否します。システムは、上限を超える保存済みの図を不整合として示します。

### シーケンス図

`sequence` は、参加者の間でやり取りするメッセージの順番を示す図です。利用者は次の行を書きます。

- `participant 識別子 "名称" { }`: 参加者。システムは、書いた順に参加者を左から並べます
- `message 識別子 送信元の識別子 送信先の識別子 "内容" 種類 { }`: メッセージ。本体に書いた順が本体の順番です
- `frame 識別子 opt "条件" メッセージの識別子, ... { }`: 条件を満たす場合の枠
- `frame 識別子 loop "条件" メッセージの識別子, ... { }`: 繰り返しの枠
- `frame 識別子 alt "条件" メッセージの識別子, ... else "条件" メッセージの識別子, ... { }`: 条件による分岐の枠。利用者は2つの区分を必ず書きます

利用者は、メッセージの種類を次の語で書きます。

- `sync`: 同期
- `async`: 非同期
- `reply`: 応答

利用者は、参加者とメッセージと枠の `{ }` に根拠を1つ書けます。利用者は `{ }` を省けます。利用者は、参加者自身へのメッセージを `sync` か `async` にします。

```
sequence extension-flow "貸出の延長の処理" {
  compare extension-record
  participant member "会員"
  participant site "予約サイト"
  participant lending "貸出管理"
  message request member site "延長を申請" sync {
    guess
  }
  message check site lending "予約の有無を確認" sync
  message found lending site "予約の有無" reply
  message update site lending "返却期限を更新" sync
  message updated lending site "更新の結果" reply
  message done site member "延長の完了" reply
  message refused site member "延長できない理由" reply
  frame answer alt "予約がない場合" update, updated, done else "予約がある場合" refused {
    guess
  }
  variant column {
    message update site lending "返却期限と延長回数を更新" sync
  }
  variant table {
    participant mail "通知の配信"
    message notice site mail "延長の通知を依頼" async
    frame answer alt "予約がない場合" update, updated, notice, done else "予約がある場合" refused
    order request, check, found, update, updated, notice, done, refused
  }
}
```

利用者は、`compare` を指定した図に `variant 選択肢の識別子 { }` を書きます。`variant` には次の行を書きます。

- `drop`: その選択肢で表示しない本体の参加者とメッセージと枠
- `participant` `message` `frame`: その選択肢で置き換える内容と追加する内容。本体と同じ識別子は本体の内容を置き換えます
- `order メッセージの識別子, ...`: その選択肢のメッセージの順番。利用者は、表示する全てのメッセージを1回ずつ書きます

システムは、`order` がある選択肢のメッセージを `order` の順に表示します。システムは、`order` がない選択肢のメッセージを本体の順に表示します。この場合、システムは追加したメッセージを末尾に表示します。システムは、`drop` した参加者につながる本体のメッセージを表示から除きます。システムは、除いたメッセージを枠からも除きます。システムは、メッセージが1件もなくなった枠を表示しません。

システムは、表示中の選択肢の図を他の全ての選択肢の図と比べます。システムは、次の内容を「案によって変わる箇所」として示します。

- 一部の選択肢にない参加者とメッセージと枠
- 名称が異なる参加者
- 送信元か送信先か内容か種類が異なるメッセージ
- 順番が変わるメッセージ
- 種類か条件か含むメッセージが異なる枠

システムは、根拠だけの違いを強調しません。順番が変わるメッセージは、両方の選択肢にあるメッセージの順番を比べて決めます。システムは順番が変わらないメッセージを最も多く残し、それ以外を強調します。

システムは、表示中の選択肢にない参加者とメッセージと枠の名称を図の下に示します。システムは、メッセージの名称を「会員から予約サイトへの「延長を申請」」の形で示します。システムは、枠の名称を「「予約がない場合」の枠」の形で示します。

システムは、次の内容を拒否します。システムは、手で編集したファイルの内容も拒否します。

- `variant` がない `compare` と、`compare` がない `variant`
- 存在しない論点と、その論点にない選択肢
- 同じ選択肢の `variant` の重複と、1つの `variant` で同じ内容を2回指定した内容
- 図にない参加者を送信元か送信先にしたメッセージ
- 枠と `order` が指定する、図にないメッセージ
- 本体にない内容の `drop`
- 参加者とメッセージと枠のうち、複数の種類に使った識別子
- 1つの枠に2回指定したメッセージと、メッセージがない区分
- 参加者自身への `reply`

システムは、3種類以外のメッセージの種類と枠の種類を構文エラーにします。

エージェントが追加か置換する図に次の内容がある場合、システムは変更を拒否します。利用者が手で編集したファイルの同じ内容は、システムが読み込んで不整合として示します。システムは、差分を適用した選択肢ごとに次の内容を検査します。システムは、`compare` がない図と、`variant` がない選択肢がある図では、本体も検査します。全ての選択肢に `variant` がある図は本体を表示しないので、システムは本体だけの内容を検査しません。

- 対応する同期の呼び出しがない応答
- 順番が連続しないメッセージを含む枠
- 同じメッセージを含む2つの枠。枠の入れ子も含みます
- `alt` の区分の片方が空になる内容と、区分の順番が逆になる内容
- 表示するメッセージと過不足がある `order` と、同じメッセージを2回書いた `order`

利用者が手で編集した `order` に漏れがある場合、システムは漏れたメッセージを末尾に表示します。システムは、`order` に2回書いたメッセージについて最初の指定を使います。

参加者 A から参加者 B への応答には、より前の順番に B から A への同期の呼び出しが必要です。1回の呼び出しに対応する応答は1つです。システムは、枠の中の応答を次のように扱います。

- `opt` と `loop` の枠の中では、枠の前の呼び出しに応答できます
- `opt` と `loop` の枠の後では、呼び出しの状態を枠の前に戻します。枠を実行しない場合があるためです
- `alt` の区分は、どちらも枠の前の状態から始まります
- `alt` の枠の後では、両方の区分で応答していない呼び出しだけが残ります

システムは、応答がない同期の呼び出しを拒否しません。システムは、この内容を不整合としても示しません。

件数の上限は次の3つです。

- 参加者は8件
- メッセージは30件
- 枠は8件

システムは、上限を超える図の追加と置換を拒否します。システムは、上限を超える保存済みの図を不整合として示します。

### 図の内容の検査

システムは、次の内容を拒否します。

- 重複した図と項目の識別子
- 図の中にない項目への参照
- 論点と決定の DSL にない要求と根拠への参照
- 条件にない値を書いた規則
- エンティティでない項目の属性と情報

利用者やエージェントは、図が参照している要求と根拠と選択肢を削除できません。システムは定義のない手法の要素への参照を拒否せず、不整合として報告します。システムは、図の内容と RDRA の要素の種類の一致を検査しません。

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

定義の順は自由です。利用者は、後で定義する識別子を参照できます。システムはテーマ・エピック・マイルストーン・タスクの順に出力します。ブロックの行は、各項目で1回だけ書けます。

日付は `YYYY-MM-DD` の形で書きます。システムは実在しない日付と1970年から2199年までの範囲を外れる日付を構文エラーにします。

### テーマ

`theme` はサービス提供で目指す方向を定義します。ブロックには次の行を書けます。

- `aim`: 狙いの文章
- `achieves`: 達成する要求

### エピック

`epic` は決定を実行するまとまりを定義します。ブロックには次の行を書けます。

- `aim`: 狙いの文章
- `theme`: 属するテーマ
- `based-on`: 基づく論点。複数の論点を書けます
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
- `based-on`: 基づく論点。エピックに指定していない論点を1つだけ書けます
- `milestone`: マイルストーン。省くと、タスクはエピックのマイルストーンを使います
- `assignee`: 担当者
- `start` と `due`: 開始日と期限
- `after`: 先行タスク。複数のタスクを書けます。システムは、中止した先行タスクを待つ対象から外します
- `touches`: 対象の手法の要素

### 計画の検査

システムは、次の内容を注意の一覧に表示します。出典が未確認の必須か禁止の制約が、決定案か決定事項の論点に関係する場合です。

システムは、次の内容を拒否します。

- 同じ種類の中の重複した識別子
- 定義のないテーマ・エピック・マイルストーン・先行タスクへの参照
- 論点と決定の DSL にない論点と要求への参照
- 循環する先行関係
- 期限より後の開始日
- エピックに指定済みの論点を書いたタスク

システムは定義のない手法の要素への参照を拒否せず、不整合として報告します。利用者は他の項目が参照しているテーマ・エピック・マイルストーン・タスクを削除できません。利用者は、テーマが参照している要求も削除できません。

### タスクの状態の変更

画面とエージェントは、次の変更だけを実行できます。

- 未着手から進行中・完了・中止
- 進行中から完了・未着手・中止
- 完了から進行中
- 中止から未着手

利用者がファイルを手作業で編集する場合、システムはこの制限を適用せずに編集の前後の状態を変更履歴に記録します。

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
- `to` は状態遷移の遷移先を示します。`by` にはトリガーのユースケースを書きます。`by` は省略できます
- `condition` は、`uses` でバリエーションか状態モデルを示します
- `variation` には、値を文字列で並べます

## 親子関係と状態遷移の制約

子は、親を1つだけ持ちます。遷移元と遷移先の状態が別々の状態モデルに属する場合は、エラーになります。どちらかの状態がどの状態モデルにも属さない場合、システムは不整合として報告します。

## 不整合

システムは次の内容を不整合として報告します。

- 参照はあるが定義がない要素
- どの関連にも現れず、中心のモデルと計画からも参照されない要素
- どのユースケースも参照しない情報
- 定義済みのユースケースをトリガーに持たない状態遷移
- 状態モデルに属さない状態を含む状態遷移
- 中心のモデルか計画が参照しているが、定義がない要素

## 影響範囲

システムは、起点の要素から関連を双方向にたどります。直接の関連の距離は1です。状態遷移は遷移元・遷移先・トリガーのユースケースを互いに結びます。

親子関係は親から子へも子から親へもたどります。ただし子から上って届いただけの親からは他の子へ下りません。

親が子から上る以外の関連でも起点とつながる場合は、その親の他の子も影響範囲に含めます。親自身を経由するつながりは数えません。起点が親の場合は、その子を全て含めます。他の子の距離は、子から上る以外の関連で親に届く経路をもとに数えます。
