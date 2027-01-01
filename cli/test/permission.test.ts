import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FactoryConfig } from "../src/domain/factory-config.ts";
import { Permission, Workspace } from "../src/domain/permission.ts";

function must<T>(result: Readonly<{ ok: true; value: T }> | Readonly<{ ok: false }>): T {
  assert.ok(result.ok);
  return result.value;
}

const agentModel = { model: "claude-sonnet-5-6", effort: "medium" };
const parse = (url: unknown, project: string, repository: unknown, maxParallel: number) =>
  FactoryConfig.parse(
    JSON.stringify({
      url,
      project,
      repository,
      maxParallel,
      checks: ["node --test"],
      claude: "/opt/claude/bin/claude",
      executor: agentModel,
      reviewer: agentModel,
    }),
    "library",
  );
const LOCAL = "http://127.0.0.1:8787";
const REPOSITORY = "https://github.com/iwasa-kosui/maat-factory-sandbox";

describe("監督の設定", () => {
  it("承認の範囲の外の設定を拒否する", () => {
    assert.ok(parse(LOCAL, "library", REPOSITORY, 2).ok);
    const rejected = [
      parse("https://maat.invalid", "library", REPOSITORY, 2),
      parse(LOCAL, "demo", REPOSITORY, 2),
      parse(LOCAL, "library", REPOSITORY, 3),
      parse(LOCAL, "library", [REPOSITORY, "https://github.com/example/other"], 2),
      parse(LOCAL, "library", "https://github.com/example/other", 2),
    ];
    assert.deepEqual(
      rejected.map((result) => !result.ok && result.error),
      ["remote-target", "project", "parallel", "malformed", "repository"],
    );
  });
});

describe("役割ごとの権限の設定", () => {
  const { checks } = must(parse(LOCAL, "library", REPOSITORY, 2));
  const workspace = must(
    Workspace.parse({ tree: "/work/runs/1/tree", run: "/work/runs/1", runtime: "/opt/node" }),
  );

  it("検証のコマンドは引数なしだけを許可する", () => {
    const { allow } = Permission.settings("executor", workspace, checks).permissions;
    assert.deepEqual(allow.filter((rule) => rule.startsWith("Bash")), ["Bash(node --test)"]);
  });

  it("テストから子プロセスを起動できず、検収者は書き込めない NODE_OPTIONS を作る", () => {
    const tree = "/work/runs/1/tree";
    const executor = `--permission --allow-fs-read=${tree} --allow-fs-write=${tree} --test-isolation=none`;
    assert.equal(String(Permission.nodeOptions("executor", workspace)), executor);
    assert.equal(
      String(Permission.nodeOptions("reviewer", workspace)),
      `--permission --allow-fs-read=${tree} --test-isolation=none`,
    );
  });

  it("空白を含むパスは作業場所にできない", () => {
    assert.ok(!Workspace.parse({ tree: "/work dir/tree", run: "/work dir", runtime: "/opt/node" }).ok);
  });

  it("検収者には編集を許可しない", () => {
    const executor = Permission.settings("executor", workspace, checks).permissions;
    const reviewer = Permission.settings("reviewer", workspace, checks).permissions;
    const editing = (rules: readonly string[]) => rules.filter((rule) => /^(Edit|Write)/.test(rule));
    assert.deepEqual(editing(executor.allow), ["Edit(//work/runs/1/tree/**)"]);
    assert.deepEqual(editing(reviewer.allow), []);
    assert.ok(reviewer.deny.some((rule) => rule === "Edit"));
    assert.ok(reviewer.deny.some((rule) => rule === "Write"));
  });
});
