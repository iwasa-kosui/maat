# maat の開発

maat は、サービス提供の意思決定支援システムです。本体は Blood で書き、Blood の版は `workspace.blood` の `toolchain` で固定しています。

## 検証

CI(`.github/workflows/ci.yml`)は次のコマンドを実行します。変更を提出する前に、同じコマンドをすべて成功させます。
実行には Blood 0.0.26 と Node.js 24 が必要です。`cloudflare` のビルドには `lld` も必要です。pnpm は `corepack enable` で有効にします。

各まとまりは、コメントに書いたディレクトリで実行します。

```bash
# リポジトリ直下
blood check                         # 型などの静的検査
blood lint                          # lint
blood test                          # Blood のテスト
tools/check-domain                  # ドメインの規則の検査
tools/check-domain-test             # check-domain 自体のテスト
tools/check-wording                 # 用語と文言の検査
tools/check-wording-test            # check-wording 自体のテスト
node npm/content-mapper/build.js    # examples/typescript のテストが使う実行ファイルのビルド

# examples/typescript(上の build.js の後に実行)
pnpm install --frozen-lockfile      # 依存のインストール
pnpm test                           # TypeScript から .maat を参照する機能のテスト

# cloudflare
pnpm install --frozen-lockfile      # 依存のインストール
pnpm build                          # packages/worker から wasm をビルド
pnpm test                           # Cloudflare Workers 版のテスト

# cli
pnpm install --frozen-lockfile      # 依存のインストール
pnpm check                          # 型検査
pnpm lint                           # lint と cli の設計の規則の検査
pnpm test                           # maatctl のテスト
```

## パッケージ

`packages/` の各パッケージの役割と、依存するパッケージは次のとおりです。依存は各 `package.blood` の `deps` で宣言します。外部の `http` は省いています。

- `domain`: モデル、状態遷移、検証、DSL。依存なし
- `diagram`: 図の配置計算と SVG の出力。依存なし
- `app`: ユースケースとポートの定義。`domain` に依存
- `views`: モデルから図と一覧への変換。`domain`、`diagram` に依存
- `storage`: 保存、時刻、ID のポートの実装。`app`、`domain` に依存
- `litellm`: LiteLLM 形式の API との対話。`app`、`domain` に依存
- `claude`: Claude Code の子プロセスとの対話と、接続先の選択。`app`、`domain`、`litellm` に依存
- `mcp`: MCP の要求の解釈と応答。`app`、`domain`、`litellm` に依存
- `web`: HTTP の経路、画面、起動時の組み立て。`server`、`worker`、`content-mapper` 以外のすべてに依存
- `server`: 手元で動かす実行ファイルの入口。`web` に依存
- `worker`: Cloudflare 向け wasm の入口。`app`、`domain`、`litellm`、`storage`、`web` に依存
- `content-mapper`: `.maat` を TypeScript の型に変換する実行ファイル。`domain` に依存

依存の向きは次のとおりです。

- パッケージ間の依存は循環しません。
- `app` は `domain` だけに依存します。外部との入出力は `app` がポートとして定義し、`storage` や `litellm` などが実装します。
- `domain` の中では、`core` がほかのディレクトリに依存しません。テストは対象外です。

`cloudflare/` は、`worker` をビルドした wasm を読み込みます。`npm/content-mapper/` は、`content-mapper` の実行ファイルを起動します。
`cli/` は、動作中の maat を操作する TypeScript の CLI `maatctl` です。`packages/` には依存せず、HTTP で接続します。設計の規則は `cli/.oxlintrc.json` にあります。

## ドメインの規則

`tools/check-domain` は、`packages/domain` の `.blood` に次の規則を適用します。

テストを含むすべてのファイルの規則は次のとおりです。

- `@derive` に `std.Json` を指定しません。復号がコンストラクタの検証を通らないためです。
- raw string と、補間の中の文字列を使いません。

テスト以外のファイルには、次の規則も適用します。

- `needs`、タプル型、`"""` の文字列を使いません。
- `impl`、`trait`、`service`、`layer`、`bundle`、`extern` を宣言しません。
- `fn`、`struct`、`enum`、`type`、`const` に `pub` か `priv` を明示します。
- 公開する関数、フィールド、`enum`、`type`、`const` に、`str` や `bool` などのプリミティブ型を使いません。値は、`priv` のフィールドを持つ `struct` で包みます。
- 公開する関数は、`mut` の引数を取りません。

プリミティブ型と相互に変換する公開関数は、`tools/check-domain-allow` に登録します。登録できるのは、`priv` のフィールド1つだけを持つ `struct` の関数です。対応する公開関数がない登録は、検査が失敗します。

## 用語と文言の規則

`tools/check-wording` は、テスト以外の `packages/` の `.blood`、`docs/` の Markdown、`examples/library`、`README.md` を検査します。

- 用語集で置き換えた古い用語と、口語の言い回しを使いません。禁止する語の一覧は `tools/check-wording` にあります。
- 例外は `tools/check-wording-allow` に登録します。使われていない登録は、検査が失敗します。
- 用語は `docs/glossary.md` に従います。画面に新しい用語を追加する場合は、同じ変更で用語集にも追加します。

## 詳細の参照先

- `docs/design.md`: 設計の判断と理由
- `docs/dsl.md`: `.maat` の文法と検査
- `docs/glossary.md`: 用語と文体
- `docs/content-mapper.md`: TypeScript からの `.maat` の参照
- `cloudflare/README.md`: Cloudflare 版の構成、デプロイ、権限
- `cli/README.md`: `maatctl` の使い方と対応範囲
- `docs/claude.md`: 利用者が maat と Claude Code を接続する手順。開発の規則ではありません。
