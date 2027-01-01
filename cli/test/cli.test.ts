import assert from "node:assert/strict";
import { chmod, mkdir, readdir, rm, stat, symlink } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { FakeMaat, sandbox, TOKEN, type Sandbox } from "./support.ts";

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

const pull = (...extra: readonly string[]) => box.run(["pull", "demo", "--url", server.url, ...extra]);
const manifest = async () => JSON.parse(await box.read("demo/.maatctl.json"));

const reply = (status: number, body: string, headers: Record<string, string> = {}) => {
  server.intercept = (_seen, response) => {
    response.writeHead(status, headers).end(body);
    return true;
  };
};

const replyToPut = (status: number, body: unknown) => {
  server.intercept = (seen, response) => {
    if (seen.method !== "PUT") return false;
    response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    return true;
  };
};

describe("引数と接続先", () => {
  it("使い方と版を表示する", async () => {
    assert.match((await box.run(["--help"])).stdout, /maatctl push/);
    assert.equal((await box.run(["--version"])).stdout, "0.1.0\n");
  });

  it("未知のオプションと余分な引数は終了コード 2", async () => {
    for (const args of [["projects", "--all"], ["projects", "extra"], ["diff", "a", "b"], ["tasks", "demo", "--yes"], []]) {
      const result = await box.run(args);
      assert.equal(result.code, 2, args.join(" "));
      assert.equal(result.stdout, "");
    }
  });

  it("接続先がなければエラー", async () => {
    const result = await box.run(["projects"]);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /MAAT_URL/);
  });

  it("環境変数の接続先を使う", async () => {
    assert.equal((await box.run(["projects"], { MAAT_URL: server.url })).code, 0);
  });

  it("localhost 以外の http とパス付きの URL を拒否する", async () => {
    for (const url of ["http://example.invalid", "https://user:pw@maat.invalid", "https://maat.invalid/p/demo"]) {
      assert.equal((await box.run(["projects", "--url", url])).code, 2, url);
    }
  });
});

describe("projects", () => {
  it("一覧から制御文字を除去する", async () => {
    const result = await box.run(["projects", "--url", server.url]);
    assert.equal(result.code, 0, result.stderr);
    assert.ok(result.stdout.includes("見本[31m"));
    assert.ok(!result.stdout.includes("\u001b"));
    assert.equal(server.requests[0]?.headers["cf-access-token"], undefined);
  });

  it("作成の要求に Origin と Content-Type を付ける", async () => {
    const result = await box.run(["projects", "create", "next", "次の企画", "--url", server.url, "--json"]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).project.id, "next");
    const [sent] = server.sent("POST");
    assert.equal(sent?.headers.origin, server.url);
    assert.equal(sent?.headers["content-type"], "application/json");
    assert.deepEqual(JSON.parse(sent?.body ?? ""), { id: "next", name: "次の企画" });
  });

  it("重複のエラーを表示する", async () => {
    reply(409, JSON.stringify({ error: "同じIDのプロジェクトがあります", code: "duplicate" }));
    const result = await box.run(["projects", "create", "demo", "名称", "--url", server.url]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /同じIDのプロジェクトがあります/);
  });

  it("応答の形式が想定外ならエラー", async () => {
    reply(200, "<html></html>", { "Content-Type": "text/html" });
    const result = await box.run(["projects", "--url", server.url]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /想定外の形式/);
  });
});

describe("応答の区別", () => {
  const cases = [
    ["Access のログイン画面への 302", 302, { Location: "https://team.invalid/cdn-cgi/access/login/maat" }, 3, /maatctl login/],
    ["401", 401, {}, 3, /maatctl login/],
    ["403", 403, {}, 1, /権限がありません/],
    ["ほかの 302", 302, { Location: "https://elsewhere.invalid/" }, 1, /想定外のリダイレクト/],
  ] as const;

  for (const [name, status, headers, code, message] of cases) {
    it(name, async () => {
      reply(status, "", headers);
      const result = await box.run(["projects", "--url", server.url]);
      assert.equal(result.code, code);
      assert.match(result.stderr, message);
      assert.equal(server.requests.length, 1);
    });
  }
});

describe("pull", () => {
  it("ファイルと記録を書き出す", async () => {
    const result = await pull();
    assert.equal(result.code, 0, result.stderr);
    assert.equal(await box.read("demo/decisions.maat"), "decision a\n");
    const record = await manifest();
    assert.deepEqual(Object.keys(record), ["url", "project", "version", "files"]);
    assert.equal(record.url, server.url);
    assert.equal(record.version, 3);
    assert.deepEqual(Object.keys(record.files), ["decisions.maat", "plan.maat"]);
    assert.deepEqual((await readdir(join(box.root, "demo"))).sort(), [".maatctl.json", "decisions.maat", "plan.maat"]);
  });

  it("手元で削除したファイルは --force なしで復元する", async () => {
    await pull();
    await rm(join(box.root, "demo", "plan.maat"));
    assert.equal((await pull()).code, 0);
    assert.equal(await box.read("demo/plan.maat"), "plan a\n");
  });

  it("版のないサーバーは版なしと記録する", async () => {
    server.versioned = false;
    assert.equal((await pull()).code, 0);
    assert.equal((await manifest()).version, null);
  });

  it("手元の変更があれば何も書かず、--force で上書きする", async () => {
    await pull();
    await box.write("demo/plan.maat", "mine\n");
    server.sources["decisions.maat"] = "decision b\n";
    server.version = 4;
    const refused = await pull();
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /plan\.maat/);
    assert.equal(await box.read("demo/decisions.maat"), "decision a\n");
    assert.equal((await manifest()).version, 3);
    assert.equal((await pull("--force")).code, 0);
    assert.equal(await box.read("demo/plan.maat"), "plan a\n");
    assert.equal(await box.read("demo/decisions.maat"), "decision b\n");
  });

  it("記録のないファイルは内容が同じ場合だけ上書きできる", async () => {
    await mkdir(join(box.root, "demo"));
    await box.write("demo/plan.maat", "mine\n");
    assert.equal((await pull()).code, 1);
    assert.deepEqual(await readdir(join(box.root, "demo")), ["plan.maat"]);
    await box.write("demo/plan.maat", "plan a\n");
    assert.equal((await pull()).code, 0);
  });

  it("サーバーにないファイルは手元の変更として扱い、--force でも削除しない", async () => {
    await pull();
    await box.write("demo/figures.maat", "figure\n");
    assert.equal((await pull()).code, 1);
    const forced = await pull("--force");
    assert.equal(forced.code, 0);
    assert.match(forced.stdout, /figures\.maat/);
    assert.equal(await box.read("demo/figures.maat"), "figure\n");
  });

  it("別のプロジェクトと接続先の記録は --force でも拒否する", async () => {
    await pull();
    server.intercept = (seen, response) => {
      response.writeHead(200, { "Maat-Version": "1" }).end(seen.path.includes("/p/other/") ? "{}" : "");
      return true;
    };
    const other = await box.run(["pull", "other", "demo", "--url", server.url, "--force"]);
    assert.equal(other.code, 1);
    assert.match(other.stderr, /別の接続先かプロジェクト/);
    const elsewhere = await box.run(["pull", "demo", "--url", "http://localhost:1", "--force"]);
    assert.equal(elsewhere.code, 2);
    assert.match(elsewhere.stderr, /記録と一致しません/);
    assert.equal((await manifest()).project, "demo");
  });

  it("未知のファイル名を拒否する", async () => {
    server.sources["../escape.maat"] = "x";
    const result = await pull();
    assert.equal(result.code, 1);
    assert.match(result.stderr, /未知のファイル名/);
    assert.deepEqual(await readdir(box.root), []);
  });

  it("シンボリックリンクを拒否する", async () => {
    await mkdir(join(box.root, "demo"));
    await box.write("outside", "keep");
    await symlink(join(box.root, "outside"), join(box.root, "demo", "plan.maat"));
    const result = await pull("--force");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /シンボリックリンク/);
    assert.equal(await box.read("outside"), "keep");
    assert.deepEqual(await readdir(join(box.root, "demo")), ["plan.maat"]);
  });
});

describe("diff", () => {
  it("サーバーから手元への差分を表示する", async () => {
    await pull();
    await box.write("demo/plan.maat", "plan b\u001b[2J\r\n");
    const result = await box.run(["diff", "demo"]);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /--- server\/plan\.maat\n\+\+\+ local\/plan\.maat/);
    assert.match(result.stdout, /^-plan a$/m);
    assert.ok(result.stdout.includes("+plan b␛[2J␍"));
    assert.ok(!result.stdout.includes("\u001b"));
  });

  it("差分の有無と版の更新と削除を伝える", async () => {
    await pull();
    assert.match((await box.run(["diff", "demo"])).stdout, /差分はありません/);
    server.version = 5;
    await rm(join(box.root, "demo", "plan.maat"));
    const result = await box.run(["diff", "demo"]);
    assert.equal(result.code, 0);
    assert.match(result.stderr, /削除されたファイルがあります: plan\.maat/);
    assert.match(result.stderr, /記録の版 3、サーバーの版 5/);
  });

  it("記録のないディレクトリはエラー", async () => {
    const result = await box.run(["diff"]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /記録がありません/);
  });
});

describe("push", () => {
  const edit = async () => {
    await pull();
    await box.write("demo/decisions.maat", "decision mine\n");
  };

  it("--yes がなければ送信しない", async () => {
    await edit();
    const result = await box.run(["push", "demo"]);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /\+decision mine/);
    assert.match(result.stdout, /--yes/);
    assert.equal(server.sent("PUT").length, 0);
  });

  it("差分のあるファイルだけを送り、書き換えられた内容で手元を更新する", async () => {
    await edit();
    server.rewrite = (sources) => (sources["decisions.maat"] += "// rewritten\n");
    const result = await box.run(["push", "demo", "--yes"]);
    assert.equal(result.code, 0, result.stderr);
    const [sent] = server.sent("PUT");
    assert.equal(sent?.headers["maat-expected-version"], "3");
    assert.equal(sent?.headers.origin, server.url);
    assert.deepEqual(JSON.parse(sent?.body ?? ""), { "decisions.maat": "decision mine\n" });
    assert.match(result.stdout, /サーバーが書き換えたファイル: decisions\.maat/);
    assert.equal(await box.read("demo/decisions.maat"), "decision mine\n// rewritten\n");
    assert.equal((await manifest()).version, 4);
    assert.match((await box.run(["push", "demo", "--yes"])).stdout, /送信する差分はありません/);
    assert.equal(server.sent("PUT").length, 1);
  });

  it("版がなければ中止する", async () => {
    await edit();
    server.versioned = false;
    const fromServer = await box.run(["push", "demo", "--yes"]);
    assert.equal(fromServer.code, 1);
    assert.match(fromServer.stderr, /版の照合に対応していない/);
    await pull("--force");
    server.versioned = true;
    await box.write("demo/plan.maat", "mine\n");
    assert.equal((await box.run(["push", "demo", "--yes"])).code, 1);
    assert.equal(server.sent("PUT").length, 0);
  });

  it("版が進んでいれば送信前に中止する", async () => {
    await edit();
    server.version = 4;
    const result = await box.run(["push", "demo", "--yes"]);
    assert.equal(result.code, 4);
    assert.match(result.stderr, /maatctl pull demo demo --force/);
    assert.equal(server.sent("PUT").length, 0);
  });

  it("手元で削除したファイルがあれば中止する", async () => {
    await edit();
    await rm(join(box.root, "demo", "plan.maat"));
    const result = await box.run(["push", "demo", "--yes"]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /削除できません/);
    assert.equal(server.sent("PUT").length, 0);
  });

  it("409 は競合として扱う", async () => {
    await edit();
    replyToPut(409, { error: "版が違います", code: "conflict" });
    const result = await box.run(["push", "demo", "--yes"]);
    assert.equal(result.code, 4);
    assert.match(result.stderr, /取得し直してください/);
    assert.equal(server.sent("PUT").length, 1);
    assert.equal((await manifest()).version, 3);
  });

  it("422 の内容を表示する", async () => {
    await edit();
    replyToPut(422, { error: "decisions.maat の 1 行 2 列: 読み取れません", code: "unreadable" });
    const result = await box.run(["push", "demo", "--yes"]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /decisions\.maat の 1 行 2 列/);
    assert.equal(await box.read("demo/decisions.maat"), "decision mine\n");
  });

  it("送信後に通信が切れたら結果は不明と伝え、再試行しない", async () => {
    await edit();
    server.intercept = (seen, response) => {
      if (seen.method !== "PUT") return false;
      response.socket?.destroy();
      return true;
    };
    const result = await box.run(["push", "demo", "--yes"]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /取り込まれたかどうかは不明です/);
    assert.equal(server.sent("PUT").length, 1);
  });

  it("送信中に変更された手元のファイルと記録は更新しない", async () => {
    await edit();
    server.intercept = async (seen) => {
      if (seen.method === "PUT") await box.write("demo/decisions.maat", "during\n");
      return false;
    };
    server.rewrite = (sources) => (sources["decisions.maat"] += "// rewritten\n");
    const result = await box.run(["push", "demo", "--yes"]);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /送信中に手元のファイルが変更されました: decisions\.maat/);
    assert.equal(await box.read("demo/decisions.maat"), "during\n");
    assert.equal((await manifest()).version, 3);
    server.intercept = () => false;
    assert.equal((await box.run(["push", "demo", "--yes"])).code, 4);
    assert.equal(server.sent("PUT").length, 1);
  });
});

describe("出力先の異常", () => {
  it("読み手が先に閉じても送信と記録の更新を終え、終了コード 0 になる", async () => {
    await pull();
    await box.write("demo/plan.maat", "changed line\n".repeat(50_000));
    const result = await box.redirected("| head -n 3", ["push", "demo", "--yes"]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout.split("\n").length, 4);
    assert.equal(server.sent("PUT").length, 1);
    assert.equal((await manifest()).version, 4);
  });

  it("EPIPE 以外の出力エラーは失敗にする", async () => {
    await box.write("readonly", "");
    const result = await box.redirected("1<readonly", ["--help"]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /EBADF/);
  });
});

describe("pull の実行中の編集", () => {
  for (const extra of [[], ["--force"]]) {
    it(`応答を待つ間に保存された編集を上書きしない ${extra.join("")}`, async () => {
      await pull();
      server.sources["decisions.maat"] = "decision b\n";
      server.sources["plan.maat"] = "plan b\n";
      server.version = 4;
      server.intercept = async () => {
        await box.write("demo/plan.maat", "during\n");
        return false;
      };
      const result = await pull(...extra);
      assert.equal(result.code, 1, result.stdout);
      assert.match(result.stderr, /実行中に手元のファイルが変更されました: plan\.maat/);
      assert.equal(await box.read("demo/plan.maat"), "during\n");
      assert.equal(await box.read("demo/decisions.maat"), "decision a\n");
      assert.equal((await manifest()).version, 3);
    });
  }
});

describe("push の中止の案内", () => {
  const push = () => box.run(["push", "demo", "--yes"]);
  const saveFirst = /別の場所に保存してから maatctl pull demo demo --force で取得し直してください/;

  it("手元にないファイルがあれば、編集を保存してから取得し直すように案内する", async () => {
    await pull();
    await box.write("demo/decisions.maat", "mine\n");
    await rm(join(box.root, "demo", "plan.maat"));
    const result = await push();
    assert.equal(result.code, 1);
    assert.match(result.stderr, saveFirst);
  });

  it("記録に版がなければ pull で取得し直すように案内する", async () => {
    server.versioned = false;
    await pull();
    server.versioned = true;
    await box.write("demo/plan.maat", "mine\n");
    const result = await push();
    assert.equal(result.code, 1);
    assert.match(result.stderr, /記録に版がない/);
    assert.match(result.stderr, /maatctl pull demo demo で取得し直してください/);
    assert.match(result.stderr, /別の場所に保存してから --force/);
    assert.doesNotMatch(result.stderr, /サーバー/);
    assert.equal(server.sent("PUT").length, 0);
  });

  for (const recorded of [true, false]) {
    it(`サーバーの応答に版がなければ両方の可能性を伝える（記録の版: ${recorded ? "あり" : "なし"}）`, async () => {
      server.versioned = recorded;
      await pull();
      server.versioned = false;
      await box.write("demo/plan.maat", "mine\n");
      const result = await push();
      assert.equal(result.code, 1);
      assert.match(result.stderr, /版の照合に対応していないか、版を確認できない状態/);
      assert.doesNotMatch(result.stderr, /記録に版がない/);
      assert.equal(server.sent("PUT").length, 0);
    });
  }
});

describe("制御文字と書式文字", () => {
  const name = "a\u007f\u009b31m\u061c\u200e\u202e\u2066b👨\u200d👩";
  const listed = () => {
    server.intercept = (_seen, response) => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ projects: [{ id: "demo", name, createdAt: 0 }] }));
      return true;
    };
  };

  it("JSON の出力は C1 制御文字と双方向制御文字をエスケープし、値を保つ", async () => {
    listed();
    const result = await box.run(["projects", "--url", server.url, "--json"]);
    assert.equal(result.code, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /[\u007f-\u009f\p{Bidi_Control}]/u);
    assert.ok(result.stdout.includes("\\u202e"));
    assert.equal(JSON.parse(result.stdout).projects[0].name, name);
  });

  it("一覧は双方向制御文字を除去し、絵文字の結合は残す", async () => {
    listed();
    const result = await box.run(["projects", "--url", server.url]);
    assert.doesNotMatch(result.stdout, /\p{Bidi_Control}/u);
    assert.ok(result.stdout.includes("a31mb👨\u200d👩"));
  });

  it("差分は書式文字を符号位置で表示する", async () => {
    await pull();
    await box.write("demo/plan.maat", "x\u202e\u200b\u200d\u{e0001}y\n");
    const result = await box.run(["diff", "demo"]);
    assert.ok(result.stdout.includes("+x<U+202E><U+200B><U+200D><U+E0001>y"), result.stdout);
    assert.doesNotMatch(result.stdout, /\p{Cf}/u);
  });
});

describe("ファイルの権限", () => {
  const mode = async (path: string) => (await stat(join(box.root, path))).mode & 0o777;

  it("置き換えるファイルは元の権限を引き継ぐ", async () => {
    await pull();
    await chmod(join(box.root, "demo", "plan.maat"), 0o600);
    await chmod(join(box.root, "demo", ".maatctl.json"), 0o640);
    server.sources["plan.maat"] = "plan b\n";
    server.version = 4;
    assert.equal((await pull()).code, 0);
    assert.equal(await box.read("demo/plan.maat"), "plan b\n");
    assert.equal(await mode("demo/plan.maat"), 0o600);
    assert.equal(await mode("demo/.maatctl.json"), 0o640);
  });
});

describe("questions と tasks", () => {
  const question = {
    id: "q1",
    title: "方式\u0007",
    status: "decided",
    requirement: "要求A",
    criteria: ["費用"],
    options: [{ id: "a", label: "案A", assessments: ["安い"], evidence: [], affects: [] }],
    assumptions: [{ statement: "前提A", status: "unverified", word: "未確認" }],
    resolution: { option: "a", label: "案A", reason: "理由A", accepted: "欠点A" },
    draft: null,
    cause: "",
    withdrawn: "",
  };
  const task = {
    id: "t1",
    name: "作業\n一",
    status: "in-progress",
    assignee: "",
    start: "",
    due: "",
    priority: "high",
    sprint: "",
    epic: { id: "e1", name: "基盤" },
  };

  beforeEach(() => {
    server.intercept = (seen, response) => {
      const plan = seen.path.endsWith("/api/plan");
      if (seen.path.endsWith("question=none")) {
        response.writeHead(404, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: "指定された論点が見つかりません", code: "question-not-found" }));
        return true;
      }
      const body = plan ? { tasks: [task] } : { questions: [{ id: "q1", title: "方式", status: "decided" }], question };
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
      return true;
    };
  });

  const run = (...args: readonly string[]) => box.run([...args, "--url", server.url]);

  it("論点の一覧と詳細を表示する", async () => {
    assert.match((await run("questions", "demo")).stdout, /q1\t決定済み\t方式/);
    const detail = await run("questions", "demo", "q1");
    assert.match(detail.stdout, /採用理由: 理由A/);
    assert.ok(!detail.stdout.includes("\u0007"));
    assert.equal(server.requests.at(-1)?.path, "/p/demo/api/workspace?question=q1");
    assert.equal(JSON.parse((await run("questions", "demo", "q1", "--json")).stdout).question.id, "q1");
    const missing = await run("questions", "demo", "none");
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /論点が見つかりません/);
  });

  it("タスクを表示する", async () => {
    assert.match((await run("tasks", "demo")).stdout, /t1\t進行中\t-\t-\t-\t高\t-\t基盤\t作業 一/);
    assert.equal(JSON.parse((await run("tasks", "demo", "--json")).stdout).tasks[0].id, "t1");
  });
});

describe("着手できるタスク", () => {
  const task = (id: string, status: string, priority: string) => ({
    id,
    name: `作業 ${id}`,
    status,
    assignee: "",
    start: "",
    due: "",
    priority,
    sprint: "",
    epic: null,
  });
  const listed = [task("t3", "not-started", "low"), task("t1", "in-progress", "highest"), task("t2", "not-started", "")];

  const answer = (tasks: readonly unknown[]) => reply(200, JSON.stringify({ version: 3, tasks }), { "Content-Type": "application/json" });
  const run = (...args: readonly string[]) => box.run([...args, "--url", server.url]);

  it("応答の順序のまま表示する", async () => {
    answer(listed);
    const result = await run("tasks", "demo", "--ready");
    assert.equal(result.code, 0, result.stderr);
    assert.equal(
      result.stdout,
      [
        "ID\t状態\t担当者\t開始日\t期限\t優先度\tスプリント\tエピック\t名称",
        "t3\t未着手\t-\t-\t-\t低\t-\t-\t作業 t3",
        "t1\t進行中\t-\t-\t-\t最優先\t-\t-\t作業 t1",
        "t2\t未着手\t-\t-\t-\t-\t-\t-\t作業 t2",
        "",
      ].join("\n"),
    );
    assert.deepEqual(server.requests.map((seen) => seen.path), ["/p/demo/api/tasks/ready"]);
  });

  it("JSON は応答の順序と内容を保つ", async () => {
    answer(listed);
    const result = await run("tasks", "demo", "--ready", "--json");
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { tasks: listed });
  });

  it("空の一覧を表示する", async () => {
    answer([]);
    assert.equal((await run("tasks", "demo", "--ready")).stdout, "着手できるタスクはありません\n");
    assert.deepEqual(JSON.parse((await run("tasks", "demo", "--ready", "--json")).stdout), { tasks: [] });
  });

  it("--ready がなければ計画の API を呼ぶ", async () => {
    answer([]);
    assert.equal((await run("tasks", "demo")).stdout, "タスクはありません\n");
    assert.deepEqual(server.requests.map((seen) => seen.path), ["/p/demo/api/plan"]);
  });

  for (const [label, type, body, detail] of [
    ["経路がないサーバー", "application/json", JSON.stringify({ error: "該当する内容がありません", code: "not-found" }), /該当する内容がありません/],
    ["プロジェクトがない場合", "text/plain; charset=utf-8", "指定されたプロジェクトが見つかりません", /指定されたプロジェクトが見つかりません/],
  ] as const) {
    it(`404 は両方の可能性を示す: ${label}`, async () => {
      reply(404, body, { "Content-Type": type });
      const result = await run("tasks", "demo", "--ready");
      assert.equal(result.code, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /HTTP 404/);
      assert.match(result.stderr, detail);
      assert.match(result.stderr, /プロジェクトがないか、サーバーが着手できるタスクの表示に対応していない可能性があります/);
    });
  }

  it("ほかのコマンドの --ready と値の指定は終了コード 2", async () => {
    for (const args of [
      ["login", "--ready"],
      ["projects", "--ready"],
      ["projects", "create", "next", "次の企画", "--ready"],
      ["pull", "demo", "--ready"],
      ["diff", "--ready"],
      ["push", "--ready"],
      ["questions", "demo", "--ready"],
      ["tasks", "demo", "--ready=yes"],
    ]) {
      const result = await run(...args);
      assert.equal(result.code, 2, args.join(" "));
      assert.equal(result.stdout, "");
    }
    assert.equal(server.requests.length, 0);
  });
});

describe("認証", () => {
  const https = "https://maat.invalid";

  it("期限切れの cloudflared はログインが必要と扱う", async () => {
    const result = await box.run(["projects", "--url", https]);
    assert.equal(result.code, 3);
    assert.match(result.stderr, /maatctl login --url https:\/\/maat\.invalid/);
    assert.match(await box.contents(), /access token -app=https:\/\/maat\.invalid/);
  });

  it("トークンを画面とファイルに出さない", async () => {
    const results = [
      await box.run(["projects", "--url", https], { FAKE_JWT: TOKEN }),
      await box.run(["pull", "demo", "--url", https], { FAKE_JWT: TOKEN }),
      await box.run(["login", "--url", https], { FAKE_JWT: TOKEN }),
    ];
    for (const result of results) {
      assert.equal(result.code, 1, result.stderr);
      assert.ok(!`${result.stdout}${result.stderr}`.includes(TOKEN));
    }
    assert.ok(!(await box.contents()).includes(TOKEN));
  });

  it("login は URL の行だけを表示する", async () => {
    const result = await box.run(["login", "--url", https]);
    assert.equal(result.code, 3);
    assert.match(result.stderr, /https:\/\/login\.invalid\/cdn-cgi\/access\/cli\?aud=1/);
    assert.ok(!result.stderr.includes("token:"));
    assert.equal(result.stdout, "");
    assert.match(await box.contents(), /access login --quiet https:\/\/maat\.invalid/);
  });

  it("cloudflared がなければインストール方法を案内する", async () => {
    for (const command of ["projects", "login"]) {
      const result = await box.run([command, "--url", https], { PATH: box.root });
      assert.equal(result.code, 1);
      assert.match(result.stderr, /brew install cloudflared/);
    }
  });

  it("http の接続先の login は認証なしで確認する", async () => {
    const result = await box.run(["login", "--url", server.url]);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /認証なし/);
  });
});
