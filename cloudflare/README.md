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

利用者は、Blood 0.0.26 と `wasm-ld` と Node.js 22.15 以降と pnpm を用意します。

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

## 権限

Worker は Cloudflare Access の検証済みのクレームから、操作の主体を判定します。クレームの `email` と `sub` が空でなく `common_name` がない場合だけ、Worker は主体を人とします。Worker は、それ以外の主体をサービスとして扱います。

人は、全ての操作を実行できます。サービスが実行できる操作は、次のとおりです。

- 閲覧
- `POST /mcp` による MCP の接続
- `GET /api/sources` による `.maat` の書き出し

Worker は、サービスによる次の操作を 403 で拒否します。

- 対話の発言
- 決定の確定
- 出典の確認
- 適用外の判断
- そのほかの画面の編集
- `PUT /api/sources` による `.maat` の取り込み

MCP に接続したサービスは、`propose_changes` で要件モデルの変更と決定案の作成を実行できます。サービスは、決定を確定できません。

MCP の接続と書き出しには、引き続きサービストークンを使えます。利用者は、`CF-Access-Client-Id` と `CF-Access-Client-Secret` のヘッダーにサービストークンの値を指定します。

認証を通った全員は、1つのモデルとすべてのチャット履歴を共有します。maat は、決定した人を区別する情報を記録しません。

## モデルの取り込みと書き出し

`GET /api/sources` は、4つの `.maat` のファイルを JSON で返します。
`PUT /api/sources` は、渡されたファイルを手作業の編集として取り込みます。渡さなかったファイルは変わりません。
読み取れない内容が1つでもあれば、maat は全てのファイルを元のままにします。

取り込みを実行できる主体は、人だけです。利用者は `cloudflared` でログインして、自分の権限で取り込みます。

次の例の `MAAT` は、Worker の URL です。利用者は、手元にないファイルの指定を例から外します。

```sh
cloudflared access login "$MAAT"
export TOKEN=$(cloudflared access token -app="$MAAT")
jq -n --rawfile d decisions.maat --rawfile r rdra.maat --rawfile p plan.maat --rawfile f figures.maat \
  '{"decisions.maat": $d, "rdra.maat": $r, "plan.maat": $p, "figures.maat": $f}' |
  curl -X PUT --data-binary @- "$MAAT/api/sources" \
    -H "cf-access-token: $TOKEN"
```

この手順は、実際の Cloudflare では未確認です。

## 制限

- 1つのデプロイが持つモデルは1つです。
- 対話の途中で Durable Object が再起動すると、その応答は失われます。適用済みの変更と発言は残ります。
- デプロイも Durable Object を再起動します。
