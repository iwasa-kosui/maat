import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Reason } from "../src/domain/agent-report.ts";
import { Change, PullRequest } from "../src/domain/delivery.ts";
import { FactoryConfig, SlotId } from "../src/domain/factory-config.ts";
import { Factory, SessionId } from "../src/domain/factory.ts";
import { Instant } from "../src/domain/instant.ts";
import { Prompt } from "../src/domain/instructions.ts";
import { Flag, Text } from "../src/domain/json.ts";
import { AgentProcess, Fleet, type Command, type FleetDecision, type SlotEvent } from "../src/domain/supervisor.ts";

function must<T>(result: Readonly<{ ok: true; value: T }> | Readonly<{ ok: false }>): T {
  assert.ok(result.ok);
  return result.value;
}

const REPOSITORY = "https://github.com/iwasa-kosui/maat-factory-sandbox";
const PULL = `${REPOSITORY}/pull/1`;
const TASK = "choose-delivery-days";
const BRANCH = `factory/${TASK}-1`;
const HEAD = "0123456789abcdef0123456789abcdef01234567";
const START = Date.UTC(2027, 0, 2, 3, 0);

const agentModel = { model: "claude-sonnet-5-6", effort: "medium" };
const config = must(
  FactoryConfig.parse(
    JSON.stringify({
      url: "http://127.0.0.1:8787",
      project: "library",
      repository: REPOSITORY,
      maxParallel: 2,
      checks: ["node --test"],
      claude: "/opt/claude/bin/claude",
      executor: agentModel,
      reviewer: agentModel,
    }),
    "library",
  ),
);
const [FIRST, SECOND] = SlotId.within(config.maxParallel);

const at = (minutes: number) => must(Instant.parse(START + minutes * 60_000));
const text = (value: string) => must(Text.parse(value));

const claimed = (
  role: "execute" | "review",
  basis: readonly unknown[] = [],
  tentative: readonly unknown[] | undefined = undefined,
  revised: boolean | undefined = undefined,
  previous: readonly unknown[] | undefined = undefined,
): SlotEvent => {
  const holding = {
    task: TASK,
    name: "分館へ予約の本を運ぶ曜日を決める",
    description: "",
    role,
    occupancy: { id: "occupancy-1", expires_at: at(10) },
    repository: REPOSITORY,
    branch: role === "execute" ? "" : BRANCH,
    pull_request: role === "execute" ? "" : PULL,
    verification: "",
    head: "",
    returned_reason: "",
    failed_reason: "",
    setback: "",
    basis,
    tentative,
    revised,
    previous,
  };
  const found = must(Factory.claimed(JSON.stringify({ holding }))).value;
  assert.ok(found);
  return { kind: "claimed", holding: found };
};

const agent = must(AgentProcess.parse({ pid: 100, startedAt: at(0) }));
const started: SlotEvent = { kind: "agent-started", agent };
const exited = (output: unknown, subtype = "success"): SlotEvent => {
  const stream = JSON.stringify({ type: "result", subtype, is_error: subtype !== "success", structured_output: output });
  return { kind: "agent-observed", observation: { kind: "exited", stream: text(stream) } };
};
const done = exited({ outcome: "done", summary: "曜日の案を書いた", verification: "node --test が成功した" });
const passed = exited({ verdict: "pass", reason: "内容が合う" });
const recorded = (state: string): SlotEvent => ({ kind: "recorded", state: text(state) });

const pulled = (conclusion: string, status = "COMPLETED"): SlotEvent => ({
  kind: "pull-request-observed",
  pull: must(
    PullRequest.parse(
      JSON.stringify({
        url: PULL,
        number: 1,
        state: "OPEN",
        baseRefName: "main",
        headRefName: BRANCH,
        headRefOid: HEAD,
        isCrossRepository: false,
        mergeable: "MERGEABLE",
        statusCheckRollup: [{ status, conclusion }],
      }),
    ),
  ),
});

const names = (commands: readonly Command[]) =>
  commands.map((command) => (command.kind === "record" ? `record:${command.outcome.kind}` : command.kind));

function supervising() {
  let fleet = Fleet.start(config);
  const apply = (decision: FleetDecision) => {
    fleet = decision.next;
    return decision.commands;
  };
  return {
    admit: (session = "exec-1") => apply(Fleet.admit(fleet, must(SessionId.parse(session)), at(0))),
    send: (event: SlotEvent, minute = 0, slot = FIRST) => {
      assert.ok(slot);
      return apply(Fleet.step(fleet, slot, event, at(minute)));
    },
    halt: () => {
      fleet = Fleet.halt(fleet, must(Flag.parse(true)));
    },
  };
}

function working() {
  const factory = supervising();
  factory.admit();
  factory.send(claimed("execute"));
  factory.send({ kind: "prepared" });
  factory.send(started);
  return factory;
}

function reviewing() {
  const factory = supervising();
  factory.admit("review-1");
  factory.send(claimed("review"));
  factory.send({ kind: "prepared" });
  return factory;
}

describe("監督の一連", () => {
  it("実行者は割り当てから結果の記録までを順に要求する", () => {
    const factory = supervising();
    assert.deepEqual(names(factory.admit()), ["claim"]);
    assert.deepEqual(names(factory.send(claimed("execute"))), ["prepare"]);
    assert.deepEqual(names(factory.send({ kind: "prepared" })), ["start-agent"]);
    assert.deepEqual(names(factory.send(started)), []);
    assert.deepEqual(names(factory.send(done)), ["inspect-changes"]);
    const change = must(Change.parse({ path: "docs/delivery.md", added: "火曜と金曜" }));
    const [confirm, publish] = factory.send({ kind: "changes-inspected", changes: [change] });
    assert.equal(confirm?.kind, "confirm-lease");
    assert.ok(publish?.kind === "publish");
    assert.equal(publish.push.refspec, `HEAD:refs/heads/${BRANCH}`);
    assert.deepEqual(names(factory.send({ kind: "published", pullRequest: text(PULL) })), ["record:branch", "record:submit"]);
    assert.deepEqual(names(factory.send(recorded("awaiting-review"))), ["close"]);
    assert.deepEqual(names(factory.send({ kind: "closed" })), []);
    assert.deepEqual(names(factory.admit("exec-2")), ["claim"]);
  });

  it("ブランチか結果の記録のやり直しは、結果の記録だけを送る", () => {
    const factory = working();
    factory.send(done);
    const change = must(Change.parse({ path: "docs/delivery.md", added: "火曜と金曜" }));
    factory.send({ kind: "changes-inspected", changes: [change] });
    factory.send({ kind: "published", pullRequest: text(PULL) });
    assert.deepEqual(names(factory.send({ kind: "unreachable", command: "record" })), ["record:submit"]);
    assert.deepEqual(names(factory.send({ kind: "restarted", observation: undefined }, 1)), ["record:submit"]);
  });

  it("検収者は CI を待ち、合格を記録してから merge して完了する", () => {
    const factory = supervising();
    factory.admit("review-1");
    factory.send(claimed("review"));
    assert.deepEqual(names(factory.send({ kind: "prepared" })), ["observe-pull-request"]);
    assert.deepEqual(names(factory.send(pulled("", "IN_PROGRESS"))), []);
    assert.deepEqual(names(factory.send(pulled("SUCCESS"))), ["start-agent"]);
    factory.send(started);
    assert.deepEqual(names(factory.send(passed)), ["record:accept"]);
    assert.deepEqual(names(factory.send(recorded("merging"))), ["observe-pull-request"]);
    const [confirm, merge] = factory.send(pulled("SUCCESS"));
    assert.equal(confirm?.kind, "confirm-lease");
    assert.ok(merge?.kind === "merge");
    assert.deepEqual({ repository: merge.merge.repository, number: merge.merge.number, head: merge.merge.head }, {
      repository: "iwasa-kosui/maat-factory-sandbox",
      number: 1,
      head: HEAD,
    });
    assert.deepEqual(names(factory.send({ kind: "merged" })), ["record:complete"]);
    assert.deepEqual(names(factory.send(recorded("done"))), ["close"]);
  });

  it("push か PR の作成の失敗は、30秒以上空けて期限まで再試行する", () => {
    const factory = working();
    factory.send(done);
    for (const minute of [1, 2, 3, 4]) {
      assert.deepEqual(names(factory.send({ kind: "unreachable", command: "publish" }, minute)), []);
      assert.ok(!names(factory.send({ kind: "tick" }, minute + 0.4)).includes("inspect-changes"));
      assert.ok(names(factory.send({ kind: "tick" }, minute + 0.5)).includes("inspect-changes"));
    }
    assert.deepEqual(names(factory.send({ kind: "tick" }, 10)), ["close"]);
  });

  it("merge の失敗は5回まで再試行し、超えたら失敗を記録する", () => {
    const factory = reviewing();
    factory.send(pulled("SUCCESS"));
    factory.send(started);
    factory.send(passed);
    factory.send(recorded("merging"));
    const observed = pulled("SUCCESS");
    assert.ok(observed.kind === "pull-request-observed");
    const rejected: SlotEvent = { kind: "merge-rejected", pull: observed.pull, reason: Reason.of("Base branch was modified") };
    for (let attempt = 0; attempt < 5; attempt += 1) {
      assert.deepEqual(names(factory.send(observed)), ["confirm-lease", "merge"]);
      assert.deepEqual(names(factory.send(rejected)), []);
    }
    assert.deepEqual(names(factory.send(observed)), ["confirm-lease", "merge"]);
    assert.deepEqual(names(factory.send(rejected)), ["record:merge-failed"]);
  });

  it("合格の記録の応答が人の対応待ちなら merge せずに終了する", () => {
    const factory = reviewing();
    factory.send(pulled("SUCCESS"));
    factory.send(started);
    factory.send(passed);
    const commands = factory.send(recorded("human-waiting"));
    assert.deepEqual(commands.map((command) => [command.kind, command.kind === "close" && command.keep]), [["close", "keep"]]);
    assert.deepEqual(names(factory.send(pulled("SUCCESS"))), []);
  });

  it("CI が失敗したら検収者を起動せずに差し戻す", () => {
    const factory = reviewing();
    assert.deepEqual(names(factory.send(pulled("FAILURE"))), ["record:send-back"]);
  });
});

describe("割り当ての要求", () => {
  it("並列数の2を超えて要求しない", () => {
    const factory = supervising();
    assert.deepEqual(names(factory.admit("exec-1")), ["claim"]);
    factory.send(claimed("execute"));
    assert.deepEqual(names(factory.admit("exec-2")), ["claim"]);
    factory.send(claimed("execute"), 0, SECOND);
    assert.deepEqual(names(factory.admit("exec-3")), []);
  });

  it("全体の停止中は要求しない", () => {
    const factory = supervising();
    factory.halt();
    assert.deepEqual(names(factory.admit()), []);
  });
});

describe("実行中の監視", () => {
  it("2分ごとに期限を延長する", () => {
    const factory = working();
    assert.deepEqual(names(factory.send({ kind: "tick" }, 1)), ["observe-agent"]);
    assert.deepEqual(names(factory.send({ kind: "tick" }, 2)), ["extend", "observe-agent"]);
    factory.send({ kind: "lease-extended", expiresAt: at(12) }, 2);
    assert.deepEqual(names(factory.send({ kind: "tick" }, 3)), ["observe-agent"]);
    assert.deepEqual(names(factory.send({ kind: "tick" }, 4)), ["extend", "observe-agent"]);
  });

  it("延長が拒否されたら子を停止する", () => {
    const factory = working();
    assert.deepEqual(names(factory.send({ kind: "lease-refused", state: undefined }, 2)), ["stop-agent", "close"]);
  });

  it("実行の一覧で占有が一致しなければ、すぐに延長を送る", () => {
    const factory = working();
    const listed = (task: string, id: string | null): SlotEvent => {
      const occupancy = { id, role: "executor", session: "exec-1", environment: "local", expires_at: at(10), lease: "held" };
      const run = {
        task,
        name: "n",
        planned: true,
        run: "run-1",
        state: "running",
        cause: "",
        reason: "",
        attempts: 0,
        repository: REPOSITORY,
        branch: "",
        pull_request: "",
        occupancy: id === null ? null : occupancy,
      };
      const body = JSON.stringify({ halted: false, runs: [run] });
      return { kind: "runs-observed", runs: must(Factory.runs(body)).value };
    };
    assert.deepEqual(names(factory.send(listed(TASK, "occupancy-1"), 1)), []);
    for (const doubted of [listed(TASK, null), listed(TASK, "occupancy-2"), listed("another-task", "occupancy-1")]) {
      assert.deepEqual(names(factory.send(doubted, 1)), ["extend"]);
    }
  });

  it("60分で時間の超過を記録する", () => {
    const factory = working();
    factory.send({ kind: "lease-extended", expiresAt: at(60) }, 55);
    factory.send({ kind: "agent-observed", observation: { kind: "alive", outputAt: at(58) } }, 58);
    assert.ok(!names(factory.send({ kind: "tick" }, 59)).includes("record:time-out"));
    assert.deepEqual(names(factory.send({ kind: "tick" }, 60)), ["stop-agent", "record:time-out"]);
  });

  it("異常終了は失敗を記録する", () => {
    const factory = working();
    assert.deepEqual(names(factory.send(exited(undefined, "error_during_execution"))), ["record:fail"]);
  });

  it("権限が足りなければ人の対応待ちを要求する", () => {
    const factory = working();
    const blocked = { outcome: "needs-permission", summary: "依存を追加できない", needed_operation: "npm install" };
    assert.deepEqual(names(factory.send(exited(blocked))), ["record:need-person"]);
  });

  it("再起動の後は生存中の子を引き継ぎ、いなければ起動し直す", () => {
    const factory = working();
    const alive: SlotEvent = { kind: "restarted", observation: { kind: "alive", outputAt: at(1) } };
    assert.deepEqual(names(factory.send(alive, 1)), []);
    assert.deepEqual(names(factory.send({ kind: "restarted", observation: undefined }, 1)), ["start-agent"]);
  });
});

describe("指示文", () => {
  it("根拠の論点の有無で、基準と実行者への指示を分ける", () => {
    const prompt = (role: "executor" | "reviewer", basis: readonly unknown[]) => {
      const event = claimed("execute", basis);
      assert.ok(event.kind === "claimed");
      return String(Prompt.of(role, event.holding, undefined, config.checks));
    };
    const grounds = [{ id: "delivery-days", title: "運ぶ曜日", status: "decided" }];
    const absent = /この依頼には根拠の論点がありません/;
    for (const role of ["executor", "reviewer"] as const) {
      assert.match(prompt(role, []), absent);
      assert.doesNotMatch(prompt(role, grounds), absent);
    }
    assert.match(prompt("reviewer", []), /基準は2つです/);
    assert.match(prompt("reviewer", grounds), /基準は3つです/);
  });

  it("仮の選択肢があれば、従うことを実行者と検収者に指示する", () => {
    const prompt = (role: "executor" | "reviewer", basis: readonly unknown[]) => {
      const chosen = { question: "delivery-days", title: "運ぶ曜日", option: "weekly", label: "週1回", status: "considering" };
      const event = claimed("execute", basis, [chosen]);
      assert.ok(event.kind === "claimed");
      return String(Prompt.of(role, event.holding, undefined, config.checks));
    };
    const grounds = [{ id: "pickup-hours", title: "受け取りの時間", status: "decided" }];
    const listed = /仮の選択肢:\n- delivery-days \[considering\] 運ぶ曜日: weekly 週1回/;
    for (const basis of [[], grounds]) {
      assert.match(prompt("executor", basis), listed);
      assert.match(prompt("executor", basis), /仮の選択肢に従って実装し、別の選択肢に変えないでください/);
      assert.match(prompt("executor", basis), /summary に、仮の前提にした論点と選択肢を書いてください/);
      assert.match(prompt("reviewer", basis), listed);
      assert.match(prompt("reviewer", basis), /変更が仮の選択肢に従っていること/);
    }
    assert.match(prompt("executor", []), /仮の選択肢がある論点は自分で決めずに/);
    assert.doesNotMatch(prompt("executor", grounds), /仮の選択肢がある論点は自分で決めずに/);
    assert.match(prompt("reviewer", []), /基準は3つです/);
    assert.match(prompt("reviewer", grounds), /基準は4つです/);
  });

  it("ブランチの実装が以前の仮の選択肢に従っていれば、実行者と検収者に以前の組を伝える", () => {
    const chosen = { question: "delivery-days", title: "運ぶ曜日", option: "weekly", label: "週1回", status: "considering" };
    const former = { question: "delivery-days", title: "運ぶ曜日", option: "daily", label: "毎日" };
    const prompt = (role: "executor" | "reviewer", tentative: readonly unknown[], revised: boolean | undefined) => {
      const event = claimed("execute", [], tentative, revised, revised ? [former] : undefined);
      assert.ok(event.kind === "claimed");
      return String(Prompt.of(role, event.holding, undefined, config.checks));
    };
    const stale = /今の仮の選択肢と異なる前提で書かれた可能性があります/;
    const listed = /以前の仮の選択肢:\n- delivery-days 運ぶ曜日: daily 毎日/;
    const removed = /削除された仮の選択肢:\n- delivery-days 運ぶ曜日: daily 毎日/;
    for (const role of ["executor", "reviewer"] as const) {
      assert.match(prompt(role, [chosen], true), stale);
      assert.match(prompt(role, [chosen], true), listed);
      assert.doesNotMatch(prompt(role, [chosen], true), removed);
      assert.match(prompt(role, [], true), removed);
      assert.match(prompt(role, [], true), listed);
      for (const unchanged of [false, undefined]) {
        assert.doesNotMatch(prompt(role, [chosen], unchanged), stale);
        assert.doesNotMatch(prompt(role, [chosen], unchanged), /以前の仮の選択肢/);
      }
    }
    assert.match(prompt("executor", [chosen], true), /今の仮の選択肢に合わせて実装を直してください/);
    assert.match(prompt("executor", [], true), /その選択肢だけを前提にした実装を残さないでください/);
    assert.match(prompt("reviewer", [chosen], true), /今の仮の選択肢に従っていない実装は不合格にしてください/);
    assert.match(prompt("reviewer", [], true), /その選択肢だけを前提にした実装は合格にしないでください/);
  });

  it("仮の選択肢の一部だけが削除されていれば、削除された論点だけを挙げる", () => {
    const chosen = { question: "delivery-days", title: "運ぶ曜日", option: "weekly", label: "週1回", status: "considering" };
    const changed = { question: "delivery-days", title: "運ぶ曜日", option: "daily", label: "毎日" };
    const dropped = { question: "pickup-hours", title: "受け取りの時間", option: "night", label: "夜間" };
    const prompt = (role: "executor" | "reviewer") => {
      const event = claimed("execute", [], [chosen], true, [changed, dropped]);
      assert.ok(event.kind === "claimed");
      return String(Prompt.of(role, event.holding, undefined, config.checks));
    };
    for (const role of ["executor", "reviewer"] as const) {
      assert.match(prompt(role), /削除された仮の選択肢:\n- pickup-hours 受け取りの時間: night 夜間\n\n/);
    }
    assert.match(prompt("executor"), /その選択肢だけを前提にした実装を残さないでください/);
    assert.match(prompt("reviewer"), /その選択肢だけを前提にした実装は合格にしないでください/);
  });

  it("根拠の論点に移した論点は、削除された仮の選択肢に挙げない", () => {
    const chosen = { question: "delivery-days", title: "運ぶ曜日", option: "weekly", label: "週1回", status: "considering" };
    const moved = { question: "pickup-hours", title: "受け取りの時間", option: "night", label: "夜間" };
    const grounds = [{ id: "pickup-hours", title: "受け取りの時間", status: "decided" }];
    const prompt = (role: "executor" | "reviewer") => {
      const event = claimed("execute", grounds, [chosen], true, [moved]);
      assert.ok(event.kind === "claimed");
      return String(Prompt.of(role, event.holding, undefined, config.checks));
    };
    for (const role of ["executor", "reviewer"] as const) {
      assert.match(prompt(role), /以前の仮の選択肢:\n- pickup-hours 受け取りの時間: night 夜間/);
      assert.doesNotMatch(prompt(role), /削除された仮の選択肢/);
    }
  });
});
