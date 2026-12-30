# maat の wasm の検証

このディレクトリは、maat の中核が Cloudflare Workers で動くことを確認するための Worker を含みます。
Worker は [examples/library](../examples/library) を読み込み、図を SVG で返します。
Worker は、保存・対話・決定の操作・認証を提供しません。

## 構成

- [packages/worker](../packages/worker): wasm が公開する関数 `maat_view` です。このパッケージは、ドメインと図の生成を呼び出します。
- `src/maat.js`: wasm のメモリの受け渡しです。
- `src/index.js`: Worker の入口です。

wasm は、外部の関数を必要としません。Worker は今日の日付を引数で渡します。

## 実行

利用者は、Blood 0.0.26 と `wasm-ld` と Node.js 22 以降と pnpm を用意します。

```sh
pnpm install
pnpm build
pnpm test
pnpm dev
```

`wrangler.jsonc` は `workers.dev` の URL を無効にします。Worker は認証を持たないので、公開する前に Cloudflare Access の設定が必要です。
