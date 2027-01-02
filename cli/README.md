# maatctl

`maatctl` は、動作中の maat をコマンドラインから操作する CLI です。
利用者は `.maat` ファイルを手元に書き出して編集し、差分を確認してから取り込めます。

接続先の maat は、Cloudflare 上の本番か手元の wrangler で動かす Worker です。
`maatctl` は、手元でサーバーを起動する `maat` とは別のコマンドです。
`maat <ディレクトリ>` が起動する手元のサーバーには `/p/<ID>/` の経路がありません。このため `maatctl` はこのサーバーに接続できません。

## 範囲

利用者は、`maatctl` で次の操作を実行できます。

- `.maat` ファイルの書き出し・差分の表示・取り込み
- プロジェクトの一覧の取得と作成
- 論点とタスクの閲覧

`maatctl` は次の操作に対応していません。

- `.maat` ファイルの削除の取り込み
- サービストークンによる認証

開発者は 2027-01-01 に、実際の Cloudflare Access と `cloudflared` 2026.12.2 で次の動作を確認しました。

- ログイン
- プロジェクトの一覧
- 書き出しと差分の確認
- 論点とタスクの閲覧

プロジェクトの作成と取り込みの動作は、実際の Cloudflare では未確認です。
着手できるタスクの表示の動作も、実際の Cloudflare では未確認です。

## 準備

利用者は次のソフトウェアを用意します。

- Node.js 24 以降
- git。`diff` と `push` が差分の作成に使います。
- `cloudflared`。`https` の接続先へのログインに使います。

```sh
brew install cloudflared
```

利用者は、このリポジトリの直下で `node cli/src/main.ts` を実行します。
`maatctl` という名前で実行する利用者は、`PATH` に含まれるディレクトリにシンボリックリンクを作ります。次の例は `~/.local/bin` を使います。

```sh
mkdir -p ~/.local/bin
ln -s "$PWD/cli/src/main.ts" ~/.local/bin/maatctl
```

tarball からインストールした `maatctl` は動きません。Node.js は `node_modules` の下にある TypeScript ファイルを実行しないためです。

### 接続先

`maatctl` は、次の順で接続先を決めます。

1. `--url` の指定
2. 作業ディレクトリの記録
3. 環境変数 `MAAT_URL`

作業ディレクトリの記録を使うコマンドは、`pull`・`diff`・`push` だけです。そのほかのコマンドは、`--url` か `MAAT_URL` を使います。
`--url` の接続先が記録と違う場合、`maatctl` は中止します。

接続先には `https://<maat のホスト名>` の形で指定し、パスやクエリを付けません。
`http` の接続先は `localhost` と `127.0.0.1` に限ります。この接続先には、ログインは不要です。

```sh
export MAAT_URL="https://<maat のホスト名>"
```

### ログイン

```sh
maatctl login
```

利用者は、ブラウザーでログインを完了します。ブラウザーが開かない場合、利用者は画面に表示された URL を開きます。

## 使い方

利用者は、書き出し・編集・差分の確認・取り込みの順に操作します。

### 書き出し

```sh
maatctl pull <プロジェクト> [ディレクトリ]
```

ディレクトリを省略すると、`maatctl` は `./<プロジェクト>` に書き出します。
`maatctl` は、`.maat` ファイルと記録ファイル `.maatctl.json` を保存します。記録ファイルの内容は、接続先・プロジェクト・版・各ファイルのハッシュ値です。

手元で変更したファイルか記録のないファイルがサーバーの内容と違う場合、`maatctl` は何も書き込まずに中止します。
サーバーの内容で上書きする利用者は、`--force` を指定します。`--force` は、手元にだけあるファイルを削除しません。

```sh
maatctl pull <プロジェクト> [ディレクトリ] --force
```

別の接続先かプロジェクトの記録があるディレクトリには、`--force` を指定しても書き出せません。

### 差分

利用者はファイルを編集した後に、サーバーの内容との差分を確認します。ディレクトリの既定値は、現在のディレクトリです。

```sh
maatctl diff [ディレクトリ]
```

差分の変更前はサーバーの内容で、変更後は手元の内容です。
`maatctl` は、次の場合に警告を表示します。

- 書き出したファイルが手元にない場合
- サーバーにだけあるファイルがある場合
- 書き出し後にサーバーの版が進んだ場合

### 取り込み

`--yes` を指定しない `push` は、差分と送信対象を表示するだけです。

```sh
maatctl push [ディレクトリ]
```

利用者は表示を確認してから、`--yes` を指定して送信します。

```sh
maatctl push [ディレクトリ] --yes
```

`maatctl` は、変更のあるファイルだけを送信します。送信後に `maatctl` は、サーバーの内容と版を手元に反映します。

`maatctl` は、次の場合に取り込みを中止します。

- 書き出し後にサーバーの版が進んだ場合
- サーバーが版の照合に対応していないか、版を確認できない場合。利用者がこの照合を迂回する方法はありません。
- 記録に版がない場合。利用者は `maatctl pull` で取得し直します。手元に変更がある利用者は、変更を別の場所に保存してから `--force` を指定します。
- サーバーにあるファイルが手元にない場合。取り込みでは、ファイルを削除できません。

通信の失敗などで取り込みの結果が不明な場合、利用者は `maatctl diff` で確認します。

## 閲覧と作成

プロジェクトの一覧の取得と作成には、次のコマンドを使います。

```sh
maatctl projects
maatctl projects create <プロジェクト> <名称>
```

論点とタスクの表示には、次のコマンドを使います。

```sh
maatctl questions <プロジェクト>
maatctl questions <プロジェクト> <論点ID>
maatctl tasks <プロジェクト>
maatctl tasks <プロジェクト> --ready
```

利用者が `--ready` を指定すると、`maatctl` は着手できるタスクだけを表示します。表示の順序は、サーバーが決めた着手の順です。
サーバーが着手できるタスクの表示に対応していない場合、`maatctl` は失敗します。

一覧の出力は、タブ区切りです。利用者が `--json` を指定すると、`maatctl` は JSON を出力します。

## Software Factory

エージェントと利用者は、`maatctl factory` でタスクの占有と結果を記録します。
どのタスクを割り当てるか、占有の期限、再試行の回数の上限は、サーバーが判断します。
サーバーがこの API に対応していない場合、`maatctl factory` は失敗します。

### 準備

利用者は、エピックかタスクにリポジトリを対応づけます。サーバーは、リポジトリの対応がないタスクを割り当てません。

```sh
maatctl factory link <プロジェクト> --epic <エピックID> --repository <URL>
maatctl factory link <プロジェクト> --task <タスクID> --repository <URL>
```

対応の解除と、並列数の上限の変更には、次のコマンドを使います。

```sh
maatctl factory unlink <プロジェクト> --epic <エピックID>
maatctl factory unlink <プロジェクト> --task <タスクID>
maatctl factory limit <プロジェクト> <数>
```

利用者は、次のコマンドで1つのタスクを割り当ての対象外にします。

```sh
maatctl factory exclude <プロジェクト> <タスクID>
```

### 割り当て

エージェントは、セッションの ID を指定して割り当てを受け取ります。

```sh
maatctl factory claim <プロジェクト> --session <セッションID>
```

`--session` の代わりに、環境変数 `MAAT_SESSION` も使えます。ID は、英小文字・数字と区切りのハイフンで指定します。どちらも指定がなければ、終了コード 2 で中止します。

サーバーは、タスクを実行したセッションによる同じタスクの検収を拒否します。1つのセッションは、1つの割り当てだけを担当します。

割り当てがある場合、`maatctl` はタスク・占有の ID・期限と、次の操作のコマンドを表示します。割り当てがない場合は「割り当てはありません」と表示し、終了コードは 0 です。

タスクに仮の選択肢がある場合、`maatctl` は論点と仮の選択肢も表示します。根拠の論点に採用された選択肢がある場合、`maatctl` はその選択肢も表示します。作業ブランチの実装が以前の仮の選択肢に従っている可能性がある場合、`maatctl` は実行と検収の割り当てに以前の仮の選択肢と今の前提を並べて表示します。

仮の選択肢に対応していない版のサーバーは、仮の選択肢の項目を返しません。この場合、`maatctl` は仮の選択肢の記録がないものとして扱います。今の前提の区分を返さない版のサーバーもあります。この版の応答と、この版の応答を保存した監督プロセスの記録では、`maatctl` は以前の仮の選択肢を示し、今の前提が不明であることを表示します。

### 延長

占有には期限があります。エージェントは、作業の間、次のコマンドをバックグラウンドで実行します。

```sh
maatctl factory extend <プロジェクト> <タスクID> --occupancy <占有ID> --keep
```

`--keep` は、2分ごとに期限を延長します。サーバーが延長を拒否すると終了します。通信の失敗かサーバーの一時的な失敗は、1回なら続行し、2回続くと終了します。
`--keep` を指定しない場合は、1回だけ延長します。

### 結果の記録

実行者は、結果を記録して検収を待ちます。

```sh
maatctl factory submit <プロジェクト> <タスクID> --occupancy <占有ID> --branch <ブランチ> --pull-request <URL> --verification <検証の内容>
```

検収者は、差し戻すか合格を記録します。`--checks` には、CI が成功した場合に `passed`、PR に CI の検査が未設定の場合に `missing` を指定します。

```sh
maatctl factory send-back <プロジェクト> <タスクID> --occupancy <占有ID> --reason <理由>
maatctl factory accept <プロジェクト> <タスクID> --occupancy <占有ID> --head <SHA> --checks passed|missing
```

検収者は、merge の後に完了を記録します。`--merged` には、merge で作成されたコミットではなく合格を記録した PR の head のコミットを指定します。

```sh
maatctl factory complete <プロジェクト> <タスクID> --occupancy <占有ID> --merged <合格した head の SHA>
```

作業を続けられないエージェントは、理由を添えて失敗を報告します。

```sh
maatctl factory fail <プロジェクト> <タスクID> --occupancy <占有ID> --reason <理由>
```

タスクの仮の選択肢と異なる決定か論点の取り下げがある場合、サーバーは `submit`・`send-back`・`accept`・`fail`・`conflict`・`head-change` を記録した後に実行を要対応にします。`complete` は拒否しません。

検収中にタスクの仮の選択肢が変更された場合、サーバーは `send-back` と `accept` を受け付けた後、差し戻しにも合格にもせず実行を検収待ちに戻します。合格の後に変更された場合、サーバーは merge を割り当てずに実行を検収待ちに戻します。

### 監督の記録

エージェントを起動する側は、次のコマンドで作業の経過を記録します。

```sh
maatctl factory branch <プロジェクト> <タスクID> --occupancy <占有ID> --branch <ブランチ> [--pull-request <URL>]
maatctl factory merge-failed <プロジェクト> <タスクID> --occupancy <占有ID> --reason <理由>
maatctl factory conflict <プロジェクト> <タスクID> --occupancy <占有ID> --reason <理由>
maatctl factory head-change <プロジェクト> <タスクID> --occupancy <占有ID> --head <SHA>
maatctl factory time-out <プロジェクト> <タスクID> --occupancy <占有ID>
maatctl factory need-person <プロジェクト> <タスクID> --occupancy <占有ID> --reason <理由>
```

- `branch`: 実行者の作業ブランチと PR を記録します。
- `merge-failed`: merge の失敗を記録します。実行は要対応になります。
- `conflict`: 競合を報告します。
- `head-change`: PR の head の変更を報告します。実行は検収中に戻ります。
- `time-out`: 60分の上限への到達を記録します。実行は要対応になります。
- `need-person`: 許可されていない操作が必要なことを記録します。実行は要対応になります。

### 利用者の操作

利用者は、次のコマンドで実行を停止します。

```sh
maatctl factory stop <プロジェクト> <タスクID>
maatctl factory stop-all <プロジェクト>
maatctl factory lift-halt <プロジェクト>
```

`stop-all` は、全ての実行と新しい割り当てを停止します。`lift-halt` は、新しい割り当てを再び許可します。`lift-halt` は、停止した実行を再開しません。

利用者は、停止か要対応の実行に次の操作を選びます。

```sh
maatctl factory resume <プロジェクト> <タスクID>
maatctl factory complete-by-user <プロジェクト> <タスクID>
maatctl factory cancel <プロジェクト> <タスクID> --reason <理由>
```

`resume` は、実行を再開します。`complete-by-user` はタスクを完了にします。`cancel` はタスクを中止にします。

### 一覧

```sh
maatctl factory runs <プロジェクト>
```

タスクごとの最新の実行を、タブ区切りで表示します。許可されていない操作か merge の失敗で要対応になった実行は、詳細の列に理由の文を表示します。結果の記録などの応答の表示も、同じ理由の文を「詳細」の行に表示します。利用者が `--json` を指定すると、`maatctl` はサーバーの応答を出力します。リポジトリの対応と並列数の上限は、`--json` の出力で確認します。

### 通信の失敗

結果が不明な場合、`maatctl` は次の操作を案内します。

- `claim`・`submit`・`complete`: 同じコマンドを再実行します。`claim` の再実行では、同じセッションに同じ占有が返ります。
- そのほか: `maatctl factory runs` で確認します。

### 監督プロセス

監督プロセスは、割り当ての受け取り、エージェントの起動、PR の作成と merge、結果の記録を自動で繰り返します。
エージェントはファイルの編集と `node --test` の実行だけを担当し、監督プロセスが git と gh の操作を代行します。

```sh
maatctl factory supervise <プロジェクト> --config <パス>
```

利用者は、空白を含まないディレクトリに設定ファイルを置きます。

```json
{
  "url": "http://127.0.0.1:47871",
  "project": "library",
  "repository": "https://github.com/iwasa-kosui/maat-factory-sandbox",
  "maxParallel": 2,
  "checks": ["node --test"],
  "claude": "<claude の絶対パス>",
  "executor": { "model": "claude-sonnet-5-6", "effort": "medium" },
  "reviewer": { "model": "claude-sonnet-5-6", "effort": "medium" }
}
```

監督プロセスは、次の範囲を外れる設定では起動しません。

- 接続先は `localhost` か `127.0.0.1` に限ります。
- プロジェクトは `library`、リポジトリは上の1件に限ります。
- 並列数は2以下です。
- 検査のコマンドは `node --test` だけです。

利用者は、事前に `claude` と `gh` にログインします。監督プロセスは、同じ複製の `cloudflare/` で `wrangler dev` を起動します。このため利用者は、事前に `cloudflare/` の依存のインストールと build を実行します。

監督プロセスは、設定ファイルと同じディレクトリに次の内容を保存します。

- `state.json`: 監督の状態です。このファイルが壊れている場合、監督プロセスは割り当てを受け付けずに待ちます。
- `supervisor.lock`: 二重の起動を防ぐロックです。別の監督プロセスが動いている場合、監督プロセスは起動しません。強制終了で残ったロックは、起動を妨げません。
- `runs/`: 実行中の作業場所です。
- `kept/` と `kept-week/`: 停止や失敗で残した作業場所です。監督プロセスは自動で削除しません。
- `logs/`: 完了した実行のログです。監督プロセスは自動で削除しません。
- `wrangler/`: 手元の maat のデータです。

監督プロセスは、SIGTERM を受けるとエージェントと `wrangler dev` を停止し、状態を残して終了します。次の起動で監督プロセスは作業を再開します。
利用者が実行を停止すると、監督プロセスは次の周期（約5秒）でエージェントを停止します。
`claude` にログインできない場合、監督プロセスは新しい割り当てを停止します。利用者がログインし直してから監督プロセスを再起動すると、割り当ては再開します。

常駐させる場合の launchd の設定のひな型は、[launchd/me.kosui.maat-factory.plist](launchd/me.kosui.maat-factory.plist) です。ひな型のパスは端末に合わせて書き換えます。

監督プロセスは、作業ブランチと PR・時間の超過・merge の失敗・競合・head の変更・要対応の理由も maat に記録します。

タスクに仮の選択肢がある場合、監督プロセスは実行者に、仮の選択肢に従った実装と PR の本文への仮の前提の記載を指示します。検収者には、仮の選択肢に従っていることを基準に加えて指示します。

作業ブランチの実装が以前の仮の選択肢に従っている可能性がある場合、監督プロセスは以前の仮の選択肢と今の前提を伝えます。監督プロセスは実行者に、今の前提と異なる以前の選択肢だけを前提にした実装を残さないことを指示します。検収者には、今の仮の選択肢と根拠の決定に従っていない実装を合格にしないことを指示します。

監督プロセスは、一時的な失敗を次のように再試行します。

- push か PR の作成に失敗した場合は、30秒以上の間隔を空けて、占有の期限か60分の上限まで再試行します。
- `gh pr merge` が失敗しても PR が open で合格した head のままの場合は、5回まで再試行し、超えたら merge の失敗を記録します。
- maat が競合（HTTP 409）を返した要求は再試行します。

## 競合

書き出し後に画面や MCP がプロジェクトの内容を変更すると、`push` は終了コード 4 で中止します。利用者は次の順で対応します。

1. 手元の変更を別の場所に保存します。
2. `maatctl pull <プロジェクト> <ディレクトリ> --force` でサーバーの内容を取得し直します。
3. 取得したファイルに手元の変更を反映します。
4. `maatctl push <ディレクトリ>` で差分を確認してから、`--yes` を指定して送信します。

送信中に手元のファイルが変わった場合、`maatctl` は手元のファイルと記録を更新しません。この場合も、利用者は同じ順で対応します。

## 終了コード

- `0`: 成功
- `1`: 失敗
- `2`: 使い方か接続先の指定の誤り
- `3`: ログインが必要
- `4`: 競合

## 認証情報

`https` の接続先の認証には、Cloudflare Access のトークンを使います。

- `cloudflared` は、トークンを `~/.cloudflared/` に保存します。
- `maatctl` は、トークンを保存も表示もしません。
- `maatctl` は実行のたびに `cloudflared` からトークンを受け取り、接続先にだけ送ります。
- `maatctl` はリダイレクト先を追いません。

`localhost` と `127.0.0.1` への `http` の接続では、`maatctl` はトークンを使いません。

## 開発

利用者は `cli/` で次のコマンドを実行します。

```sh
pnpm install
pnpm check
pnpm lint
pnpm test
```

`check` は型検査で、`lint` は oxlint です。テストは、模擬の `cloudflared`・`claude`・`gh` と手元の模擬サーバーを使います。
