import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Reason } from "../src/domain/agent-report.ts";
import { Change, PullRequest } from "../src/domain/delivery.ts";
import { FactoryConfig, SlotId } from "../src/domain/factory-config.ts";
import { Factory, SessionId } from "../src/domain/factory.ts";
import { FleetRecord } from "../src/domain/fleet-record.ts";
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
    regain: () => {
      fleet = Fleet.regain(fleet);
    },
    saved: () => JSON.stringify(Fleet.snapshot(fleet)),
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

describe("認証の失敗の状態", () => {
  const refused: SlotEvent = { kind: "login-required" };
  const closing = (commands: readonly Command[]) => commands.some((command) => command.kind === "close");

  it("実行中は子を停止せず、期限を過ぎても閉じず、サーバーへの要求と新しい割り当てを止める", () => {
    const factory = working();
    assert.deepEqual(names(factory.send(refused, 2)), []);
    assert.deepEqual(names(factory.admit("exec-2")), []);
    for (const minute of [3, 9]) assert.deepEqual(names(factory.send({ kind: "tick" }, minute)), ["observe-agent"]);
    factory.send({ kind: "agent-observed", observation: { kind: "alive", outputAt: at(12) } }, 12);
    assert.deepEqual(names(factory.send({ kind: "tick" }, 13)), ["observe-agent"]);
    assert.equal(JSON.parse(factory.saved()).access, "login-required");

    factory.regain();
    assert.deepEqual(names(factory.send({ kind: "tick" }, 14)), ["extend", "observe-agent"]);
    factory.send({ kind: "lease-extended", expiresAt: at(24) }, 14);
    assert.deepEqual(names(factory.send({ kind: "tick" }, 15)), ["observe-agent"]);
    assert.doesNotMatch(factory.saved(), /unverified|login-required/);
  });

  it("回復の後の延長が拒否されたら、子を停止する", () => {
    const factory = working();
    factory.send(refused, 2);
    factory.regain();
    assert.deepEqual(names(factory.send({ kind: "tick" }, 9)), ["extend", "observe-agent"]);
    assert.deepEqual(names(factory.send({ kind: "lease-refused", state: undefined }, 9)), ["stop-agent", "close"]);
  });

  it("結果の記録は期限を過ぎても保持し、回復の後に同じ記録を送る", () => {
    const factory = reviewing();
    factory.send(pulled("FAILURE"));
    assert.deepEqual(names(factory.send(refused, 1)), []);
    for (const minute of [5, 30, 90]) {
      const commands = factory.send({ kind: "tick" }, minute);
      assert.ok(!closing(commands));
      assert.deepEqual(names(commands), []);
    }
    factory.regain();
    assert.deepEqual(names(factory.send({ kind: "tick" }, 91)), ["record:send-back"]);
    assert.deepEqual(names(factory.send(recorded("awaiting-rerun"), 91)), ["close"]);
  });

  it("publish の前の確認で失敗したら、回復の後に変更の確認からやり直す", () => {
    const factory = working();
    factory.send(done);
    factory.send(refused, 1);
    assert.deepEqual(names(factory.send({ kind: "tick" }, 15)), []);
    factory.regain();
    assert.deepEqual(names(factory.send({ kind: "tick" }, 16)), ["inspect-changes"]);
  });

  it("保持している印は、保存と読み込みで失われない", () => {
    const factory = working();
    factory.send(refused, 1);
    const { slots } = must(FleetRecord.parse(factory.saved(), config.repository));
    const [slot] = slots;
    assert.ok(slot !== undefined && "base" in slot);
    assert.equal(slot.base.lease, "unverified");
  });

  it("割り当ての要求で失敗したら、枠を解放する", () => {
    const factory = supervising();
    factory.admit();
    assert.deepEqual(names(factory.send(refused)), []);
    assert.deepEqual(JSON.parse(factory.saved()).slots, []);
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

  const weekly = { question: "delivery-days", title: "運ぶ曜日", option: "weekly", label: "週1回", status: "considering" };
  const daily = { question: "delivery-days", title: "運ぶ曜日", option: "daily", label: "毎日" };
  const night = { question: "pickup-hours", title: "受け取りの時間", option: "night", label: "夜間" };
  const moved = (change: string, current: unknown) => {
    const { question, title, option, label } = night;
    return { question, title, option, label, change, current };
  };
  const renewed = (option: string, label: string, change: string, current: unknown) => {
    const { question, title } = daily;
    return { question, title, option, label, change, current };
  };
  const hours = (status: string, adopted: unknown) => ({ id: "pickup-hours", title: "受け取りの時間", status, adopted });
  const told = (role: "executor" | "reviewer", event: SlotEvent) => {
    assert.ok(event.kind === "claimed");
    return String(Prompt.of(role, event.holding, undefined, config.checks));
  };
  const stale = "ブランチの実装は、今とは異なる前提で書かれた可能性があります。";
  const avoid = "今の前提と異なる以前の選択肢だけを前提にした実装を残さないでください。";
  const same = {
    executor:
      "選択肢が同じままか、同じ選択肢に決定した論点は、実装が今の内容に合っていれば作り直す必要はありません。内容が変わっている箇所は直してください。",
    reviewer:
      "選択肢が同じままか、同じ選択肢に決定した論点は、実装が今の内容に合うかを確認してください。今の内容に合う実装を、前提の変更だけを理由に不合格にしないでください。",
  };
  const notADecision = "決定済みでない根拠の論点は、以前の選択肢も直前に採用された選択肢も決定とみなさないでください。";
  const unsettled = {
    executor: `${notADecision}この論点が決定済みでないことだけを理由に、実装を取り除く必要はありません。`,
    reviewer: `${notADecision}この論点が決定済みでないことだけを理由に、不合格にしないでください。`,
  };
  const unknown = "今の前提が不明の以前の選択肢を、決定とみなさないでください。";
  const absent = "<依頼> の「仮の選択肢」にも「根拠の論点」にもない論点では、以前の選択肢だけを前提にした実装を";
  const cases = [
    {
      name: "別の仮の選択肢に変わった",
      basis: [],
      tentative: [weekly],
      previous: renewed("daily", "毎日", "switched", { option: "weekly", label: "週1回" }),
      line: "- delivery-days 運ぶ曜日: daily 毎日 → 今の前提: 仮の選択肢は weekly 週1回 に変わりました",
      follow: "今の仮の選択肢",
      executor: "別の仮の選択肢に変わった以前の選択肢だけを前提にした実装は残さず、今の仮の選択肢に合わせて直してください。",
      reviewer: "別の仮の選択肢に変わった以前の選択肢だけを前提にした実装は、合格にしないでください。",
    },
    {
      name: "同じ仮の選択肢のままの",
      basis: [],
      tentative: [{ question: "delivery-days", title: "運ぶ曜日", option: "weekly", label: "週2回", status: "considering" }],
      previous: renewed("weekly", "週1回", "kept", { option: "weekly", label: "週2回" }),
      line: "- delivery-days 運ぶ曜日: weekly 週1回 → 今の前提: 同じ仮の選択肢のままで、今の内容は weekly 週2回 です",
      follow: "今の仮の選択肢",
      executor: same.executor,
      reviewer: same.reviewer,
    },
    {
      name: "根拠の論点で同じ選択肢に決定した",
      basis: [hours("decided", { option: "night", label: "深夜" })],
      tentative: [],
      previous: moved("settled", { option: "night", label: "深夜" }),
      line: "- pickup-hours 受け取りの時間: night 夜間 → 今の前提: 根拠の論点に移り、同じ選択肢に決定しました。今の内容は night 深夜 です",
      follow: "根拠の論点の決定",
      executor: same.executor,
      reviewer: same.reviewer,
    },
    {
      name: "根拠の論点で別の選択肢に決定した",
      basis: [hours("decided", { option: "morning", label: "午前" })],
      tentative: [],
      previous: moved("overruled", { option: "morning", label: "午前" }),
      line: "- pickup-hours 受け取りの時間: night 夜間 → 今の前提: 根拠の論点に移り、別の選択肢 morning 午前 に決定しました",
      follow: "根拠の論点の決定",
      executor: "別の選択肢に決定した以前の選択肢だけを前提にした実装は残さず、決定した選択肢に合わせて直してください。",
      reviewer: "別の選択肢に決定した以前の選択肢だけを前提にした実装は、合格にしないでください。",
    },
    {
      name: "根拠の論点に移ったが決定済みでない",
      basis: [hours("considering", null)],
      tentative: [],
      previous: moved("unsettled", null),
      line: "- pickup-hours 受け取りの時間: night 夜間 → 今の前提: 根拠の論点に移りましたが、決定済みではありません",
      follow: "",
      executor: unsettled.executor,
      reviewer: unsettled.reviewer,
    },
    {
      name: "仮の選択肢にも根拠の論点にもない",
      basis: [],
      tentative: [],
      previous: moved("dropped", null),
      line: "- pickup-hours 受け取りの時間: night 夜間 → 今の前提: 仮の選択肢にも根拠の論点にもありません",
      follow: "",
      executor: "仮の選択肢にも根拠の論点にもない以前の選択肢だけを前提にした実装は、残さないでください。",
      reviewer: "仮の選択肢にも根拠の論点にもない以前の選択肢だけを前提にした実装は、合格にしないでください。",
    },
    {
      name: "区分がない",
      basis: [],
      tentative: [],
      previous: night,
      line: "- pickup-hours 受け取りの時間: night 夜間 → 今の前提: 不明です",
      follow: "",
      executor: `${unknown}${absent}残さないでください。`,
      reviewer: `${unknown}${absent}合格にしないでください。`,
    },
  ];
  const sentences = (role: "executor" | "reviewer") => [...new Set(cases.map((found) => found[role]))];

  for (const found of cases) {
    it(`以前の仮の選択肢が${found.name}場合の、実行者と検収者への指示`, () => {
      const event = claimed("execute", found.basis, found.tentative, true, [found.previous]);
      for (const role of ["executor", "reviewer"] as const) {
        const prompt = told(role, event);
        assert.ok(prompt.includes(`以前の仮の選択肢:\n${found.line}\n\n`), prompt);
        assert.deepEqual(
          sentences(role).filter((sentence) => prompt.includes(`- ${sentence}\n`)),
          [found[role]],
        );
        assert.equal(prompt.includes("今の仮の選択肢"), found.tentative.length > 0);
        assert.doesNotMatch(prompt, /削除された仮の選択肢/);
      }
      const executing = found.follow === "" ? "" : `${found.follow}に従っていない箇所は直してください。`;
      const reviewing = found.follow === "" ? "" : `${found.follow}に従っていない実装は合格にしないでください。`;
      assert.ok(told("executor", event).includes(`- ${stale}${executing}\n`));
      assert.ok(told("executor", event).includes(avoid));
      assert.ok(told("reviewer", event).includes(`- ${stale}${reviewing}\n`));
    });
  }

  it("同じ選択肢の区分が両方あっても、同じ指示を1回だけ出す", () => {
    const both = [cases[1]?.previous, cases[2]?.previous];
    const event = claimed("execute", [hours("decided", { option: "night", label: "深夜" })], [weekly], true, both);
    for (const role of ["executor", "reviewer"] as const) {
      assert.equal(told(role, event).split(same[role]).length, 2);
    }
  });

  it("決定済みの根拠の論点がなければ、根拠の論点の決定に従うことを求めない", () => {
    const grounds = [hours("needs-review", { option: "morning", label: "午前" })];
    const alone = claimed("execute", grounds, [], true, [moved("unsettled", null)]);
    const chosen = claimed("execute", grounds, [weekly], true, [moved("unsettled", null)]);
    for (const role of ["executor", "reviewer"] as const) {
      assert.ok(told(role, alone).includes(`- ${stale}\n`));
      assert.doesNotMatch(told(role, alone), /根拠の論点の決定に従っていない/);
      assert.doesNotMatch(told(role, chosen), /根拠の論点の決定に従っていない/);
      assert.match(told(role, chosen), /今の仮の選択肢に従っていない/);
    }
    assert.doesNotMatch(told("reviewer", alone), /変更が根拠の論点の決定に合うこと/);
    assert.match(told("reviewer", alone), /基準は2つです/);
    assert.doesNotMatch(told("reviewer", chosen), /変更が根拠の論点の決定に合うこと/);
    assert.match(told("reviewer", chosen), /基準は3つです/);
    const settled = claimed("execute", grounds.concat([hours("decided", { option: "night", label: "夜間" })]));
    assert.match(told("reviewer", settled), /基準は3つです。[^\n]*変更が根拠の論点の決定に合うこと/);
  });

  it("決定済みでない根拠の論点の行は、直前に採用された選択肢として示す", () => {
    const line =
      "- pickup-hours [needs-review] 受け取りの時間: 直前に採用された選択肢は morning 午前（決定済みではありません）\n";
    const event = claimed("execute", [hours("needs-review", { option: "morning", label: "午前" })]);
    for (const role of ["executor", "reviewer"] as const) {
      assert.ok(told(role, event).includes(line));
      assert.doesNotMatch(told(role, event), /: 採用された選択肢は/);
    }
  });

  it("根拠の論点の行に、採用された選択肢がある場合だけ選択肢を示す", () => {
    const decided = claimed("execute", [hours("decided", { option: "morning", label: "午前" })]);
    const open = claimed("execute", [hours("considering", null)]);
    for (const role of ["executor", "reviewer"] as const) {
      assert.ok(told(role, decided).includes("- pickup-hours [decided] 受け取りの時間: 採用された選択肢は morning 午前\n"));
      assert.ok(told(role, open).includes("- pickup-hours [considering] 受け取りの時間\n"));
      assert.doesNotMatch(told(role, open), /採用された選択肢/);
    }
  });

  it("仮の選択肢が追加されただけでも、追加された前提に合わせる指示を出す", () => {
    const event = claimed("execute", [], [weekly], true, []);
    assert.ok(told("executor", event).includes(`- ${stale}今の仮の選択肢に従っていない箇所は直してください。\n`));
    assert.ok(told("reviewer", event).includes(`- ${stale}今の仮の選択肢に従っていない実装は合格にしないでください。\n`));
    for (const role of ["executor", "reviewer"] as const) assert.doesNotMatch(told(role, event), /以前の仮の選択肢/);
    for (const unchanged of [false, undefined]) {
      for (const role of ["executor", "reviewer"] as const) {
        const prompt = told(role, claimed("execute", [], [weekly], unchanged));
        assert.ok(!prompt.includes(stale));
        assert.doesNotMatch(prompt, /以前の仮の選択肢/);
      }
    }
  });

  it("保存した記録は、区分と採用された選択肢の有無にかかわらず同じ内容で読める", () => {
    const grounds = [hours("decided", { option: "morning", label: "午前" })];
    const events = [
      claimed("execute", [{ id: "pickup-hours", title: "受け取りの時間", status: "decided" }], undefined, true, [night]),
      claimed("execute", grounds, [weekly], true, cases.slice(0, 6).map((found) => found.previous)),
    ];
    for (const event of events) {
      assert.ok(event.kind === "claimed");
      const factory = supervising();
      factory.admit();
      factory.send(event);
      const saved = factory.saved();
      const read = must(FleetRecord.parse(saved, config.repository));
      assert.equal(JSON.stringify(read), saved);
      const [slot] = read.slots;
      assert.ok(slot !== undefined && "base" in slot);
      assert.equal(told("executor", { kind: "claimed", holding: slot.base.holding }), told("executor", event));
    }
    const old = supervising();
    old.admit();
    old.send(events[0] ?? started);
    assert.doesNotMatch(old.saved(), /"change"|"current"|"adopted"/);
  });
});
