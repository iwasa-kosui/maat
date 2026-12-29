# maat

maat は、サービス提供の意思決定支援システムです。
利用者は、エージェントとの対話で要求・選択肢・根拠・決定を整理します。
エージェントは一度に1つの工程だけを扱い、1つの問いと図1枚を示します。
エージェントはいまの工程と違う話を預かり、その工程で取り上げます。
maat は、利用者が求めたときに決定の木・比較表・影響範囲を図で示します。
利用者は画面で案を決定し、maat は前提や影響先が変わった決定の見直しを促します。

## 画面

画面は、いまの工程と、1つの問いと、図1枚を示します。利用者は、選択肢のボタンを押すか、入力欄に自分の言葉で答えます。
画面の上部の工程の一覧は、工程ごとの決定と決定の案と預かり中の話を開きます。
エージェントがいまの工程で扱わない話を預かると、画面は入力欄の上に「預かり中」を示します。
エージェントは、利用者の発言で方針が決まった問いを「決定の案」として控えます。利用者は、控えた案をまとめて確認し、直して確定します。エージェントは決定を確定できません。
利用者は、右上の「メニュー」から、問いの一覧、ロードマップ、タスク、モデルの図、不整合、変更の記録、これまでの対話を開きます。

maat の名前は、エジプト神話で心臓を羽根と天秤にかける女神マアトに由来します。

## 必要なもの

- 利用者は、[Blood](https://github.com/anomalyco/blood) 0.0.26 と Clang 16 以降を用意します。
- 利用者がエージェントと対話する場合は、同じマシンに次のどちらかを用意します。
  - ログイン済みの [Claude Code](https://code.claude.com/)
  - 起動した [LiteLLM](https://github.com/BerriAI/litellm)
- 対話の相手がなくても、利用者は図の閲覧と決定の操作を実行できます。

## ビルドと起動

利用者は、このリポジトリの直下で次のコマンドを実行します。

```sh
blood build maat.web.main -o "$HOME/.local/bin/maat"
mkdir -p ~/my-service
"$HOME/.local/bin/maat" ~/my-service
```

LiteLLM を使う利用者は、環境変数 `MAAT_LITELLM_MODEL` を指定して起動します。

maat は http://127.0.0.1:4700 で待ち受けます。
利用者は `--port` でポートを変更できます。
利用者は Ctrl-C で maat を終了します。

## 環境変数

- `MAAT_AGENT`: 対話の相手です。値は `claude` か `litellm` です。
- `MAAT_CLAUDE_MODEL`: maat が Claude Code に指定するモデル名です。指定は任意です。
- `MAAT_CLAUDE_API_KEY`: 値が `pass` の場合にだけ、maat は API キーと接続先の環境変数をまとめて `claude` に渡します。
- `MAAT_LITELLM_MODEL`: maat が LiteLLM との対話に使うモデル名です。
- `MAAT_LITELLM_URL`: LiteLLM の URL です。既定値は `http://127.0.0.1:4000` です。maat は `https://` を受け付けません。
- `MAAT_LITELLM_API_KEY`: maat が LiteLLM に送る API キーです。指定は任意です。

`MAAT_AGENT` の指定がない場合、maat は次の順で対話の相手を選びます。

1. `MAAT_LITELLM_MODEL` の指定があれば LiteLLM
2. `PATH` に `claude` があれば Claude Code

maat は、次の場合に対話を無効にします。

- 上のどちらにも当てはまらない場合
- `MAAT_AGENT` の値が `claude` と `litellm` のどちらでもない場合
- `MAAT_AGENT` が `claude` で `claude` が見つからない場合
- LiteLLM を使う設定に誤りがある場合

## 保存されるファイル

maat は、起動時に指定されたディレクトリへ次のファイルを保存します。

- `decisions.maat` と `rdra.maat` と `plan.maat` と `figures.maat`: モデルと計画と図の内容の正本です。利用者はこの4つを git に含めます。maat は、図がない間は `figures.maat` を作りません。
- `history.jsonl`: 変更履歴の正本です。
- `conversation.jsonl` と `turns.jsonl`: 対話の記録です。
- `applied` と `.maat.lock`: maat が手元の状態の管理に使います。

変更履歴と対話の記録は、公開前の計画を含みます。
利用者は、次の行をモデルのディレクトリの `.gitignore` に追加します。

```
history.jsonl
conversation.jsonl
turns.jsonl
applied
.maat.lock
*.torn
```

## ドキュメント

- [docs/design.md](docs/design.md): 設計の判断
- [docs/claude.md](docs/claude.md): Claude Code との接続
- [docs/dsl.md](docs/dsl.md): モデルを書く DSL
- [docs/content-mapper.md](docs/content-mapper.md): TypeScript から `.maat` を参照する手順
