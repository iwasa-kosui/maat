import type { Brand } from "./brand.ts";
import { optional, record } from "./catalog.ts";
import type { Instant } from "./instant.ts";
import { Fields, Json, Text, type Malformed } from "./json.ts";
import { Result } from "./result.ts";
import { DisplayText } from "./text.ts";

export type AgentRole = "executor" | "reviewer";
export type Reason = Brand<string, "Reason">;
export type AgentLine = Brand<
  Readonly<
    | { kind: "result"; outcome: "succeeded" | "errored"; text: Reason; output: unknown }
    | { kind: "limit-rejected"; resetsAt: Instant | undefined }
    | { kind: "other" }
  >,
  "AgentLine"
>;
export type AgentExit = Brand<
  Readonly<
    | { kind: "done"; summary: Reason; verification: Reason }
    | { kind: "passed"; reason: Reason }
    | { kind: "rejected"; reason: Reason }
    | { kind: "blocked"; reason: Reason }
    | { kind: "needs-permission"; operation: Reason }
    | { kind: "failed"; reason: Reason }
    | { kind: "usage-limited"; until: Instant | undefined }
    | { kind: "unauthenticated" }
    | { kind: "no-result" }
  >,
  "AgentExit"
>;

export type ReportSchema = Brand<Readonly<Record<PropertyKey, unknown>>, "ReportSchema">;

const MAX_REASON_CHARS = 1000;
const UNAUTHENTICATED = /not logged in|\/login\b|authentication_error|invalid api key/i;

export const Reason = {
  of(value: unknown): Reason {
    const line = DisplayText.line(value ?? "").trim().slice(0, MAX_REASON_CHARS);
    return (line === "" ? "記載がありません" : line) as Reason;
  },
};

const line = (shape: unknown) => shape as AgentLine;
const exit = (shape: unknown) => shape as AgentExit;

const resetTime = (seconds: unknown) => (typeof seconds === "number" ? ((seconds * 1000) as Instant) : undefined);

export const AgentLine = {
  parse(raw: unknown): Result<AgentLine, Malformed> {
    const json = Json.parse(raw);
    if (!json.ok) return json;
    const fields = Fields.parse(json.value);
    if (!fields.ok) return fields;
    const { type, subtype, is_error, result, structured_output, rate_limit_info } = fields.value;
    if (type === "result") {
      const outcome = subtype === "success" && is_error !== true ? "succeeded" : "errored";
      return Result.ok(line({ kind: "result", outcome, text: Reason.of(result ?? subtype), output: structured_output }));
    }
    const limit = Fields.parse(rate_limit_info);
    if (type === "rate_limit_event" && limit.ok && limit.value["status"] === "rejected") {
      return Result.ok(line({ kind: "limit-rejected", resetsAt: resetTime(limit.value["resetsAt"]) }));
    }
    return Result.ok(line({ kind: "other" }));
  },
};

type ExecutorShape = Readonly<{
  outcome: Text;
  summary: Text;
  verification: Text | undefined;
  needed_operation: Text | undefined;
}>;
type ReviewerShape = Readonly<{ verdict: Text; reason: Text; needed_operation: Text | undefined }>;

const executorShape = record<ExecutorShape, ExecutorShape>({
  outcome: Text.parse,
  summary: Text.parse,
  verification: optional(Text.parse),
  needed_operation: optional(Text.parse),
});
const reviewerShape = record<ReviewerShape, ReviewerShape>({
  verdict: Text.parse,
  reason: Text.parse,
  needed_operation: optional(Text.parse),
});

const unreadable = () => exit({ kind: "failed", reason: Reason.of("報告の形式が想定外です") });
const permission = (operation: unknown) => exit({ kind: "needs-permission", operation: Reason.of(operation) });

const REPORTS: Readonly<Record<AgentRole, (output: unknown) => AgentExit>> = {
  executor(output) {
    const parsed = executorShape(output);
    if (!parsed.ok) return unreadable();
    const { outcome, summary, verification, needed_operation } = parsed.value;
    if (String(outcome) === "done") {
      return exit({ kind: "done", summary: Reason.of(summary), verification: Reason.of(verification) });
    }
    if (String(outcome) === "blocked") return exit({ kind: "blocked", reason: Reason.of(summary) });
    return String(outcome) === "needs-permission" ? permission(needed_operation) : unreadable();
  },
  reviewer(output) {
    const parsed = reviewerShape(output);
    if (!parsed.ok) return unreadable();
    const { verdict, reason, needed_operation } = parsed.value;
    if (String(verdict) === "pass") return exit({ kind: "passed", reason: Reason.of(reason) });
    if (String(verdict) === "fail") return exit({ kind: "rejected", reason: Reason.of(reason) });
    if (String(verdict) === "blocked") return exit({ kind: "blocked", reason: Reason.of(reason) });
    return String(verdict) === "needs-permission" ? permission(needed_operation) : unreadable();
  },
};

const text = { type: "string" };
const schema = (key: PropertyKey, answers: readonly unknown[], fields: readonly PropertyKey[]) => ({
  type: "object",
  properties: Object.fromEntries([
    [key, { type: "string", enum: answers }],
    ...fields.map((field) => [field, text]),
    ["needed_operation", text],
  ]),
  required: [key, ...fields],
  additionalProperties: false,
});

const SCHEMAS: Readonly<Record<AgentRole, unknown>> = {
  executor: schema("outcome", ["done", "blocked", "needs-permission"], ["summary", "verification"]),
  reviewer: schema("verdict", ["pass", "fail", "blocked", "needs-permission"], ["reason"]),
};

export const ReportSchema = {
  of(role: AgentRole): ReportSchema {
    return SCHEMAS[role] as ReportSchema;
  },
};

export const AgentExit = {
  of(role: AgentRole, stream: unknown): AgentExit {
    const lines = String(stream)
      .split("\n")
      .flatMap((raw) => {
        const parsed = AgentLine.parse(raw);
        return parsed.ok ? [parsed.value] : [];
      });
    const result = lines.findLast((found) => found.kind === "result");
    const limit = lines.findLast((found) => found.kind === "limit-rejected");
    if (result?.kind === "result" && result.outcome === "succeeded") return REPORTS[role](result.output);
    if (limit?.kind === "limit-rejected") return exit({ kind: "usage-limited", until: limit.resetsAt });
    if (result?.kind !== "result") return exit({ kind: "no-result" });
    if (UNAUTHENTICATED.test(result.text)) return exit({ kind: "unauthenticated" });
    return exit({ kind: "failed", reason: result.text });
  },
};
