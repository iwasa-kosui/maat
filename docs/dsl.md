# maat の DSL

maat のモデルは `.maat` ファイルに書きます。要求と決定を書く中心の DSL と、RDRA の要素を書く手法の DSL は、ファイルを分けます。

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

`decision` は、同じ識別子の問いに対する決定です。状態は `decided` `needs-review` `withdrawn` のいずれかです。

- `decided`: `adopt` `reason` `accept` を書きます
- `needs-review`: `decided` の3行と `cause` を書きます。`cause` は `cause changed element loan` の形で、変更か削除と、その対象を示します。変更は `changed`、削除は `removed` です。対象の種類は `element` `requirement` `question` `assumption` `evidence` `option` です。`question` は、問いの表示名の変更を示します。`option` は、採用案の表示名、`affects`、評価のいずれかの変更と、採用案の削除を示します。評価の追加は、この変更に含みません
- `withdrawn`: `reason` だけを書きます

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
- どの関連にも現れず、中心のモデルからも参照されない要素
- どのユースケースも参照しない情報
- 定義済みのユースケースを契機に持たない状態遷移
- 状態モデルに属さない状態を含む状態遷移
- 中心のモデルが参照しているが、定義がない要素

## 影響範囲

システムは、起点の要素から関連を双方向にたどります。直接の関連の距離は1です。状態遷移は、遷移元、遷移先、契機のユースケースを互いに結びます。

親子関係は、親から子へも、子から親へもたどります。ただし、子から上って届いただけの親からは、ほかの子へ下りません。

親が、子から上る以外の関連でも起点とつながる場合は、その親のほかの子も影響範囲に含めます。親自身を経由するつながりは数えません。起点が親の場合は、その子を全て含めます。ほかの子の距離は、子から上る以外の関連で親に届く経路をもとに数えます。
