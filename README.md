# maat

maat は、サービス提供の意思決定支援システムです。
利用者は、エージェントとの対話で要求・選択肢・根拠・決定を整理します。
maat は、モデルから決定の木・比較表・影響範囲を図で示します。
利用者は画面で案を決定し、maat は前提や影響先が変わった決定の見直しを促します。

maat の名前は、エジプト神話で心臓を羽根と天秤にかける女神マアトに由来します。

## 必要なもの

- 利用者は、[Blood](https://github.com/anomalyco/blood) 0.0.26 と Clang 16 以降を用意します。
- 利用者がエージェントと対話する場合は、同じマシンで [LiteLLM](https://github.com/BerriAI/litellm) を起動します。
- LiteLLM がなくても、利用者は図の閲覧と決定の操作を実行できます。

## ビルドと起動

利用者は、このリポジトリの直下で次のコマンドを実行します。

```sh
blood build maat.web.main -o "$HOME/.local/bin/maat"
mkdir -p ~/my-service
MAAT_LITELLM_MODEL=<モデル名> "$HOME/.local/bin/maat" ~/my-service
```

maat は http://127.0.0.1:4700 で待ち受けます。
利用者は `--port` でポートを変更できます。
利用者は Ctrl-C で maat を終了します。

## 環境変数

- `MAAT_LITELLM_MODEL`: maat が対話に使うモデル名です。指定がない場合、maat は対話を無効にします。
- `MAAT_LITELLM_URL`: LiteLLM の URL です。既定値は `http://127.0.0.1:4000` です。maat は `https://` を受け付けません。
- `MAAT_LITELLM_API_KEY`: maat が LiteLLM に送る API キーです。指定は任意です。

## 保存されるファイル

maat は、起動時に指定されたディレクトリへ次のファイルを保存します。

- `decisions.maat` と `rdra.maat` と `plan.maat`: モデルと計画の正本です。利用者はこの3つを git に含めます。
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
- [docs/dsl.md](docs/dsl.md): モデルを書く DSL
- [docs/content-mapper.md](docs/content-mapper.md): TypeScript から `.maat` を参照する手順
