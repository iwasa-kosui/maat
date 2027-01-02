# maat

maat は、サービス提供の意思決定支援システムです。
利用者は、エージェントとの対話で要求・制約・選択肢・根拠・決定を整理します。
規格や法令のように選べない内容を、maat は制約として扱います。maat は、確認済みの必須の制約に違反する案の決定を拒否します。
エージェントは一度に1つの工程だけを扱い、1つの論点と図1枚を示します。
エージェントは現在の工程と違う話を保留事項、その工程で取り上げます。
maat は、利用者が求めたときに決定の木・比較表・影響範囲を図で示します。
利用者は画面で案を決定し、maat は前提や影響先が変わった決定の見直しを促します。

## 画面

画面は現在の工程と1つの論点と図1枚を示します。利用者は選択肢のボタンを押すか、入力欄に回答を入力します。
画面は論点の見出しの上に現在の工程を示します。利用者が工程を押すと、画面は論点一覧をその工程で絞り込んで開きます。論点に工程の記録がない場合は、絞り込まずに開きます。
エージェントが現在の工程で扱わない話を保留すると、画面は入力欄の上に「保留中」を示します。
エージェントは、利用者の発言で方針が決まった論点を「決定案」として控えます。利用者は控えた決定案をまとめて確認し、必要に応じて修正して確定します。エージェントは決定を確定できません。
利用者は左のサイドバーで会話・計画・情報を切り替えて、各画面を開きます。会話には、新しい会話・会話履歴・会話の一覧があります。計画には、ロードマップ・タスク一覧・論点一覧があります。情報には、プロジェクトのテーマ・制約一覧・図表一覧・不整合・変更履歴があります。

maat の名前は、エジプト神話で心臓を羽根と天秤にかける女神マアトに由来します。

## 必要なもの

- 利用者は、[Blood](https://github.com/anomalyco/blood) 0.0.26 と Clang 16 以降を用意します。
- 利用者がエージェントと対話する場合は、同じマシンに次のどちらかを用意します。
  - ログイン済みの [Claude Code](https://code.claude.com/)
  - 起動した [LiteLLM](https://github.com/BerriAI/litellm)
- 接続先のAIがなくても、利用者は図の閲覧と決定の操作を実行できます。

## ビルドと起動

利用者は、このリポジトリの直下で次のコマンドを実行します。

```sh
blood build maat.server.main -o "$HOME/.local/bin/maat"
mkdir -p ~/my-service
"$HOME/.local/bin/maat" ~/my-service
```

LiteLLM を使う利用者は、環境変数 `MAAT_LITELLM_MODEL` を指定して起動します。

maat は http://127.0.0.1:4700 で待ち受けます。
利用者は `--port` でポートを変更できます。
利用者は Ctrl-C で maat を終了します。

Cloudflare で動かす手順は [cloudflare/README.md](cloudflare/README.md) にあります。

## 環境変数

- `MAAT_AGENT`: 接続先のAIです。値は `claude` か `litellm` です。
- `MAAT_CLAUDE_MODEL`: maat が Claude Code に指定するモデル名です。指定は任意です。
- `MAAT_CLAUDE_API_KEY`: 値が `pass` の場合にだけ、maat は API キーと接続先の環境変数をまとめて `claude` に渡します。
- `MAAT_LITELLM_MODEL`: maat が LiteLLM との対話に使うモデル名です。
- `MAAT_LITELLM_URL`: LiteLLM の URL です。既定値は `http://127.0.0.1:4000` です。maat は `https://` を受け付けません。
- `MAAT_LITELLM_API_KEY`: maat が LiteLLM に送る API キーです。指定は任意です。

`MAAT_AGENT` の指定がない場合、maat は次の順で接続先のAIを選びます。

1. `MAAT_LITELLM_MODEL` の指定があれば LiteLLM
2. `PATH` に `claude` があれば Claude Code

maat は、次の場合に対話を無効にします。

- 上のどちらにも当てはまらない場合
- `MAAT_AGENT` の値が `claude` と `litellm` のどちらでもない場合
- `MAAT_AGENT` が `claude` で `claude` が見つからない場合
- LiteLLM を使う設定に誤りがある場合

## 保存されるファイル

maat は、起動時に指定されたディレクトリへ次のファイルを保存します。

- `decisions.maat` と `rdra.maat` と `plan.maat` と `figures.maat`: 要件と決定と計画と図の内容の正本です。利用者はこの4つを git に含めます。maat は、図がない間は `figures.maat` を作りません。
- `history.jsonl`: 変更履歴の正本です。
- `factory.jsonl`: Software Factory の占有と実行の記録です。
- `runlog/`: Software Factory のエージェントの実行ログです。
- `conversation.jsonl` と `turns.jsonl`: 最初の会話の履歴です。
- `conversation-<識別子>.jsonl` と `turns-<識別子>.jsonl`: 追加した会話の履歴です。
- `conversation-index.jsonl`: 会話の一覧です。
- `applied` と `.maat.lock`: maat が手元の状態の管理に使います。

変更履歴と会話履歴は、公開前の計画を含みます。
利用者は、次の行をプロジェクトのディレクトリの `.gitignore` に追加します。

```
history.jsonl
factory.jsonl
runlog/
conversation.jsonl
conversation-*.jsonl
turns.jsonl
turns-*.jsonl
applied
.maat.lock
*.torn
```

## 例

- [examples/library](examples/library): 架空の図書館のプロジェクトです。法令と社内規程の制約も架空の内容です。
- [examples/oidc](examples/oidc): OpenID Connect の規格を制約にしたプロジェクトです。
- [examples/typescript](examples/typescript): TypeScript から `.maat` を参照する例です。

## ドキュメント

- [docs/design.md](docs/design.md): 設計の判断
- [docs/claude.md](docs/claude.md): Claude Code との接続
- [docs/glossary.md](docs/glossary.md): 画面の用語と DSL のキーワードの対応
- [docs/dsl.md](docs/dsl.md): 要件と決定を書く DSL
- [docs/content-mapper.md](docs/content-mapper.md): TypeScript から `.maat` を参照する手順
- [cli/README.md](cli/README.md): 動作中の maat を操作する CLI `maatctl`

## ライセンス

このリポジトリのライセンスは [MIT License](LICENSE) です。

要求の図のアイコンは [Fluent UI System Icons](https://github.com/microsoft/fluentui-system-icons) (MIT License) です。ライセンスの全文は [script_requirement_icons.blood](packages/web/script_requirement_icons.blood) にあります。
