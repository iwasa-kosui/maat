import type { OccupancyId, TaskId } from "../domain/factory.ts";
import { Failure } from "../domain/failure.ts";
import type { ProjectId } from "../domain/project-id.ts";
import { Result } from "../domain/result.ts";
import type { Outcome } from "../domain/supervisor.ts";
import type { Maat, Trouble } from "../usecase/supervise.ts";
import type { Api } from "./http.ts";

const troubleOf = (failure: Failure): Trouble => {
  if (Failure.needsLogin(failure)) return { cause: "login-required", detail: failure.message };
  return { cause: failure.duration === "lasting" ? "refused" : "unreachable", detail: failure.message };
};

function fieldsOf(outcome: Outcome): readonly (readonly [string, string])[] {
  switch (outcome.kind) {
    case "submit": {
      const { branch, pullRequest, verification } = outcome;
      return [["branch", branch], ["pull_request", pullRequest], ["verification", verification]];
    }
    case "branch":
      return [["branch", outcome.branch], ["pull_request", outcome.pullRequest]];
    case "accept":
      return [["head", outcome.head], ["checks", outcome.checks]];
    case "complete":
      return [["merged", outcome.merged]];
    case "head-change":
      return [["head", outcome.head]];
    case "time-out":
      return [];
    case "send-back":
    case "fail":
    case "need-person":
    case "merge-failed":
    case "conflict":
      return [["reason", outcome.reason]];
  }
}

export function createMaat(api: Api, project: ProjectId): Maat {
  async function settled<T>(call: Promise<Result<Readonly<{ value: T }>, Failure>>): Promise<Result<T, Trouble>> {
    const replied = await call;
    return replied.ok ? Result.ok(replied.value.value) : Result.err(troubleOf(replied.error));
  }

  const send = (action: Parameters<Api["record"]>[1], body: Readonly<Record<string, string>>) =>
    settled(api.record(project, action, body));

  const record = (task: TaskId, occupancy: OccupancyId, outcome: Outcome) =>
    send(outcome.kind, Object.fromEntries([["task", task], ["occupancy", occupancy], ...fieldsOf(outcome)]));

  return {
    claim: (session) => settled(api.claim(project, session)),
    runs: () => settled(api.factoryRuns(project)),
    extend: (task, occupancy) => send("extend", { task, occupancy }),
    record,
  };
}
