import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { FakeMaat, sandbox, type Sandbox } from "./support.ts";

let server: FakeMaat;
let box: Sandbox;

beforeEach(async () => {
  server = new FakeMaat();
  await server.start();
  box = await sandbox();
});

afterEach(async () => {
  await server.stop();
  await box.remove();
});

const TASK = "choose-delivery-days";
const OCCUPANCY = "3f0c2a9e-0000-4000-8000-000000000001";
const HEAD = "0123456789abcdef0123456789abcdef01234567";
const EXPIRES_AT = Date.UTC(2027, 0, 2, 3, 10);
const PULL_REQUEST = "https://github.com/example/library/pull/1";

const holdingWith = (tentative: unknown, revised: unknown = undefined, previous: unknown = undefined) => ({
  task: TASK,
  name: "分館へ予約の本を運ぶ曜日を決める",
  description: "",
  role: "execute",
  occupancy: { id: OCCUPANCY, expires_at: EXPIRES_AT },
  repository: "https://github.com/example/library",
  branch: "",
  pull_request: "",
  verification: "",
  head: "",
  returned_reason: "",
  failed_reason: "",
  setback: "",
  basis: new Array<unknown>(),
  tentative,
  revised,
  previous,
});
const holding = holdingWith(undefined);
const occupancy = {
  id: OCCUPANCY,
  role: "executor",
  session: "exec-1",
  environment: "local",
  expires_at: EXPIRES_AT,
  lease: "held",
};
const execution = (state: string, held: typeof occupancy | null, cause = "", reason = "") => ({
  task: TASK,
  name: "分館へ予約の本を運ぶ曜日を決める\u001b[31m",
  planned: true,
  run: "run-1",
  state,
  cause,
  reason,
  attempts: 0,
  repository: "https://github.com/example/library",
  branch: "",
  pull_request: "",
  occupancy: held,
});

const answer = (status: number, body: unknown) => {
  server.intercept = (_seen, response) => {
    response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    return true;
  };
};
const factory = (args: readonly string[], env: Record<string, string> = {}) =>
  box.run(["factory", ...args, "--url", server.url], env);
const sent = () => server.sent("POST").map((seen) => ({ path: seen.path, body: JSON.parse(seen.body) }));
const submit = ["submit", "library", TASK, "--occupancy", OCCUPANCY, "--branch", "factory/delivery-days"];
const result = ["--pull-request", "https://github.com/example/library/pull/1", "--verification", "曜日の案を確認した"];

describe("factory claim", () => {
  it("生成した ID とセッションを送り、次の操作のコマンドを表示する", async () => {
    answer(200, { holding });
    const claimed = await factory(["claim", "library"], { MAAT_SESSION: "exec-1" });
    assert.equal(claimed.code, 0, claimed.stderr);
    const [request] = sent();
    assert.ok(request);
    assert.equal(request.path, "/p/library/api/factory/claim");
    const { session, environment, run, occupancy: generated } = request.body;
    assert.deepEqual([session, environment], ["exec-1", "local"]);
    assert.match(run, /^[0-9a-f-]{36}$/);
    assert.match(generated, /^[0-9a-f-]{36}$/);
    assert.notEqual(run, generated);
    const command = (name: string, rest: string) =>
      `  maatctl factory ${name} library ${TASK} --occupancy ${OCCUPANCY} ${rest} --url ${server.url}`;
    assert.equal(
      claimed.stdout,
      [
        "割り当て: 実行",
        `タスク: ${TASK} 分館へ予約の本を運ぶ曜日を決める`,
        `占有の ID: ${OCCUPANCY}`,
        "期限: 2027-01-02T03:10:00.000Z",
        "リポジトリ: https://github.com/example/library",
        "根拠の論点: -",
        "次の操作:",
        command("extend", "--keep"),
        command("submit", "--branch <ブランチ> --pull-request <URL> --verification <検証の内容>"),
        command("fail", "--reason <理由>"),
        "",
      ].join("\n"),
    );
  });

  it("割り当てがなければそのことを表示し、JSON は応答のまま出す", async () => {
    answer(200, { holding: null });
    const text = await factory(["claim", "library", "--session", "exec-1"]);
    assert.equal(text.code, 0, text.stderr);
    assert.equal(text.stdout, "割り当てはありません\n");
    const json = await factory(["claim", "library", "--session", "exec-1", "--json"]);
    assert.deepEqual(JSON.parse(json.stdout), { holding: null });
  });

  it("仮の選択肢を表示し、形式の誤った項目がある応答は拒否する", async () => {
    const chosen = (label: unknown) => ({ question: "delivery-days", title: "運ぶ曜日", option: "weekly", label, status: "considering" });
    answer(200, { holding: holdingWith([chosen("週1回")]) });
    const claimed = await factory(["claim", "library", "--session", "exec-1"]);
    assert.equal(claimed.code, 0, claimed.stderr);
    assert.match(claimed.stdout, /仮の選択肢:\n  delivery-days \[検討中\] 運ぶ曜日: weekly 週1回\n/);

    const former = { question: "delivery-days", title: "運ぶ曜日", option: "daily", label: "毎日" };
    answer(200, { holding: holdingWith([chosen("週1回")], true, [former]) });
    const revised = await factory(["claim", "library", "--session", "exec-1"]);
    assert.match(revised.stdout, /今とは異なる前提で書かれた可能性があります\n以前の仮の選択肢:\n  delivery-days 運ぶ曜日: daily 毎日 → 今の前提: 不明です\n/);
    assert.doesNotMatch(claimed.stdout, /異なる前提/);
    for (const malformed of [holdingWith([], "yes"), holdingWith([], true, [{ question: "delivery-days" }])]) {
      answer(200, { holding: malformed });
      assert.notEqual((await factory(["claim", "library", "--session", "exec-1"])).code, 0);
    }

    for (const tentative of [null, "weekly", [chosen(1)]]) {
      answer(200, { holding: holdingWith(tentative) });
      const refused = await factory(["claim", "library", "--session", "exec-1"]);
      assert.notEqual(refused.code, 0);
      assert.equal(refused.stdout, "");
    }
  });

  it("採用された選択肢と今の前提を表示し、区分と今の選択肢が対応しない応答は拒否する", async () => {
    const former = { question: "pickup-hours", title: "受け取りの時間", option: "night", label: "夜間" };
    const morning = { option: "morning", label: "午前" };
    const ground = { id: "pickup-hours", title: "受け取りの時間", status: "decided", adopted: morning };
    const { question, title, option, label } = former;
    const answered = (change: unknown, current: unknown) => {
      const held = holdingWith([], true, [{ question, title, option, label, change, current }]);
      held.basis.push(ground);
      answer(200, { holding: held });
    };
    answered("overruled", morning);
    const claimed = await factory(["claim", "library", "--session", "exec-1"]);
    assert.equal(claimed.code, 0, claimed.stderr);
    assert.match(claimed.stdout, /根拠の論点:\n  pickup-hours \[決定済み\] 受け取りの時間: 採用された選択肢は morning 午前\n/);
    assert.match(claimed.stdout, /night 夜間 → 今の前提: 根拠の論点に移り、別の選択肢 morning 午前 に決定しました\n/);
    assert.doesNotMatch(claimed.stdout, /今の仮の選択肢/);
    for (const change of ["kept", "settled"]) {
      answered(change, morning);
      const same = await factory(["claim", "library", "--session", "exec-1"]);
      assert.equal(same.code, 0, same.stderr);
      assert.match(same.stdout, /今の内容は morning 午前 です\n/);
    }
    const reconsidered = holdingWith([]);
    reconsidered.basis.push({ id: "pickup-hours", title: "受け取りの時間", status: "needs-review", adopted: morning });
    answer(200, { holding: reconsidered });
    const reviewing = await factory(["claim", "library", "--session", "exec-1"]);
    assert.match(reviewing.stdout, /: 直前に採用された選択肢は morning 午前（決定済みではありません）\n/);
    const mismatched = [
      ["overruled", null],
      ["switched", undefined],
      ["settled", null],
      ["kept", undefined],
      ["unsettled", morning],
      ["dropped", morning],
      [undefined, morning],
      ["moved", null],
    ];
    for (const [change, current] of mismatched) {
      answered(change, current);
      const refused = await factory(["claim", "library", "--session", "exec-1"]);
      assert.notEqual(refused.code, 0);
      assert.equal(refused.stdout, "");
    }
  });

  it("セッションの指定がなければ終了コード 2", async () => {
    const missing = await factory(["claim", "library"]);
    assert.equal(missing.code, 2);
    assert.match(missing.stderr, /MAAT_SESSION/);
    assert.equal(server.requests.length, 0);
  });
});

describe("factory の記録と一覧", () => {
  it("submit は指定の値を送り、実行の状態を表示する", async () => {
    answer(200, { run: execution("awaiting-review", null) });
    const submitted = await factory([...submit, ...result]);
    assert.equal(submitted.code, 0, submitted.stderr);
    assert.equal(submitted.stdout, "状態: 検収待ち\n");
    assert.deepEqual(sent(), [
      {
        path: "/p/library/api/factory/submit",
        body: {
          task: TASK,
          occupancy: OCCUPANCY,
          branch: "factory/delivery-days",
          pull_request: "https://github.com/example/library/pull/1",
          verification: "曜日の案を確認した",
        },
      },
    ]);
  });

  it("422 は終了コード 1、409 は 4", async () => {
    for (const [status, code, exit] of [[422, "refused", 1], [409, "conflict", 4]] as const) {
      answer(status, { error: "受け付けられません", code });
      const refused = await factory(["accept", "library", TASK, "--occupancy", OCCUPANCY, "--head", HEAD, "--checks", "passed"]);
      assert.equal(refused.code, exit, code);
      assert.match(refused.stderr, /受け付けられません/);
    }
  });

  it("runs はタブ区切りで表示する", async () => {
    const waiting = execution("human-waiting", null, "merge-failed", "ブランチ保護\tで拒否されました");
    const runs = [execution("running", occupancy), waiting];
    answer(200, { halted: false, settings: { limit: 3, epics: [], tasks: [] }, runs });
    const listed = await factory(["runs", "library"]);
    assert.equal(listed.code, 0, listed.stderr);
    assert.equal(
      listed.stdout,
      [
        "タスク\t名称\t状態\t理由\t詳細\t回数\t役割\tセッション\t期限",
        `${TASK}\t分館へ予約の本を運ぶ曜日を決める[31m\t実行中\t-\t-\t0\t実行者\texec-1\t2027-01-02T03:10:00.000Z`,
        `${TASK}\t分館へ予約の本を運ぶ曜日を決める[31m\t要対応\tmerge の失敗\tブランチ保護 で拒否されました\t0\t-\t-\t-`,
        "",
      ].join("\n"),
    );
  });

  it("branch は PR の URL を指定したときだけ送る", async () => {
    answer(200, { run: execution("running", occupancy) });
    const branched = ["branch", "library", TASK, "--occupancy", OCCUPANCY, "--branch", "factory/delivery-days"];
    assert.equal((await factory(branched)).code, 0);
    assert.equal((await factory([...branched, "--pull-request", PULL_REQUEST])).code, 0);
    const body = { task: TASK, occupancy: OCCUPANCY, branch: "factory/delivery-days" };
    const linked = { task: TASK, occupancy: OCCUPANCY, branch: "factory/delivery-days", pull_request: PULL_REQUEST };
    assert.deepEqual(sent(), [
      { path: "/p/library/api/factory/branch", body },
      { path: "/p/library/api/factory/branch", body: linked },
    ]);
  });

  it("need-person は理由を送り、要対応の理由を表示する", async () => {
    answer(200, { run: execution("human-waiting", null, "permission-required", "依存の追加の許可") });
    const asked = await factory(["need-person", "library", TASK, "--occupancy", OCCUPANCY, "--reason", "依存の追加の許可"]);
    assert.equal(asked.code, 0, asked.stderr);
    assert.equal(asked.stdout, "状態: 要対応\n理由: 許可されていない操作が必要\n詳細: 依存の追加の許可\n");
    assert.deepEqual(sent(), [
      { path: "/p/library/api/factory/need-person", body: { task: TASK, occupancy: OCCUPANCY, reason: "依存の追加の許可" } },
    ]);
  });

  it("reason のない応答は、理由の文がないものとして読む", async () => {
    const run = execution("human-waiting", null, "merge-failed");
    Reflect.deleteProperty(run, "reason");
    answer(200, { run });
    const stopped = await factory(["stop", "library", TASK]);
    assert.equal(stopped.code, 0, stopped.stderr);
    assert.equal(stopped.stdout, "状態: 要対応\n理由: merge の失敗\n");
  });

  it("stop と cancel と exclude はタスクを指定して送る", async () => {
    answer(200, { run: execution("stopped", null) });
    const stopped = await factory(["stop", "library", TASK]);
    assert.equal(stopped.stdout, "状態: 停止\n", stopped.stderr);
    assert.equal((await factory(["cancel", "library", TASK, "--reason", "窓口で対応します"])).code, 0);
    answer(200, { limit: 3, epics: [], tasks: [] });
    assert.equal((await factory(["exclude", "library", TASK])).code, 0);
    assert.deepEqual(sent(), [
      { path: "/p/library/api/factory/stop", body: { task: TASK } },
      { path: "/p/library/api/factory/cancel", body: { task: TASK, reason: "窓口で対応します" } },
      { path: "/p/library/api/factory/settings", body: { kind: "designate-task", task: TASK, repository: "" } },
    ]);
  });

  it("stop-all と lift-halt は全体停止の状態を表示する", async () => {
    answer(200, { halted: true });
    const halted = await factory(["stop-all", "library"]);
    assert.equal(halted.stdout, "全体停止中です。新規の割り当てを停止しています\n", halted.stderr);
    answer(200, { halted: false });
    const lifted = await factory(["lift-halt", "library"]);
    assert.equal(lifted.stdout, "全体停止を解除しました\n", lifted.stderr);
    assert.deepEqual(sent(), [
      { path: "/p/library/api/factory/stop-all", body: {} },
      { path: "/p/library/api/factory/lift-halt", body: {} },
    ]);
  });

  it("extend --keep は拒否されたら終了する", async () => {
    answer(422, { error: "占有がありません", code: "refused" });
    const kept = await factory(["extend", "library", TASK, "--occupancy", OCCUPANCY, "--keep"]);
    assert.equal(kept.code, 1);
    assert.match(kept.stderr, /占有がありません/);
    assert.equal(server.sent("POST").length, 1);
  });
});
