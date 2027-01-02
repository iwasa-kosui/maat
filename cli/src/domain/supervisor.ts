import { AgentExit, Reason, type AgentRole } from "./agent-report.ts";
import type { Brand } from "./brand.ts";
import {
  CommitSha,
  Delivery,
  FactoryBranch,
  PullRequestText,
  PullRequestUrl,
  Repository,
  type Change,
  type Merge,
  type PullRequest,
  type Push,
} from "./delivery.ts";
import { SlotId, type FactoryConfig, type Parallel } from "./factory-config.ts";
import { FleetRecord } from "./fleet-record.ts";
import type { AssignmentKind, Holding, OccupancyId, RunList, SessionId, TaskId } from "./factory.ts";
import { Instant, Span } from "./instant.ts";
import { Natural, type Flag, type Malformed, type Text } from "./json.ts";
import { Result } from "./result.ts";

export type Pid = Brand<number, "Pid">;
export type AgentProcess = Brand<Readonly<{ pid: Pid; startedAt: Instant }>, "AgentProcess">;
export type KeepTree = Brand<"remove" | "keep" | "keep-week", "KeepTree">;
export type MergeRefusals = Brand<number, "MergeRefusals">;
export type Pause = Brand<
  Readonly<{ kind: "none" } | { kind: "until"; until: Instant } | { kind: "manual" }>,
  "Pause"
>;
export type Claimed = Brand<
  Readonly<{
    slot: SlotId;
    session: SessionId;
    task: TaskId;
    role: AssignmentKind;
    occupancy: OccupancyId;
    expiresAt: Instant;
    deadline: Instant;
    renewAt: Instant;
    repository: Repository;
    branch: FactoryBranch;
    pullRequest: PullRequestUrl | undefined;
    head: CommitSha | undefined;
    holding: Holding;
    lease?: "unverified" | undefined;
  }>,
  "Claimed"
>;
export type Access = Brand<
  Readonly<{ kind: "granted" } | { kind: "required"; retryAt: Instant; remindAt: Instant }>,
  "Access"
>;
export type Outcome = Readonly<
  | { kind: "branch"; branch: FactoryBranch; pullRequest: PullRequestUrl }
  | { kind: "submit"; branch: FactoryBranch; pullRequest: PullRequestUrl; verification: Reason }
  | { kind: "accept"; head: CommitSha; checks: "passed" | "missing" }
  | { kind: "complete"; merged: CommitSha }
  | { kind: "head-change"; head: CommitSha }
  | { kind: "send-back" | "fail" | "need-person" | "merge-failed" | "conflict"; reason: Reason }
  | { kind: "time-out" }
>;

type Report = Readonly<{ summary: Reason; verification: Reason }>;
type SlotShape = Readonly<
  | { kind: "claiming"; slot: SlotId; session: SessionId; repository: Repository }
  | { kind: "preparing"; base: Claimed }
  | { kind: "starting"; base: Claimed }
  | { kind: "awaiting-checks"; base: Claimed; pullRequest: PullRequestUrl; since: Instant }
  | { kind: "working"; base: Claimed; agent: AgentProcess; lastOutputAt: Instant }
  | { kind: "publishing"; base: Claimed; report: Report; retryAt: Instant | undefined }
  | { kind: "judging"; base: Claimed; pullRequest: PullRequestUrl; checks: "passed" | "missing"; head: CommitSha }
  | { kind: "merging"; base: Claimed; pullRequest: PullRequestUrl; head: CommitSha; refusals: MergeRefusals }
  | { kind: "reporting"; base: Claimed; outcome: Outcome }
  | { kind: "closing"; slot: SlotId; keep: KeepTree }
>;

export type Slot = Brand<SlotShape, "Slot">;
export type Released = Brand<Readonly<{ kind: "released"; slot: SlotId }>, "Released">;
export type Command = Readonly<
  | { kind: "claim"; slot: SlotId; session: SessionId }
  | { kind: "prepare"; slot: SlotId; base: Claimed }
  | { kind: "start-agent"; slot: SlotId; base: Claimed; role: AgentRole }
  | { kind: "observe-agent"; slot: SlotId; agent: AgentProcess }
  | { kind: "stop-agent"; slot: SlotId; agent: AgentProcess }
  // confirm-lease は、延長に成功した場合だけ後に続くコマンドを実行する
  | { kind: "extend" | "confirm-lease"; slot: SlotId; task: TaskId; occupancy: OccupancyId }
  | { kind: "inspect-changes"; slot: SlotId; base: Claimed }
  | { kind: "publish"; slot: SlotId; base: Claimed; push: Push; text: PullRequestText }
  | { kind: "observe-pull-request"; slot: SlotId; pullRequest: PullRequestUrl }
  | { kind: "merge"; slot: SlotId; merge: Merge }
  | { kind: "record"; slot: SlotId; task: TaskId; occupancy: OccupancyId; outcome: Outcome }
  | { kind: "close"; slot: SlotId; keep: KeepTree }
  | { kind: "pause"; slot: SlotId; pause: Pause }
>;
export type Observation = Readonly<{ kind: "alive"; outputAt: Instant } | { kind: "exited"; stream: Text }>;
export type SlotEvent = Readonly<
  | { kind: "claimed"; holding: Holding }
  | { kind: "nothing-to-claim" }
  | { kind: "prepared" }
  | { kind: "agent-started"; agent: AgentProcess }
  | { kind: "agent-observed"; observation: Observation }
  | { kind: "restarted"; observation: Observation | undefined }
  | { kind: "broken"; reason: Reason }
  | { kind: "changes-inspected"; changes: readonly Change[] }
  | { kind: "published"; pullRequest: Text }
  | { kind: "pull-request-observed"; pull: PullRequest }
  | { kind: "merged" }
  | { kind: "merge-rejected"; pull: PullRequest; reason: Reason }
  | { kind: "recorded"; state: Text }
  | { kind: "record-refused" }
  | { kind: "runs-observed"; runs: RunList }
  | { kind: "lease-extended"; expiresAt: Instant }
  | { kind: "lease-refused"; state: Text | undefined }
  | { kind: "unreachable"; command: Command["kind"] }
  | { kind: "login-required" }
  | { kind: "closed" }
  | { kind: "tick" }
  | { kind: "shutdown-requested" }
>;
export type Decision = Readonly<{ next: Slot | Released; commands: readonly Command[] }>;

type Claiming = Extract<SlotShape, { kind: "claiming" }> & Slot;
type Working = Extract<SlotShape, { kind: "working" }> & Slot;
type Merging = Extract<SlotShape, { kind: "merging" }> & Slot;

const RENEW_EVERY = Span.minutes(2);
const LIMIT_AFTER_FIRST_EXPIRY = Span.minutes(50);
const SILENCE_LIMIT = Span.minutes(10);
const CHECKS_GRACE = Span.minutes(2);
const CHECKS_LIMIT = Span.minutes(20);
const USAGE_PAUSE = Span.minutes(30);
const TIME_OUT_REPORT_LIMIT = Span.minutes(10);
const PUBLISH_RETRY_AFTER = Span.minutes(0.5);
const MERGE_RETRY_LIMIT = 5;
const PROBE_AFTER = Span.minutes(0.5);
const REMIND_EVERY = Span.minutes(10);
const KEPT_STATES = new Set<unknown>(["human-waiting", "stopped"]);
const CLOSED_STATES = new Set<unknown>(["done", "ended"]);

const slot = (shape: SlotShape) => shape as Slot;
const claimed = (shape: unknown) => shape as Claimed;
const keepTree = (keep: "remove" | "keep" | "keep-week") => keep as KeepTree;
const refusals = (count: unknown) => count as MergeRefusals;

const roleOf = (base: Claimed): AgentRole => (base.role === "review" ? "reviewer" : "executor");
const exitOf = (base: Claimed, stream: Text) => AgentExit.of(roleOf(base), stream);

const slotIdOf = (current: Slot): SlotId => ("base" in current ? current.base.slot : current.slot);

const unverified = (current: Slot) => "base" in current && current.base.lease === "unverified";
const verified = (base: Claimed) => (base.lease === undefined ? base : claimed({ ...base, lease: undefined }));
const verifiedSlot = (current: Slot) =>
  "base" in current && unverified(current) ? slot({ ...current, base: verified(current.base) }) : current;
const doubted = (current: Slot) =>
  "base" in current ? slot({ ...current, base: claimed({ ...current.base, lease: "unverified" }) }) : current;

const record = (base: Claimed, outcome: Outcome): Command => ({
  kind: "record",
  slot: base.slot,
  task: base.task,
  occupancy: base.occupancy,
  outcome,
});

const extension = (kind: "extend" | "confirm-lease", base: Claimed): Command => ({
  kind,
  slot: base.slot,
  task: base.task,
  occupancy: base.occupancy,
});

const holds = (base: Claimed, runs: RunList) =>
  runs.runs.some((run) => String(run.task) === base.task && String(run.occupancy?.id) === base.occupancy);

function pending(current: Slot): readonly Command[] {
  switch (current.kind) {
    case "claiming":
      return [{ kind: "claim", slot: current.slot, session: current.session }];
    case "preparing":
      return [{ kind: "prepare", slot: current.base.slot, base: current.base }];
    case "starting":
      return [{ kind: "start-agent", slot: current.base.slot, base: current.base, role: roleOf(current.base) }];
    case "working":
      return [{ kind: "observe-agent", slot: current.base.slot, agent: current.agent }];
    case "publishing":
      return [{ kind: "inspect-changes", slot: current.base.slot, base: current.base }];
    case "awaiting-checks":
    case "merging":
      return [{ kind: "observe-pull-request", slot: current.base.slot, pullRequest: current.pullRequest }];
    case "judging":
      return [record(current.base, { kind: "accept", head: current.head, checks: current.checks })];
    case "reporting": {
      const { base, outcome } = current;
      if (outcome.kind !== "submit") return [record(base, outcome)];
      const { branch, pullRequest } = outcome;
      return [record(base, { kind: "branch", branch, pullRequest }), record(base, outcome)];
    }
    case "closing":
      return [{ kind: "close", slot: current.slot, keep: current.keep }];
  }
}

function redo(current: Slot): readonly Command[] {
  // branch は submit の後の再送を拒否されるので、やり直しではブランチと PR も含む submit だけを送る
  if (current.kind === "reporting" && current.outcome.kind === "submit") return [record(current.base, current.outcome)];
  return pending(current);
}

const stay = (current: Slot, commands: readonly Command[] = []): Decision => ({ next: current, commands });
const enter = (next: Slot, before: readonly Command[] = []): Decision => ({
  next,
  commands: next.kind === "working" ? before : [...before, ...pending(next)],
});
const released = (current: Slot): Decision => ({
  next: { kind: "released", slot: slotIdOf(current) } as Released,
  commands: [],
});

const stopping = (current: Slot): readonly Command[] =>
  current.kind === "working" ? [{ kind: "stop-agent", slot: current.base.slot, agent: current.agent }] : [];

const report = (base: Claimed, outcome: Outcome, before: readonly Command[] = []) =>
  enter(slot({ kind: "reporting", base, outcome }), before);
const fail = (base: Claimed, reason: unknown, before: readonly Command[] = []) =>
  report(base, { kind: "fail", reason: Reason.of(reason) }, before);
const needPerson = (base: Claimed, reason: unknown, before: readonly Command[] = []) =>
  report(base, { kind: "need-person", reason: Reason.of(reason) }, before);
const close = (id: SlotId, keep: KeepTree, before: readonly Command[] = []) =>
  enter(slot({ kind: "closing", slot: id, keep }), before);

const timingOut = (current: Slot) => current.kind === "reporting" && current.outcome.kind === "time-out";

function overdue(current: Slot, now: Instant): Decision | undefined {
  if (!("base" in current)) return undefined;
  const { base } = current;
  if (current.kind === "reporting") {
    if (unverified(current)) return undefined;
    const limit = timingOut(current) ? Instant.after(base.deadline, TIME_OUT_REPORT_LIMIT) : base.expiresAt;
    if (!Instant.reached(now, limit)) return undefined;
    return close(base.slot, keepTree(timingOut(current) ? "keep" : "keep-week"));
  }
  if (Instant.reached(now, base.deadline)) return report(base, { kind: "time-out" }, stopping(current));
  if (!unverified(current) && Instant.reached(now, base.expiresAt)) {
    return close(base.slot, keepTree("keep-week"), stopping(current));
  }
  return undefined;
}

function tick(current: Slot, now: Instant, access: Access): Decision {
  const late = overdue(current, now);
  if (late !== undefined) return late;
  if (!("base" in current)) return stay(current);
  const { base } = current;
  const offline = access.kind === "required";
  const checking = !offline && unverified(current);
  const renew: readonly Command[] =
    !offline && !timingOut(current) && (checking || Instant.reached(now, base.renewAt))
      ? [extension("extend", base)]
      : [];
  switch (current.kind) {
    case "working":
      return Instant.reached(now, Instant.after(current.lastOutputAt, SILENCE_LIMIT))
        ? fail(base, "エージェントの出力が10分間ありません", stopping(current))
        : stay(current, [...renew, ...pending(current)]);
    case "awaiting-checks":
      return Instant.reached(now, Instant.after(current.since, CHECKS_LIMIT))
        ? fail(base, "CI が20分以内に完了しません")
        : stay(current, [...renew, ...pending(current)]);
    case "merging":
      return offline ? stay(current) : stay(current, [...renew, ...pending(current)]);
    case "publishing":
      if (offline) return stay(current);
      if (checking) return stay(current, pending(current));
      return current.retryAt !== undefined && Instant.reached(now, current.retryAt)
        ? stay(current, [...renew, ...pending(current)])
        : stay(current, renew);
    case "judging":
    case "reporting":
      return checking ? stay(current, redo(current)) : stay(current, renew);
    default:
      return stay(current, renew);
  }
}

function assigned(current: Claiming, holding: Holding, now: Instant): Decision {
  const { repository } = current;
  const expiresAt = holding.occupancy.expires_at as unknown as Instant;
  const known = FactoryBranch.parse(holding.branch);
  const pull = PullRequestUrl.within(repository, holding.pull_request);
  const head = CommitSha.parse(holding.head);
  const base = claimed({
    slot: current.slot,
    session: current.session,
    task: holding.task,
    role: holding.role,
    occupancy: holding.occupancy.id,
    expiresAt,
    deadline: Instant.after(expiresAt, LIMIT_AFTER_FIRST_EXPIRY),
    renewAt: Instant.after(now, RENEW_EVERY),
    repository,
    branch: known.ok ? known.value : FactoryBranch.of(holding.task, current.slot),
    pullRequest: pull.ok ? pull.value : undefined,
    head: undefined,
    holding,
  });
  const reject = (reason: unknown) =>
    holding.role === "merge" ? report(base, { kind: "merge-failed", reason: Reason.of(reason) }) : needPerson(base, reason);
  const foreign =
    !Repository.matches(repository, holding.repository) ||
    (String(holding.branch) !== "" && !known.ok) ||
    (String(holding.pull_request) !== "" && !pull.ok);
  if (foreign) return reject("割り当てのリポジトリかブランチか PR が許可の範囲外です");
  if (holding.role === "execute") return enter(slot({ kind: "preparing", base }));
  if (!known.ok || !pull.ok) return reject("割り当てにブランチと PR がありません");
  if (holding.role === "review") return enter(slot({ kind: "preparing", base }));
  if (!head.ok) return reject("割り当てに合格した head がありません");
  return enter(slot({ kind: "merging", base, pullRequest: pull.value, head: head.value, refusals: refusals(0) }));
}

function finished(current: Working, exit: AgentExit, now: Instant): Decision {
  const { base } = current;
  const pause = (shape: unknown): readonly Command[] => [{ kind: "pause", slot: base.slot, pause: shape as Pause }];
  switch (exit.kind) {
    case "done":
      if (base.role !== "execute") break;
      return enter(
        slot({
          kind: "publishing",
          base,
          report: { summary: exit.summary, verification: exit.verification },
          retryAt: undefined,
        }),
      );
    case "passed":
      if (base.role !== "review" || base.head === undefined || base.pullRequest === undefined) break;
      return enter(slot({ kind: "judging", base, pullRequest: base.pullRequest, checks: "passed", head: base.head }));
    case "rejected":
      if (base.role !== "review") break;
      return report(base, { kind: "send-back", reason: exit.reason });
    case "needs-permission":
      return needPerson(base, `許可されていない操作が必要です: ${exit.operation}`);
    case "unauthenticated":
      return needPerson(base, "claude にログインできません", pause({ kind: "manual" }));
    case "usage-limited":
      return fail(
        base,
        "claude の利用枠を超過しました",
        pause({ kind: "until", until: exit.until ?? Instant.after(now, USAGE_PAUSE) }),
      );
    case "blocked":
    case "failed":
      return fail(base, exit.reason);
    case "no-result":
      return fail(base, "エージェントが報告せずに終了しました");
  }
  return fail(base, "役割に合わない報告です");
}

function merging(current: Merging, pull: PullRequest, refusal: Reason | undefined): Decision {
  const { base, head } = current;
  const merge = Delivery.merge(base.repository, base.branch, pull, head);
  if (merge.ok) {
    if (refusal === undefined) {
      return stay(current, [extension("confirm-lease", base), { kind: "merge", slot: base.slot, merge: merge.value }]);
    }
    if (current.refusals >= MERGE_RETRY_LIMIT) return report(base, { kind: "merge-failed", reason: refusal });
    // 続けて merge すると一時的に失敗することがあるので、次の周期で PR を読み直して再試行する
    const { pullRequest } = current;
    return stay(slot({ kind: "merging", base, pullRequest, head, refusals: refusals(current.refusals + 1) }));
  }
  switch (merge.error) {
    case "merged":
      return report(base, { kind: "complete", merged: head });
    case "head-changed":
      return report(base, { kind: "head-change", head: pull.head });
    case "conflict":
      return report(base, { kind: "conflict", reason: Reason.of("main と競合しています") });
    case "pending":
      return stay(current);
    default:
      return report(base, { kind: "merge-failed", reason: Reason.of(refusal ?? `merge の条件を満たしません: ${merge.error}`) });
  }
}

function observed(current: Slot, pull: PullRequest, now: Instant): Decision {
  if (current.kind === "merging") return merging(current, pull, undefined);
  if (current.kind !== "awaiting-checks") return stay(current);
  const { base, pullRequest, since } = current;
  switch (Delivery.standing(base.repository, base.branch, pull)) {
    case "passed":
      return enter(slot({ kind: "starting", base: claimed({ ...base, head: pull.head }) }));
    case "failed":
      return report(base, { kind: "send-back", reason: Reason.of("CI が失敗しました") });
    case "conflict":
      return report(base, { kind: "send-back", reason: Reason.of("main と競合しています") });
    case "pending":
      return stay(current);
    case "missing":
      return Instant.reached(now, Instant.after(since, CHECKS_GRACE))
        ? enter(slot({ kind: "judging", base, pullRequest, checks: "missing", head: pull.head }))
        : stay(current);
    default:
      return fail(base, "検収できる PR ではありません");
  }
}

function recorded(before: Slot, state: Text): Decision {
  const current = verifiedSlot(before);
  const kept = KEPT_STATES.has(state);
  if (current.kind === "judging") {
    const { base, pullRequest, head } = current;
    return String(state) === "merging"
      ? enter(slot({ kind: "merging", base, pullRequest, head, refusals: refusals(0) }))
      : close(base.slot, keepTree(kept ? "keep" : "remove"));
  }
  if (current.kind !== "reporting") return stay(current);
  const { base, outcome } = current;
  if (outcome.kind === "head-change" && String(state) === "reviewing") {
    return enter(slot({ kind: "preparing", base: claimed({ ...base, role: "review", head: undefined }) }));
  }
  return close(base.slot, keepTree(kept ? "keep" : outcome.kind === "fail" ? "keep-week" : "remove"));
}

function unreachable(current: Slot, command: Command["kind"], now: Instant): Decision {
  if (command === "extend") return stay(current);
  if (current.kind !== "publishing") return stay(current, redo(current));
  const { base, report } = current;
  return stay(slot({ kind: "publishing", base, report, retryAt: Instant.after(now, PUBLISH_RETRY_AFTER) }));
}

export const AgentProcess = {
  parse(input: Readonly<{ pid: unknown; startedAt: unknown }>): Result<AgentProcess, Malformed> {
    const pid = Natural.parse(input.pid);
    const startedAt = Instant.parse(input.startedAt);
    if (!pid.ok || pid.value === 0 || !startedAt.ok) return Result.err("malformed");
    return Result.ok({ pid: pid.value as unknown as Pid, startedAt: startedAt.value } as AgentProcess);
  },
};

export const Slot = {
  id: slotIdOf,
  unverified,

  expectsAgent(current: Slot) {
    return current.kind === "starting" || current.kind === "working";
  },

  decide(current: Slot, event: SlotEvent, now: Instant, access: Access): Decision {
    switch (event.kind) {
      case "claimed":
        return current.kind === "claiming" ? assigned(current, event.holding, now) : stay(current);
      case "nothing-to-claim":
        return current.kind === "claiming" ? released(current) : stay(current);
      case "prepared": {
        if (current.kind !== "preparing") return stay(current);
        const { base } = current;
        if (base.role !== "review") return enter(slot({ kind: "starting", base }));
        if (base.pullRequest === undefined) return fail(base, "検収する PR がありません");
        return enter(slot({ kind: "awaiting-checks", base, pullRequest: base.pullRequest, since: now }));
      }
      case "agent-started": {
        if (current.kind === "starting") {
          return enter(slot({ kind: "working", base: current.base, agent: event.agent, lastOutputAt: now }));
        }
        if (current.kind === "working") return stay(current);
        return stay(current, [{ kind: "stop-agent", slot: slotIdOf(current), agent: event.agent }]);
      }
      case "agent-observed": {
        if (current.kind !== "working") return stay(current);
        const { observation } = event;
        if (observation.kind === "exited") return finished(current, exitOf(current.base, observation.stream), now);
        const lastOutputAt = Instant.reached(observation.outputAt, current.lastOutputAt)
          ? observation.outputAt
          : current.lastOutputAt;
        return stay(slot({ kind: "working", base: current.base, agent: current.agent, lastOutputAt }));
      }
      case "restarted": {
        const late = overdue(current, now);
        if (late !== undefined) return late;
        if (current.kind !== "working") return stay(current, redo(current));
        const { observation } = event;
        if (observation?.kind === "alive") return stay(current);
        const exit = observation === undefined ? undefined : exitOf(current.base, observation.stream);
        if (exit !== undefined && exit.kind !== "no-result") return finished(current, exit, now);
        return enter(slot({ kind: "starting", base: current.base }));
      }
      case "broken":
        return current.kind === "preparing" || current.kind === "starting" ? fail(current.base, event.reason) : stay(current);
      case "changes-inspected": {
        if (current.kind !== "publishing") return stay(current);
        const { base } = current;
        const push = Delivery.push(base.repository, base.branch, event.changes);
        if (push.ok) {
          const { summary, verification } = current.report;
          const text = PullRequestText.of(base.task, base.holding.name, summary, verification);
          if (!text.ok) return needPerson(base, "PR の本文に秘密の値らしい文字列があります");
          const publish: Command = { kind: "publish", slot: base.slot, base, push: push.value, text: text.value };
          return stay(current, [extension("confirm-lease", base), publish]);
        }
        const { error } = push;
        if (error.reason === "no-change") return fail(base, "変更がありません");
        if (error.reason === "conflict-marker") return fail(base, `競合の印が残っています: ${error.path}`);
        return needPerson(base, `push できない内容があります（${error.reason}）: ${error.path}`);
      }
      case "published": {
        if (current.kind !== "publishing") return stay(current);
        const { base } = current;
        const pull = PullRequestUrl.within(base.repository, event.pullRequest);
        if (!pull.ok) return needPerson(base, "PR が許可されたリポジトリにありません");
        const { verification } = current.report;
        return report(base, { kind: "submit", branch: base.branch, pullRequest: pull.value, verification });
      }
      case "pull-request-observed":
        return observed(current, event.pull, now);
      case "merged":
        return current.kind === "merging" ? report(current.base, { kind: "complete", merged: current.head }) : stay(current);
      case "merge-rejected":
        return current.kind === "merging" ? merging(current, event.pull, event.reason) : stay(current);
      case "recorded":
        return recorded(current, event.state);
      case "record-refused":
        if (current.kind === "claiming") return released(current);
        return "base" in current ? close(current.base.slot, keepTree("keep"), stopping(current)) : stay(current);
      case "lease-extended": {
        if (!("base" in current)) return stay(current);
        const renewed = claimed({ ...current.base, expiresAt: event.expiresAt, renewAt: Instant.after(now, RENEW_EVERY) });
        return stay(slot({ ...current, base: verified(renewed) }));
      }
      case "runs-observed":
        // runs は slot の状態より古いことがあるので、停止とは判断せずに延長の応答で確かめる
        // 記録の応答だけが失われると占有は終わっているので、再送を待つ reporting は確かめない
        return "base" in current && current.kind !== "reporting" && !holds(current.base, event.runs)
          ? stay(current, [extension("extend", current.base)])
          : stay(current);
      case "lease-refused": {
        if (!("base" in current) || timingOut(current)) return stay(current);
        const answered = verifiedSlot(current);
        if (Instant.reached(now, current.base.deadline)) return overdue(answered, now) ?? stay(answered);
        const keep = keepTree(CLOSED_STATES.has(event.state) ? "remove" : "keep");
        return close(current.base.slot, keep, stopping(current));
      }
      case "login-required": {
        if (current.kind === "claiming") return released(current);
        if (current.kind !== "publishing") return stay(current);
        const { base, report } = current;
        return stay(slot({ kind: "publishing", base, report, retryAt: undefined }));
      }
      case "unreachable":
        return unreachable(current, event.command, now);
      case "closed":
        return current.kind === "closing" ? released(current) : stay(current);
      case "tick":
        return tick(current, now, access);
      case "shutdown-requested":
        return stay(current, stopping(current));
    }
  },
};

export type Fleet = Brand<
  Readonly<{ repository: Repository; limit: Parallel; slots: readonly Slot[]; halted: Flag; pause: Pause; access: Access }>,
  "Fleet"
>;
export type FleetDecision = Readonly<{ next: Fleet; commands: readonly Command[] }>;
export type FleetSnapshot = Brand<
  Readonly<{ pause: Pause; slots: readonly Slot[]; access?: "login-required" }>,
  "FleetSnapshot"
>;

const fleetWith = (fleet: Fleet, change: Partial<Pick<Fleet, "slots" | "halted" | "pause" | "access">>) =>
  ({ ...fleet, ...change }) as Fleet;

const granted = () => ({ kind: "granted" }) as Access;

const isPaused = (pause: Pause, now: Instant) =>
  pause.kind === "manual" || (pause.kind === "until" && !Instant.reached(now, pause.until));

const longer = (current: Pause, next: Pause) => {
  if (current.kind === "none" || next.kind === "manual") return next;
  if (current.kind === "manual" || next.kind === "none") return current;
  return Instant.reached(current.until, next.until) ? current : next;
};

export const Fleet = {
  start(config: FactoryConfig): Fleet {
    return {
      repository: config.repository,
      limit: config.maxParallel,
      slots: [] as readonly Slot[],
      halted: false as unknown as Flag,
      pause: { kind: "none" } as Pause,
      access: granted(),
    } as Fleet;
  },

  snapshot(fleet: Fleet): FleetSnapshot {
    const { pause, slots, access } = fleet;
    return (access.kind === "granted" ? { pause, slots } : { pause, slots, access: "login-required" }) as FleetSnapshot;
  },

  lose(fleet: Fleet, now: Instant): Fleet {
    const remindAt = fleet.access.kind === "required" ? fleet.access.remindAt : Instant.after(now, REMIND_EVERY);
    const access = { kind: "required", retryAt: Instant.after(now, PROBE_AFTER), remindAt } as Access;
    return fleetWith(fleet, { access, slots: fleet.slots.map(doubted) });
  },

  regain(fleet: Fleet): Fleet {
    return fleetWith(fleet, { access: granted() });
  },

  asks(fleet: Fleet, now: Instant): Flag {
    const { access } = fleet;
    return (access.kind === "granted" || Instant.reached(now, access.retryAt)) as unknown as Flag;
  },

  remind(fleet: Fleet, now: Instant): Readonly<{ next: Fleet; due: Flag }> {
    const { access } = fleet;
    if (access.kind === "granted" || !Instant.reached(now, access.remindAt)) return { next: fleet, due: false as unknown as Flag };
    const next = { kind: "required", retryAt: access.retryAt, remindAt: Instant.after(now, REMIND_EVERY) } as Access;
    return { next: fleetWith(fleet, { access: next }), due: true as unknown as Flag };
  },

  restore(config: FactoryConfig, body: unknown): Result<Fleet, Malformed> {
    const parsed = FleetRecord.parse(body, config.repository);
    if (!parsed.ok) return parsed;
    const { pause, slots } = parsed.value;
    // ログインし直した後の再起動で claim を再開する
    const resumed = pause.kind === "manual" ? ({ kind: "none" } as Pause) : pause;
    return Result.ok(fleetWith(Fleet.start(config), { slots, pause: resumed }));
  },

  halt(fleet: Fleet, halted: Flag): Fleet {
    return fleetWith(fleet, { halted });
  },

  admit(fleet: Fleet, session: SessionId, now: Instant): FleetDecision {
    const idle = { next: fleet, commands: [] };
    if (fleet.access.kind === "required") return idle;
    if (fleet.halted || isPaused(fleet.pause, now) || fleet.slots.some((found) => found.kind === "claiming")) return idle;
    const taken = new Set(fleet.slots.map(slotIdOf));
    const free = SlotId.within(fleet.limit).find((id) => !taken.has(id));
    if (free === undefined) return idle;
    const added = slot({ kind: "claiming", slot: free, session, repository: fleet.repository });
    return { next: fleetWith(fleet, { slots: [...fleet.slots, added] }), commands: pending(added) };
  },

  step(before: Fleet, id: SlotId, event: SlotEvent, now: Instant): FleetDecision {
    const fleet = event.kind === "login-required" ? Fleet.lose(before, now) : before;
    const current = fleet.slots.find((found) => slotIdOf(found) === id);
    if (current === undefined) return { next: fleet, commands: [] };
    const { next, commands } = Slot.decide(current, event, now, fleet.access);
    const slots = fleet.slots.flatMap((found) => (found !== current ? [found] : next.kind === "released" ? [] : [next]));
    const pause = commands.reduce((held, command) => (command.kind === "pause" ? longer(held, command.pause) : held), fleet.pause);
    return { next: fleetWith(fleet, { slots, pause }), commands: commands.filter((command) => command.kind !== "pause") };
  },
};
