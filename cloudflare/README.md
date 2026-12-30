# Cloudflare で動かす

この Worker は、手元で動かす maat と同じ画面と API を Cloudflare で提供します。
図の閲覧・決定の操作・エージェントとの対話・MCP サーバーを利用できます。
Claude Code を子プロセスとして起動する対話だけは利用できません。

## 構成

- [packages/worker](../packages/worker): wasm の入口です。HTTP の処理と対話の処理は、手元で動かす maat と同じ `maat.web` と `maat.app` を呼び出します。
- `src/index.js`: Cloudflare Access の認証を確認し、要求を Durable Object に渡します。
- `src/workshop.js`: 1つのモデルを持つ Durable Object です。
- `src/shelf.js`: SQLite への保存です。
- `src/upstream.js`: 接続先のAIへの接続です。
- `src/feed.js`: 画面への通知です。
- `src/wasm.js`: wasm との値の受け渡しです。

## 手元での実行

利用者は、Blood 0.0.26 と `wasm-ld` と Node.js 22 以降と pnpm を用意します。

```sh
pnpm install
pnpm build
pnpm test
pnpm dev
```

`pnpm dev` は、認証を省略します。省略は、URL のホスト名が `localhost` か `127.0.0.1` の場合にだけ有効です。

## デプロイ

1. 利用者は、`wrangler.jsonc` の `vars` を設定します。
2. 利用者は `pnpm build` と `pnpm exec wrangler deploy` を実行します。
3. 利用者は、Cloudflare Access のアプリケーションを Worker の URL に作成し、利用できる人を指定します。
4. 利用者は `ACCESS_TEAM_DOMAIN` と `ACCESS_AUD` を設定して、もう一度デプロイします。

Worker は、`ACCESS_TEAM_DOMAIN` か `ACCESS_AUD` が空の間は全ての要求を断ります。このため、3 の前に内容が公開されることはありません。

| 変数 | 内容 |
| --- | --- |
| `MAAT_PROJECT` | 画面に表示する名前です。 |
| `MAAT_TIME_ZONE` | 今日の日付を決めるタイムゾーンです。 |
| `MAAT_LITELLM_URL` | OpenAI 互換の API の URL です。maat が末尾に `/v1/chat/completions` を付けます。 |
| `MAAT_LITELLM_MODEL` | 対話に使うモデル名です。空の場合、対話は無効です。 |
| `ACCESS_TEAM_DOMAIN` | Cloudflare Access のチームのドメインです。例は `example.cloudflareaccess.com` です。 |
| `ACCESS_AUD` | Cloudflare Access のアプリケーションの AUD です。 |

API キーは変数に書かず、`pnpm exec wrangler secret put MAAT_LITELLM_API_KEY` で登録します。

## モデルの取り込みと書き出し

`GET /api/sources` は、4つの `.maat` のファイルを JSON で返します。
`PUT /api/sources` は、渡されたファイルを手作業の編集として取り込みます。渡さなかったファイルは変わりません。
読み取れない内容が1つでもあれば、maat は全てのファイルを元のままにします。

```sh
jq -n --rawfile d decisions.maat --rawfile r rdra.maat --rawfile p plan.maat \
  '{"decisions.maat": $d, "rdra.maat": $r, "plan.maat": $p}' |
  curl -X PUT --data-binary @- "$MAAT/api/sources" \
    -H "CF-Access-Client-Id: $ID" -H "CF-Access-Client-Secret: $SECRET"
```

コマンドや MCP から接続する場合は、Cloudflare Access のサービストークンを使います。

## 制限

- 1つのデプロイが持つモデルは1つです。
- 対話の途中で Durable Object が再起動すると、その応答は失われます。適用済みの変更と発言は残ります。
- デプロイも Durable Object を再起動します。
