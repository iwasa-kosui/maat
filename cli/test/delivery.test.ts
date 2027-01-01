import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Change, CommitSha, Delivery, FactoryBranch, PullRequest, Repository } from "../src/domain/delivery.ts";

function must<T>(result: Readonly<{ ok: true; value: T }> | Readonly<{ ok: false }>): T {
  assert.ok(result.ok);
  return result.value;
}

const repository = must(Repository.parse("https://github.com/example/library"));
const branch = must(FactoryBranch.parse("factory/choose-delivery-days-1"));
const HEAD = "0123456789abcdef0123456789abcdef01234567";
const OTHER = "89abcdef0123456789abcdef0123456789abcdef";
const accepted = must(CommitSha.parse(HEAD));
const success = { status: "COMPLETED", conclusion: "SUCCESS" };

const merge = (state: string, base: string, head: string, checks: readonly unknown[]) => {
  const pull = must(
    PullRequest.parse(
      JSON.stringify({
        url: "https://github.com/example/library/pull/1",
        number: 1,
        state,
        baseRefName: base,
        headRefName: "factory/choose-delivery-days-1",
        headRefOid: head,
        isCrossRepository: false,
        mergeable: "MERGEABLE",
        statusCheckRollup: checks,
      }),
    ),
  );
  const judged = Delivery.merge(repository, branch, pull, accepted);
  return judged.ok ? "allowed" : judged.error;
};

describe("配送の条件", () => {
  it("main への push を拒否する", () => {
    for (const name of ["main", "refs/heads/main", "factory/../main", "+factory/task"]) {
      assert.ok(!FactoryBranch.parse(name).ok, name);
    }
  });

  it("条件を満たさない merge を拒否する", () => {
    assert.equal(merge("OPEN", "main", HEAD, [success]), "allowed");
    assert.equal(merge("CLOSED", "main", HEAD, [success]), "closed");
    assert.equal(merge("OPEN", "release", HEAD, [success]), "foreign");
    assert.equal(merge("OPEN", "main", OTHER, [success]), "head-changed");
    assert.equal(merge("OPEN", "main", HEAD, []), "missing");
    assert.equal(merge("OPEN", "main", HEAD, [success, { status: "COMPLETED", conclusion: "FAILURE" }]), "failed");
  });

  it("CI の定義やエージェントの設定を含む push を拒否する", () => {
    for (const path of [".github/workflows/test.yml", ".claude/settings.json", "docs/CLAUDE.md", ".mcp.json", ".gitmodules"]) {
      const changed = [must(Change.parse({ path: "docs/delivery.md", added: "" })), must(Change.parse({ path, added: "" }))];
      const pushed = Delivery.push(repository, branch, changed);
      assert.deepEqual(!pushed.ok && pushed.error, { reason: "forbidden-path", path });
    }
  });
});
