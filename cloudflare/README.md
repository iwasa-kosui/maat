# Cloudflare で動かす

この Worker は、手元で動かす maat と同じ画面と API を Cloudflare で提供します。
図の閲覧・決定の操作・エージェントとの対話・MCP サーバーを利用できます。
利用者は、複数のプロジェクトを別々に管理できます。
利用者は、[GitHub でログイン](#github-でのログイン)できます。
ログインした利用者は、`maatctl` と MCP クライアントが使う[アクセストークン](#アクセストークン)を発行できます。
Claude Code を子プロセスとして起動する対話だけは利用できません。

## 構成

- [packages/worker](../packages/worker): wasm の入口です。HTTP の処理と対話の処理は、手元で動かす maat と同じ `maat.web` と `maat.app` を呼び出します。
- `src/index.js`: Cloudflare Access の認証を確認し、要求を経路に応じて渡します。
- `src/routes.js`: 要求の経路を判定します。
- `src/project.js`: プロジェクトの ID と名称の検証・作成・名称の変更です。
- `src/projects.js`: プロジェクトの一覧・作成・名称の変更の API です。
- `src/permit.js`: 操作の権限を wasm に確認します。
- `src/registry.js`: プロジェクトの登録簿を持つ Durable Object です。利用者と所属とセッションも保存します。
- `src/schema.js`: 登録簿の表の移行です。
- `src/auth.js`: ログインとログアウトと現在の利用者の API です。
- `src/github.js`: GitHub との通信です。
- `src/cookies.js`: ログインに使う Cookie です。
- `src/digest.js`: 乱数の値とハッシュです。
- `src/token.js`: アクセストークンの形式・期限・失効・対象の判定です。
- `src/tokens.js`: アクセストークンの発行・一覧・失効の API です。
- `src/account.js`: アクセストークンを管理できるかを wasm に確認します。
- `src/tokens-page.js`: アクセストークンの画面です。
- `src/login.js`: ログインの試みと戻り先の検証です。
- `src/session.js`: セッションの期限です。
- `src/user.js`: 利用者の ID とログイン名の検証です。
- `src/roster.js`: 所属の規則を wasm に確認します。
- `src/home.js`: プロジェクトの一覧と作成の画面と、ログインの表示です。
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
| `GITHUB_CLIENT_ID` | GitHub の OAuth App の Client ID です。空の場合、ログインは無効です。 |
| `MAAT_OWNER_GITHUB_ID` | 最初の管理者にする利用者の、GitHub の数値の ID です。空の場合、maat は最初の管理者を登録しません。 |

API キーは変数に書かず、`pnpm exec wrangler secret put MAAT_LITELLM_API_KEY` で登録します。GitHub の OAuth App のクライアントシークレットも変数に書かず、秘密情報 `MAAT_GITHUB_CLIENT_SECRET` に登録します。

## GitHub でのログイン

### 目的と制約

ログインは、プロジェクトごとの公開範囲とメンバーを導入するための準備です。maat は、ログインした利用者と所属と公開範囲を登録簿に保存します。

maat は、公開範囲とメンバーをまだアクセス制御に使っていません。アクセストークンを使わない場合の画面と API と CLI と MCP の動作は、ログインの有無で変わりません。操作の可否は、[権限](#権限)の節のとおり Cloudflare Access のクレームで判定します。Cloudflare Access は、ログインの経路を含む全ての経路の手前に残します。

ホーム画面は、ログインの設定がある場合に「GitHub でログイン」を表示します。ログイン中は、ログイン名と「ログアウト」を表示します。

| 経路 | 内容 |
| --- | --- |
| `GET /auth/github/start?return_to=<戻り先>` | GitHub の認可画面への移動 |
| `GET /auth/github/callback` | GitHub からの戻り先 |
| `POST /auth/logout` | ログアウト。`Origin` ヘッダーの一致が必要です |
| `GET /api/session` | ログイン中の利用者の ID とログイン名と、ログインの設定の有無 |

ログインの設定がない場合、`/auth/github/start` と `/auth/github/callback` と `/auth/logout` は 503 を返します。

ログインの期限は14日で、延長しません。maat は、GitHub のアクセストークンを保存しません。利用者は、14日が過ぎたら GitHub でログインし直します。

maat は、次の場合に所属を登録します。

- ログイン中の利用者がプロジェクトを作成すると、maat はその利用者を管理者として登録します。
- だれかがログインすると、maat は所属の記録がまだないプロジェクトに、`MAAT_OWNER_GITHUB_ID` の利用者を管理者として登録します。所属を登録済みのプロジェクトは変更しません。

### 導入の手順

利用者は、次の手順を上から順に実行します。手順のコマンドは、`cloudflare` ディレクトリで実行します。

1. 利用者は、Cloudflare の Zero Trust の画面で maat の Access のアプリケーションを開き、Cookie の SameSite 属性が Strict でないことを確認します。Strict の場合は、Lax に変更します。Strict のままだと、ブラウザは GitHub から戻る要求に Access の Cookie を付けないので、ログインを完了できません。
2. 利用者は、GitHub の Settings の Developer settings にある OAuth Apps で、OAuth App を作成します。`<本番のホスト名>` は、maat を公開しているホスト名に置き換えます。

   | 項目 | 値 |
   | --- | --- |
   | Application name | `maat` |
   | Homepage URL | `https://<本番のホスト名>/` |
   | Application description | 空欄 |
   | Authorization callback URL | `https://<本番のホスト名>/auth/github/callback` |
   | Enable Device Flow | 無効 |

   コールバック URL のワイルドカード一致の設定は、無効にします。
3. 利用者は、作成した OAuth App の Client ID を控え、「Generate a new client secret」でクライアントシークレットを生成します。クライアントシークレットは、生成した直後にだけ表示されます。ファイルには書きません。
4. 利用者は、ブラウザで `https://api.github.com/users/<自分のログイン名>` を開き、`id` の数値を控えます。
5. 利用者は、`wrangler.jsonc` の `vars` の `GITHUB_CLIENT_ID` に Client ID を、`MAAT_OWNER_GITHUB_ID` に手順4の数値を、文字列として指定します。
6. 利用者は、次のコマンドを実行します。2つ目のコマンドが値の入力を求めたら、手順3のクライアントシークレットを入力します。

   ```sh
   pnpm install --frozen-lockfile
   pnpm exec wrangler secret put MAAT_GITHUB_CLIENT_SECRET
   pnpm build
   pnpm exec wrangler deploy
   ```

### 確認の手順

利用者は、デプロイの後で、次の手順を上から順に実行します。

1. 利用者は `https://<本番のホスト名>/` を開き、Access でログインした後に、プロジェクトの一覧と「GitHub でログイン」が表示されることを確認します。
2. 利用者は「GitHub でログイン」を選択し、GitHub の画面で認可します。一覧の画面に戻り、`@<ログイン名> でログインしています` と「ログアウト」が表示されることを確認します。
3. GitHub から戻るときに Access のログイン画面かエラーが表示された場合は、導入の手順1の SameSite 属性を確認します。
4. 利用者は `https://<本番のホスト名>/api/session` を開き、`status` が `signed_in` で、`user.id` が自分の GitHub の数値の ID であることを確認します。
5. 利用者は「ログアウト」を選択し、「GitHub でログイン」の表示に戻ることを確認します。
6. 利用者は、ログアウトした状態で、プロジェクトの画面と `maatctl` と MCP の接続が、デプロイの前と同じように動作することを確認します。

### 切り戻しの手順

ログインだけを無効にする場合は、利用者は `wrangler.jsonc` の `GITHUB_CLIENT_ID` を空にして、`pnpm build` と `pnpm exec wrangler deploy` を実行します。ログインの経路は 503 を返し、ホーム画面はログインの表示を出しません。

Worker を以前の版に戻す場合は、利用者は `pnpm exec wrangler deployments list` で戻し先の版の ID を確認し、`pnpm exec wrangler rollback <版の ID>` を実行します。登録簿の移行は列と表の追加だけなので、以前の版も登録簿を読み書きできます。追加した列と表と内容は残ります。戻した後で、利用者はホーム画面を開き、プロジェクトの一覧が表示されることを確認します。

クライアントシークレットを破棄する場合は、利用者は GitHub の OAuth App の画面でクライアントシークレットを削除し、`pnpm exec wrangler secret delete MAAT_GITHUB_CLIENT_SECRET` を実行します。

## アクセストークン

アクセストークンは、`maatctl` と MCP クライアントが maat に接続するときに利用者を認証します。Cloudflare Access の検証は、トークンのある要求でも先に実行します。

利用者は、ログインの表示の「アクセストークン」から画面を開きます。値は `maat_pat_` で始まり、maat は発行の直後に1回だけ表示します。期限は指定がなければ90日で、最長365日です。有効なトークンは、利用者ごとに20個までです。

| 経路 | 内容 |
| --- | --- |
| `GET /tokens` | アクセストークンの画面 |
| `GET /api/tokens` | 有効なトークンの一覧と、対象にできるプロジェクト |
| `POST /api/tokens` | 発行 |
| `DELETE /api/tokens/<ID>` | 失効 |

発行の要求の本文は `{"label": "...", "kind": "person", "days": 90}` です。エージェント用は `kind` を `agent` にして、`project` に対象のプロジェクトの ID を指定します。`days` は省略できます。

API を利用できるのは、ブラウザでログインした本人だけです。`POST` と `DELETE` は `Origin` ヘッダーの一致が必要です。ブラウザは同一オリジンの `GET` に `Origin` を付けないので、`GET` は `Origin` の一致か `Sec-Fetch-Site: same-origin` が必要です。

トークンを付ける要求は、`Authorization: Bearer <値>` を指定します。maat は、無効と期限切れと失効を区別せずに 401 を返します。ログインの設定がない環境では、maat はトークンのある要求を全て 401 で拒否します。

| 種類 | 操作 |
| --- | --- |
| 本人用 | Access のクレームで決まる主体の操作 |
| エージェント用 | 対象のプロジェクトでのサービスの操作 |

本人用のトークンでプロジェクトを作成すると、maat はトークンの利用者を管理者として登録します。

エージェント用のトークンは、対象のプロジェクトの経路と `GET /api/session` にだけ使えます。maat は、対象以外のプロジェクトの経路に 404 を返します。プロジェクトの一覧と作成と名称の変更は 403 です。

## アクセストークンへの移行

### 併用の期間

併用の期間は、この版から maat が公開範囲とメンバーの判定を全ての経路に適用する版までです。併用の期間は、`maatctl` と MCP クライアントは Access の認証とアクセストークンの両方を送ります。判定を適用する版は、Access を外す準備になります。利用者はその版をデプロイする前に、次の手順を上から順に実行します。始める前に、[GitHub でのログイン](#github-でのログイン)の導入の手順を完了します。

### 手順1: デプロイして画面を確認する

1. 利用者は、`cloudflare` ディレクトリで次のコマンドを実行します。

   ```sh
   pnpm install --frozen-lockfile
   pnpm build
   pnpm exec wrangler deploy
   ```

2. 利用者は `https://<本番のホスト名>/` を開いて GitHub でログインし、ログイン名の近くの「アクセストークン」を選択します。
3. 利用者は種類にエージェント用を選択して、使うプロジェクトが「対象のプロジェクト」に表示されることを確認します。表示されない場合は、そのプロジェクトに所属の記録がありません。`MAAT_OWNER_GITHUB_ID` を指定してデプロイし、ログインし直します。所属の記録があるのに自分が含まれないプロジェクトは、この版では対象にできません。

### 手順2: maatctl を移行する

1. 利用者は、`maatctl` を実行するリポジトリをこの版に更新します。
2. 利用者は、次のコマンドを実行します。

   ```sh
   maatctl login --url "https://<本番のホスト名>"
   ```

3. Access のログインが完了すると、`maatctl` はアクセストークンの画面の URL を表示します。利用者はその画面で本人用のトークンを発行し、値を貼り付けて Enter を押します。値は画面に表示されません。
4. 利用者は、`（本人用）` を含む保存の表示を確認します。「保存していません」と表示された場合は、値をコピーし直して手順2の2から再実行します。後で Enter だけを押した `maatctl login` が失敗する場合は、保存した値が無効です。利用者は表示に従い、発行し直して保存するか `maatctl logout` で削除します。
5. 利用者は次のコマンドを実行し、プロジェクトの一覧が表示されることを確認します。トークンの画面の最終使用日が今日になることも確認します。

   ```sh
   maatctl projects --url "https://<本番のホスト名>"
   ```

端末のないスクリプトから保存する利用者は、値をパイプで標準入力に渡して `maatctl login --url <URL> --token-stdin` を実行します。端末では `--token-stdin` を使えません。

### 手順3: MCP の接続を移行する

Cloudflare の maat に MCP で接続していない利用者は、手順4に進みます。接続している利用者は、[Claude Code の接続の手順](../docs/claude.md#cloudflare-の-maat-に登録する)を上から順に実行します。利用者は、プロジェクトごとにエージェント用のトークンを発行します。

### 手順4: 監督プロセスを移行する

監督プロセスの接続先は、手元の maat に限ります。監督プロセスは、`maatctl login --supervisor` で保存したトークンだけを使い、環境変数 `MAAT_TOKEN` を使いません。ログインを設定していない手元の maat では、監督プロセスは保存した値も送りません。手元の maat に GitHub のログインを設定していない利用者は、`maatctl login --supervisor` を実行しません。監督プロセスは今までどおり動作し、この手順の作業はありません。

ログインを設定した手元の maat を使う利用者は、次の手順を実行します。

1. 利用者は、監督プロセスを起動するリポジトリをこの版に更新します。次に `cloudflare` ディレクトリで `pnpm install --frozen-lockfile` と `pnpm build` を実行して、監督プロセスを再起動します。監督プロセスは、手順4の3でトークンを保存するまで、新しいタスクを受け取らずに待ちます。
2. 利用者は、監督プロセスの設定の `url` に `/tokens` を付けた画面を開きます。種類にエージェント用を指定し、対象に設定の `project` を指定してトークンを発行します。
3. 利用者は監督プロセスと同じ利用者で次のコマンドを実行して、値を貼り付けます。

   ```sh
   maatctl login --supervisor --url "<設定の url>"
   ```

4. 利用者は、`監督プロセス用のアクセストークンを保存しました（エージェント用、対象: library）` の形の表示と、次の行の `保存先: <パス>` を確認します。本人用のトークンは拒否されるので、その場合は手順4の2から再実行します。対象が設定の `project` と異なる場合も、手順4の2から再実行します。監督プロセスは値を読み直すので、再起動は不要です。
5. 利用者は、監督プロセスのログに「認証を確認できたので再開します」が表示され、トークンの画面の最終使用日が今日になることを確認します。「認証を待っています」が表示される場合は、その行の案内に従います。
6. 案内に「監督プロセスが読む保存ファイルは <パス> です」がある場合、利用者はそのパスが手順4の4の保存先と一致することを確認します。一致する場合は、この手順の作業はありません。異なる場合は、原因はシェルの `XDG_CONFIG_HOME` が監督プロセスの環境にないことです。利用者は、launchd の設定の `EnvironmentVariables` の `dict` に次の行を追加します。値には、シェルの `XDG_CONFIG_HOME` と同じ絶対パスを指定します。

   ```xml
   <key>XDG_CONFIG_HOME</key><string><シェルの XDG_CONFIG_HOME の値></string>
   ```

   利用者は監督プロセスの launchd の登録を解除して、登録し直します。launchd は、登録し直すまで変更した設定を読み込みません。その後、手順4の5を再実行します。launchd を使わない利用者は、`XDG_CONFIG_HOME` を同じ値にして監督プロセスを起動し直します。

保存したトークンを使えない場合、監督プロセスは実行中の作業を保持し、新しいタスクを受け取らずに待ちます。使えない場合は、未保存・読み取りの失敗・無効か期限切れか失効・本人用・対象のプロジェクトの相違です。利用者は手順4の2と3を実行します。監督プロセスは再起動せずに再開します。

### 手順5: 移行を確認する

利用者はトークンの画面を開き、移行した接続ごとのトークンの最終使用日を確認します。使わないトークンは失効させます。

### 切り戻し

Worker を以前の版に戻す場合は、[GitHub でのログイン](#github-でのログイン)の切り戻しの手順の `pnpm exec wrangler rollback` を使います。以前の版の MCP の経路は、`Authorization` の `Bearer` の値を拒否します。利用者は、`.mcp.json` の `Authorization` の行を削除します。`maatctl` は、以前の版にもそのまま接続できます。保存したトークンを削除する場合は、`maatctl logout --url <URL>` を実行します。

## 権限

Worker は Cloudflare Access の検証済みのクレームから、操作の主体を判定します。クレームの `email` と `sub` が空でなく `common_name` がない場合だけ、Worker は主体を人とします。Worker は、それ以外の主体をサービスとして扱います。

Worker は、エージェント用の[アクセストークン](#アクセストークン)を付けた要求をサービスとして扱います。Access のクレームが人の場合も同じです。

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

GitHub のログインは、この判定に影響しません。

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
