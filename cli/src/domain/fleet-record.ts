import { Reason } from "./agent-report.ts";
import type { Brand } from "./brand.ts";
import { list, optional } from "./catalog.ts";
import { CommitSha, FactoryBranch, PullRequestUrl, Repository } from "./delivery.ts";
import { SlotId, type Parallel } from "./factory-config.ts";
import { Factory, OccupancyId, SessionId, TaskId, type AssignmentKind, type Holding } from "./factory.ts";
import { Instant } from "./instant.ts";
import { Fields, Json, Natural, Text, type Malformed, type Parser } from "./json.ts";
import { Result } from "./result.ts";
import type { Claimed, KeepTree, Outcome, Pause, Slot } from "./supervisor.ts";

export type FleetRecord = Brand<Readonly<{ pause: Pause; slots: readonly Slot[] }>, "FleetRecord">;

type Shape = Readonly<Record<PropertyKey, Parser<unknown>>>;

const malformed = Result.err<Malformed>("malformed");

const one =
  <T>(allowed: readonly unknown[]) =>
  (value: unknown): Result<T, Malformed> =>
    allowed.includes(value) ? Result.ok(value as T) : malformed;

const shaped =
  <T>(parsers: Shape) =>
  (value: unknown): Result<T, Malformed> =>
    Json.record(value, parsers) as Result<unknown, Malformed> as Result<T, Malformed>;

const slotId = (value: unknown) => {
  const found = SlotId.within(2 as Parallel).find((id) => id === value);
  return found === undefined ? malformed : Result.ok(found);
};

const reason = (value: unknown): Result<Reason, Malformed> => {
  const parsed = Text.parse(value);
  return parsed.ok ? Result.ok(Reason.of(parsed.value)) : parsed;
};

const holding = (value: unknown): Result<Holding, Malformed> => {
  const parsed = Factory.claimed(JSON.stringify({ holding: value ?? null }));
  return parsed.ok && parsed.value.value !== undefined ? Result.ok(parsed.value.value) : malformed;
};

const pullRequest = (repository: Repository) => (value: unknown) => {
  const parsed = PullRequestUrl.within(repository, value);
  return parsed.ok ? parsed : malformed;
};

const own =
  (repository: Repository) =>
  (value: unknown): Result<Repository, Malformed> => {
    const fields = Fields.parse(value);
    if (!fields.ok) return fields;
    const url = `https://github.com/${fields.value["owner"]}/${fields.value["name"]}`;
    return Repository.matches(repository, url) ? Result.ok(repository) : malformed;
  };

const claimed = (repository: Repository) =>
  shaped<Claimed>({
    slot: slotId,
    session: SessionId.parse,
    task: TaskId.parse,
    role: one<AssignmentKind>(["execute", "review", "merge"]),
    occupancy: OccupancyId.parse,
    expiresAt: Instant.parse,
    deadline: Instant.parse,
    renewAt: Instant.parse,
    repository: own(repository),
    branch: FactoryBranch.parse,
    pullRequest: optional(pullRequest(repository)),
    head: optional(CommitSha.parse),
    holding,
    lease: optional(one<"unverified">(["unverified"])),
  });

function outcome(repository: Repository) {
  const pull = pullRequest(repository);
  const shapes: Readonly<Record<Outcome["kind"], Shape>> = {
    branch: { branch: FactoryBranch.parse, pullRequest: pull },
    submit: { branch: FactoryBranch.parse, pullRequest: pull, verification: reason },
    accept: { head: CommitSha.parse, checks: one(["passed", "missing"]) },
    complete: { merged: CommitSha.parse },
    "head-change": { head: CommitSha.parse },
    "send-back": { reason },
    fail: { reason },
    "need-person": { reason },
    "merge-failed": { reason },
    conflict: { reason },
    "time-out": {},
  };
  return variant<Outcome>(shapes);
}

const variant =
  <T>(shapes: Readonly<Record<PropertyKey, Shape>>) =>
  (value: unknown): Result<T, Malformed> => {
    const fields = Fields.parse(value);
    if (!fields.ok) return fields;
    const kind = fields.value["kind"];
    const found = Object.entries(shapes).find(([name]) => name === kind);
    if (found === undefined) return malformed;
    const [name, parsers] = found;
    return shaped<T>(Object.fromEntries([["kind", one([name])], ...Object.entries(parsers)]))(value);
  };

// 回数を持たない前の版の state.json は、0回として読む
const refusals = (value: unknown) => Natural.parse(value ?? 0);

function slot(repository: Repository) {
  const base = claimed(repository);
  const pullRequestOf = pullRequest(repository);
  return variant<Slot>({
    claiming: { slot: slotId, session: SessionId.parse, repository: own(repository) },
    preparing: { base },
    starting: { base },
    "awaiting-checks": { base, pullRequest: pullRequestOf, since: Instant.parse },
    working: { base, agent: shaped({ pid: Natural.parse, startedAt: Instant.parse }), lastOutputAt: Instant.parse },
    publishing: { base, report: shaped({ summary: reason, verification: reason }), retryAt: optional(Instant.parse) },
    judging: { base, pullRequest: pullRequestOf, checks: one(["passed", "missing"]), head: CommitSha.parse },
    merging: { base, pullRequest: pullRequestOf, head: CommitSha.parse, refusals },
    reporting: { base, outcome: outcome(repository) },
    closing: { slot: slotId, keep: one<KeepTree>(["remove", "keep", "keep-week"]) },
  });
}

const pause = variant<Pause>({ none: {}, manual: {}, until: { until: Instant.parse } });

export const FleetRecord = {
  parse(body: unknown, repository: Repository): Result<FleetRecord, Malformed> {
    const json = Json.parse(body);
    if (!json.ok) return json;
    return shaped<FleetRecord>({ pause, slots: list(slot(repository)) })(json.value);
  },
};
