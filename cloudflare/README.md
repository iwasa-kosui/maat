# Cloudflare で動かす

この Worker は、手元で動かす maat と同じ画面と API を Cloudflare で提供します。
図の閲覧・決定の操作・エージェントとの対話・MCP サーバーを利用できます。
利用者は、複数のプロジェクトを別々に管理できます。
Claude Code を子プロセスとして起動する対話だけは利用できません。

## 構成

- [packages/worker](../packages/worker): wasm の入口です。HTTP の処理と対話の処理は、手元で動かす maat と同じ `maat.web` と `maat.app` を呼び出します。
- `src/index.js`: Cloudflare Access の認証を確認し、要求を経路に応じて渡します。
- `src/routes.js`: 要求の経路を判定します。
- `src/project.js`: プロジェクトの ID と名称の検証・作成・名称の変更です。
- `src/projects.js`: プロジェクトの一覧・作成・名称の変更の API です。
- `src/permit.js`: 操作の権限を wasm に確認します。
- `src/registry.js`: プロジェクトの登録簿を持つ Durable Object です。
- `src/home.js`: プロジェクトの一覧と作成の画面です。
- `src/workshop.js`: 1つのプロジェクトの内容を持つ Durable Object です。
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

`pnpm dev` は、対話を無効にして起動します。手元で対話を使う利用者は、`pnpm dev --var MAAT_LITELLM_URL:<URL> --var MAAT_LITELLM_MODEL:<モデル名>` を実行します。

## プロジェクト

`/` は、プロジェクトの一覧・作成・名称の変更の画面です。各プロジェクトの画面の URL は `/p/<ID>/` です。画面の左上のプロジェクト名から、別のプロジェクトに切り替えられます。

ID は、英小文字・数字・ハイフンの1〜40文字で、先頭は英字です。名称は1〜80文字です。ID は作成後に変更できません。プロジェクトの削除は提供しません。

| 経路 | 内容 |
| --- | --- |
| `GET /` | 一覧・作成・名称の変更の画面 |
| `GET /api/projects` | 一覧の取得 |
| `POST /api/projects` | 作成 |
| `PATCH /api/projects/<ID>` | 名称の変更 |
| `/p/<ID>/` | プロジェクトの画面 |
| `/p/<ID>/api/...` | プロジェクトの API |
| `POST /p/<ID>/mcp` | MCP の接続 |
| `GET`・`PUT /p/<ID>/api/sources` | 版を返す `.maat` の書き出しと取り込み |

作成の要求の本文は `{"id": "...", "name": "..."}` です。名称の変更の要求の本文は `{"name": "..."}` です。一覧の画面では、行の「名称を変更」から名称を編集します。Enter で保存し、Escape で取り消します。

以前の版で使っていた `/mcp` と `/api/...` は 404 を返します。以前の版の内容は、引き継ぎません。

## デプロイ

1. 利用者は、`wrangler.jsonc` の `vars` を設定します。
2. 利用者は `pnpm build` と `pnpm exec wrangler deploy` を実行します。
3. 利用者は、Cloudflare Access のアプリケーションを Worker の URL に作成し、利用できる人を指定します。
4. 利用者は `ACCESS_TEAM_DOMAIN` と `ACCESS_AUD` を設定して、もう一度デプロイします。

Worker は、`ACCESS_TEAM_DOMAIN` か `ACCESS_AUD` が空の間は全ての要求を断ります。このため、3 の前に内容が公開されることはありません。

| 変数 | 内容 |
| --- | --- |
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
- プロジェクトの一覧の取得
- `POST /p/<ID>/mcp` による MCP の接続
- `GET /p/<ID>/api/sources` による `.maat` の書き出し
- [Software Factory の API](#software-factory-の-api) によるタスクの割り当てと経過と結果の記録

Worker は、サービスによる次の操作を 403 で拒否します。

- プロジェクトの作成と名称の変更
- 対話の発言
- 決定の確定
- 出典の確認
- 適用外の判断
- そのほかの画面の編集
- Software Factory のリポジトリの対応と並列数の上限の設定
- Software Factory の実行の停止と再開と全体の停止の解除
- Software Factory の利用者によるタスクの完了と中止
- `PUT /p/<ID>/api/sources` による `.maat` の取り込み

MCP に接続したサービスは、`propose_changes` で要件の変更と決定案の作成を実行できます。サービスは、決定を確定できません。

MCP の接続と書き出しと Software Factory の API には、サービストークンを使えます。[`maatctl`](../cli/README.md) はサービストークンに対応していません。利用者は、`CF-Access-Client-Id` と `CF-Access-Client-Secret` のヘッダーにサービストークンの値を指定します。

認証を通った全員は、すべてのプロジェクトとその会話履歴を共有します。maat は、決定した人を区別する情報を記録しません。

## Software Factory の API

エージェントと利用者は、この API でタスクの占有と実行を操作します。経路は全て `/p/<ID>/api/factory/` の下です。

| 経路 | 内容 |
| --- | --- |
| `GET runs` | タスクごとの最新の実行と設定の取得 |
| `POST claim` | タスクの割り当て |
| `POST extend` | 占有の期限の延長 |
| `POST submit` | 実行の結果の記録 |
| `POST send-back` | 検収の差し戻し |
| `POST accept` | 検収の合格の記録 |
| `POST complete` | merge 後の完了の記録 |
| `POST fail` | 失敗の報告 |
| `POST settings` | リポジトリの対応と並列数の上限の設定 |
| `POST branch` | 作業ブランチと PR の記録 |
| `POST merge-failed` | merge の失敗の記録 |
| `POST conflict` | 競合の報告 |
| `POST head-change` | PR の head の変更の報告 |
| `POST time-out` | 時間の上限への到達の記録 |
| `POST need-person` | 許可されていない操作が必要なことの記録 |
| `POST stop` | 実行の停止 |
| `POST stop-all` | 全ての実行の停止 |
| `POST lift-halt` | 全体の停止の解除 |
| `POST resume` | 実行の再開 |
| `POST complete-by-user` | 利用者によるタスクの完了 |
| `POST cancel` | 利用者によるタスクの中止 |

操作の手順は、[`maatctl` の説明](../cli/README.md)に記載します。設計は、[Software Factory の設計](../docs/factory.md)に記載します。

## プロジェクトの内容の取り込みと書き出し

`GET /p/<ID>/api/sources` は、4つの `.maat` のファイルを JSON で返します。
`PUT /p/<ID>/api/sources` は、渡されたファイルを手作業の編集として取り込みます。渡さなかったファイルは変わりません。
読み取れない内容が1つでもあれば、maat は全てのファイルを元のままにします。

`GET` と `PUT` の成功の応答は、`Maat-Version` ヘッダーで版を返します。履歴を読めない場合、maat は `GET` の応答にこのヘッダーを付けません。

`PUT` は、任意の `Maat-Expected-Version` ヘッダーを受け取ります。maat は次の場合に取り込みを拒否し、ファイルを変更しません。

- 指定した版が現在の版と違う場合は 409 です。`code` は `conflict` です。
- 値が非負整数でない場合は 400 です。
- maat が版を確認できない場合は 422 です。

`Maat-Expected-Version` を付けない `PUT` は、版を照合せずにファイルを置き換えます。

取り込みを実行できる主体は、人だけです。利用者は `cloudflared` でログインして、自分の権限で取り込みます。

取り込みには、まず [`maatctl`](../cli/README.md) を使います。`maatctl` は版を照合し、書き出し後に版が進んでいれば取り込みを中止します。`maatctl` による取り込みの動作も、実際の Cloudflare では未確認です。

`curl` で取り込む手順は、次のとおりです。次の例は版を照合しません。例の `MAAT` は Worker の URL で、`PROJECT` はプロジェクトの ID です。利用者は、手元にないファイルの指定を例から外します。

```sh
cloudflared access login "$MAAT"
export TOKEN=$(cloudflared access token -app="$MAAT")
jq -n --rawfile d decisions.maat --rawfile r rdra.maat --rawfile p plan.maat --rawfile f figures.maat \
  '{"decisions.maat": $d, "rdra.maat": $r, "plan.maat": $p, "figures.maat": $f}' |
  curl -X PUT --data-binary @- "$MAAT/p/$PROJECT/api/sources" \
    -H "cf-access-token: $TOKEN"
```

この手順は、実際の Cloudflare では未確認です。

## 制限

- 1つのプロジェクトが持つ内容は1組です。
- 対話の途中で Durable Object が再起動すると、その応答は失われます。適用済みの変更と発言は残ります。
- デプロイも Durable Object を再起動します。
