import type { Brand } from "./brand.ts";
import { list, optional, record, type Received } from "./catalog.ts";
import { Fields, Flag, Json, Natural, Text, type Malformed, type Parser } from "./json.ts";
import { Result } from "./result.ts";

export type SessionId = Brand<string, "SessionId">;
export type TaskId = Brand<string, "TaskId">;
export type EpicId = Brand<string, "EpicId">;
export type OccupancyId = Brand<string, "OccupancyId">;
export type SessionRejection = "unspecified" | "invalid";
export type AssignmentKind = Brand<"execute" | "review" | "merge", "AssignmentKind">;
export type RunAction =
  | "submit"
  | "send-back"
  | "accept"
  | "complete"
  | "fail"
  | "branch"
  | "merge-failed"
  | "conflict"
  | "head-change"
  | "time-out"
  | "need-person";
export type TaskAction = "stop" | "resume" | "complete-by-user" | "cancel";
export type HaltAction = "stop-all" | "lift-halt";
export type SettingsChange = Readonly<
  | { kind: "limit"; limit: Natural }
  | { kind: "link-epic"; epic: EpicId; repository: Text }
  | { kind: "designate-task"; task: TaskId; repository: Text }
  | { kind: "unlink-epic"; epic: EpicId }
  | { kind: "unlink-task"; task: TaskId }
>;

type ChoiceShape = Readonly<{ option: Text; label: Text }>;
type BasisShape = Readonly<{ id: Text; title: Text; status: Text; adopted: Choice | undefined }>;
type TentativeShape = Readonly<{ question: Text; title: Text; option: Text; label: Text; status: Text }>;
type Replaced = "switched" | "overruled";
type Unreplaced = "kept" | "settled" | "unsettled" | "dropped";
export type PremiseChange = Replaced | Unreplaced;
type FormerShape = Readonly<{ question: Text; title: Text; option: Text; label: Text }>;
type ReadFormerShape = FormerShape & Readonly<{ change: PremiseChange | undefined; current: Choice | undefined }>;
type PreviousTentativeShape = FormerShape &
  Readonly<
    | { change: Replaced; current: Choice }
    | { change: Unreplaced; current: undefined }
    | { change: undefined; current: undefined }
  >;
type ClaimedOccupancyShape = Readonly<{ id: OccupancyId; expires_at: Natural }>;
type HoldingShape = Readonly<{
  task: TaskId;
  name: Text;
  description: Text;
  role: AssignmentKind;
  occupancy: ClaimedOccupancy;
  repository: Text;
  branch: Text;
  pull_request: Text;
  verification: Text;
  head: Text;
  returned_reason: Text;
  failed_reason: Text;
  setback: Text;
  basis: readonly Basis[];
  tentative: readonly Tentative[];
  revised: Flag;
  previous: readonly PreviousTentative[];
}>;
type OccupancyShape = Readonly<{
  id: Text;
  role: Text;
  session: Text;
  environment: Text;
  expires_at: Natural;
  lease: Text;
}>;
type RunShape = Readonly<{
  task: Text;
  name: Text;
  planned: Flag;
  run: Text;
  state: Text;
  cause: Text;
  reason: Text;
  attempts: Natural;
  repository: Text;
  branch: Text;
  pull_request: Text;
  occupancy: Occupancy | undefined;
}>;
type RunListShape = Readonly<{ halted: Flag; runs: readonly Run[] }>;
type IntakeShape = Readonly<{ halted: Flag }>;

export type Choice = Brand<ChoiceShape, "Choice">;
export type Basis = Brand<BasisShape, "Basis">;
export type Tentative = Brand<TentativeShape, "Tentative">;
export type PreviousTentative = Brand<PreviousTentativeShape, "PreviousTentative">;
export type ClaimedOccupancy = Brand<ClaimedOccupancyShape, "ClaimedOccupancy">;
export type Holding = Brand<HoldingShape, "Holding">;
export type Occupancy = Brand<OccupancyShape, "Occupancy">;
export type Run = Brand<RunShape, "Run">;
export type RunList = Brand<RunListShape, "RunList">;
export type Intake = Brand<IntakeShape, "Intake">;

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ASSIGNMENTS = new Set<unknown>(["execute", "review", "merge"]);
const REPLACED = new Set<unknown>(["switched", "overruled"]);
const UNREPLACED = new Set<unknown>(["kept", "settled", "unsettled", "dropped"]);

const slug = <T>(input: unknown): Result<T, Malformed> =>
  typeof input === "string" && SLUG.test(input) ? Result.ok(input as T) : Result.err("malformed");

export const TaskId = { parse: slug<TaskId> };
export const EpicId = { parse: slug<EpicId> };
export const OccupancyId = { parse: slug<OccupancyId> };
export const SessionId = {
  parse: slug<SessionId>,

  resolve(flag: unknown, environment: unknown): Result<SessionId, SessionRejection> {
    const given = flag ?? (environment === "" ? undefined : environment);
    if (given === undefined) return Result.err("unspecified");
    const parsed = SessionId.parse(given);
    return parsed.ok ? parsed : Result.err("invalid");
  },
};

const assignmentKind = (value: unknown): Result<AssignmentKind, Malformed> =>
  ASSIGNMENTS.has(value) ? Result.ok(value as AssignmentKind) : Result.err("malformed");

const premiseChange = (value: unknown): Result<PremiseChange, Malformed> =>
  REPLACED.has(value) || UNREPLACED.has(value) ? Result.ok(value as PremiseChange) : Result.err("malformed");

const choice = record<ChoiceShape, Choice>({ option: Text.parse, label: Text.parse });
const basis = record<BasisShape, Basis>({ id: Text.parse, title: Text.parse, status: Text.parse, adopted: optional(choice) });
const tentative = record<TentativeShape, Tentative>({
  question: Text.parse,
  title: Text.parse,
  option: Text.parse,
  label: Text.parse,
  status: Text.parse,
});
const former = record<ReadFormerShape, ReadFormerShape>({
  question: Text.parse,
  title: Text.parse,
  option: Text.parse,
  label: Text.parse,
  change: optional(premiseChange),
  current: optional(choice),
});
const previousTentative = (value: unknown): Result<PreviousTentative, Malformed> => {
  const parsed = former(value);
  if (!parsed.ok) return parsed;
  return REPLACED.has(parsed.value.change) === (parsed.value.current !== undefined)
    ? Result.ok(parsed.value as PreviousTentative)
    : Result.err("malformed");
};
const claimedOccupancy = record<ClaimedOccupancyShape, ClaimedOccupancy>({ id: OccupancyId.parse, expires_at: Natural.parse });
const holding = record<HoldingShape, Holding>({
  task: TaskId.parse,
  name: Text.parse,
  description: Text.parse,
  role: assignmentKind,
  occupancy: claimedOccupancy,
  repository: Text.parse,
  branch: Text.parse,
  pull_request: Text.parse,
  verification: Text.parse,
  head: Text.parse,
  returned_reason: Text.parse,
  failed_reason: Text.parse,
  setback: Text.parse,
  basis: list(basis),
  tentative: (value: unknown) => list(tentative)(value === undefined ? [] : value),
  revised: (value: unknown) => Flag.parse(value === undefined ? false : value),
  previous: (value: unknown) => list(previousTentative)(value === undefined ? [] : value),
});
const occupancy = record<OccupancyShape, Occupancy>({
  id: Text.parse,
  role: Text.parse,
  session: Text.parse,
  environment: Text.parse,
  expires_at: Natural.parse,
  lease: Text.parse,
});
const run = record<RunShape, Run>({
  task: Text.parse,
  name: Text.parse,
  planned: Flag.parse,
  run: Text.parse,
  state: Text.parse,
  cause: Text.parse,
  reason: (value: unknown) => Text.parse(value ?? ""),
  attempts: Natural.parse,
  repository: Text.parse,
  branch: Text.parse,
  pull_request: Text.parse,
  occupancy: optional(occupancy),
});
const runList = record<RunListShape, RunList>({ halted: Flag.parse, runs: list(run) });
const intake = record<IntakeShape, Intake>({ halted: Flag.parse });

function received<T>(body: unknown, parse: Parser<T>): Result<Received<T>, Malformed> {
  const json = Json.parse(body);
  if (!json.ok) return json;
  const parsed = parse(json.value);
  return parsed.ok ? Result.ok({ value: parsed.value, raw: json.value } as Received<T>) : parsed;
}

const member =
  <T>(key: "holding" | "run", parse: Parser<T>) =>
  (value: unknown): Result<T, Malformed> => {
    const fields = Fields.parse(value);
    return fields.ok ? parse(fields.value[key]) : fields;
  };

export const Factory = {
  claimed(body: unknown): Result<Received<Holding | undefined>, Malformed> {
    return received(body, member("holding", (value) => (value === null ? Result.ok(undefined) : holding(value))));
  },
  written(body: unknown): Result<Received<Run>, Malformed> {
    return received(body, member("run", run));
  },
  runs(body: unknown): Result<Received<RunList>, Malformed> {
    return received(body, runList);
  },
  switched(body: unknown): Result<Received<Intake>, Malformed> {
    return received(body, intake);
  },
  configured(body: unknown): Result<Received<unknown>, Malformed> {
    return received(body, (value) => Result.ok(value));
  },
};
