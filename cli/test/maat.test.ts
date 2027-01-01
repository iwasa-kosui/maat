import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createApi } from "../src/adapter/http.ts";
import { createMaat } from "../src/adapter/maat.ts";
import { Reason } from "../src/domain/agent-report.ts";
import { CommitSha, FactoryBranch, PullRequestUrl, Repository } from "../src/domain/delivery.ts";
import { OccupancyId, TaskId } from "../src/domain/factory.ts";
import { ProjectId } from "../src/domain/project-id.ts";
import type { Outcome } from "../src/domain/supervisor.ts";
import { Target } from "../src/domain/target.ts";

function must<T>(result: Readonly<{ ok: true; value: T }> | Readonly<{ ok: false }>): T {
  assert.ok(result.ok);
  return result.value;
}

const REPOSITORY = "https://github.com/iwasa-kosui/maat-factory-sandbox";
const PULL = `${REPOSITORY}/pull/1`;
const HEAD = "0123456789abcdef0123456789abcdef01234567";
const branch = must(FactoryBranch.parse("factory/choose-delivery-days-1"));
const pullRequest = must(PullRequestUrl.within(must(Repository.parse(REPOSITORY)), PULL));
const head = must(CommitSha.parse(HEAD));
const reason = Reason.of("曜日が決まらない");
const held = { task: "choose-delivery-days", occupancy: "occupancy-1" };

const CASES: Readonly<Record<Outcome["kind"], readonly [Outcome, Readonly<Record<string, string>>]>> = {
  branch: [{ kind: "branch", branch, pullRequest }, { branch, pull_request: PULL }],
  submit: [
    { kind: "submit", branch, pullRequest, verification: reason },
    { branch, pull_request: PULL, verification: reason },
  ],
  accept: [{ kind: "accept", head, checks: "missing" }, { head: HEAD, checks: "missing" }],
  complete: [{ kind: "complete", merged: head }, { merged: HEAD }],
  "head-change": [{ kind: "head-change", head }, { head: HEAD }],
  "time-out": [{ kind: "time-out" }, {}],
  "send-back": [{ kind: "send-back", reason }, { reason }],
  fail: [{ kind: "fail", reason }, { reason }],
  "need-person": [{ kind: "need-person", reason }, { reason }],
  "merge-failed": [{ kind: "merge-failed", reason }, { reason }],
  conflict: [{ kind: "conflict", reason }, { reason }],
};

const run = {
  task: held.task,
  name: "分館へ予約の本を運ぶ曜日を決める",
  planned: true,
  run: "run-1",
  state: "running",
  cause: "",
  reason: "",
  attempts: 0,
  repository: REPOSITORY,
  branch: "",
  pull_request: "",
  occupancy: null,
};

describe("監督プロセスの maat への記録", () => {
  it("全ての記録を、操作ごとの経路と本文で送る", async () => {
    const sent: unknown[] = [];
    const api = createApi({
      target: must(Target.parse("http://127.0.0.1:8787")),
      fetch: async (input, init) => {
        sent.push([new URL(String(input)).pathname, JSON.parse(String(init?.body))]);
        return new Response(JSON.stringify({ run }), { status: 200, headers: { "Content-Type": "application/json" } });
      },
      token: () => Promise.reject(new Error("unused")),
      timeoutMs: 1_000,
    });
    const maat = createMaat(api, must(ProjectId.parse("library")));
    const task = must(TaskId.parse(held.task));
    const occupancy = must(OccupancyId.parse(held.occupancy));

    const expected: unknown[] = [];
    for (const [outcome, fields] of Object.values(CASES)) {
      const recorded = await maat.record(task, occupancy, outcome);
      assert.ok(recorded.ok);
      const body = Object.fromEntries(Object.entries(held).concat(Object.entries(fields)));
      expected.push([`/p/library/api/factory/${outcome.kind}`, body]);
    }

    assert.deepEqual(sent, expected);
    assert.deepEqual(Object.values(CASES).map(([outcome]) => outcome.kind), Object.keys(CASES));
  });

  it("409 の競合は再試行し、422 は拒否にする", async () => {
    const answers = [
      [409, { error: "版が違います", code: "conflict" }],
      [422, { error: "占有は終了しています", code: "refused" }],
    ] as const;
    let next = 0;
    const api = createApi({
      target: must(Target.parse("http://127.0.0.1:8787")),
      fetch: async () => {
        const [status, body] = answers[next++] ?? answers[0];
        return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
      },
      token: () => Promise.reject(new Error("unused")),
      timeoutMs: 1_000,
    });
    const maat = createMaat(api, must(ProjectId.parse("library")));
    const causes: unknown[] = [];
    for (let count = 0; count < answers.length; count += 1) {
      const recorded = await maat.record(must(TaskId.parse(held.task)), must(OccupancyId.parse(held.occupancy)), CASES.fail[0]);
      assert.ok(!recorded.ok);
      causes.push(recorded.error.cause);
    }
    assert.deepEqual(causes, ["unreachable", "refused"]);
  });
});
