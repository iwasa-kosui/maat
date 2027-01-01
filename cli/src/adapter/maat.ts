import type { OccupancyId, TaskId } from "../domain/factory.ts";
import type { Failure } from "../domain/failure.ts";
import type { ProjectId } from "../domain/project-id.ts";
import { Result } from "../domain/result.ts";
import type { Outcome } from "../domain/supervisor.ts";
import type { Maat, Trouble } from "../usecase/supervise.ts";
import type { Api } from "./http.ts";

const troubleOf = (failure: Failure): Trouble => ({
  cause: failure.category === "conflict" || failure.duration === "lasting" ? "refused" : "unreachable",
  detail: failure.message,
});

const unconnected = (kind: Outcome["kind"]) =>
  Result.err<Trouble>({ cause: "refused", detail: `maat の ${kind} の操作は未接続です` });

export function createMaat(api: Api, project: ProjectId): Maat {
  async function settled<T>(call: Promise<Result<Readonly<{ value: T }>, Failure>>): Promise<Result<T, Trouble>> {
    const replied = await call;
    return replied.ok ? Result.ok(replied.value.value) : Result.err(troubleOf(replied.error));
  }

  const send = (action: Parameters<Api["record"]>[1], body: Readonly<Record<string, string>>) =>
    settled(api.record(project, action, body));

  async function record(task: TaskId, occupancy: OccupancyId, outcome: Outcome) {
    const held = (fields: readonly (readonly [string, string])[]) =>
      Object.fromEntries([["task", task], ["occupancy", occupancy], ...fields]);
    switch (outcome.kind) {
      case "submit": {
        const { branch, pullRequest, verification } = outcome;
        return send("submit", held([["branch", branch], ["pull_request", pullRequest], ["verification", verification]]));
      }
      case "accept":
        return send("accept", held([["head", outcome.head], ["checks", outcome.checks]]));
      case "complete":
        return send("complete", held([["merged", outcome.merged]]));
      case "send-back":
      case "fail":
        return send(outcome.kind, held([["reason", outcome.reason]]));
      // submit がブランチと PR を記録するので、branch を接続するまでは省く
      case "branch":
        return Result.ok(undefined);
      case "time-out":
      case "merge-failed":
      case "conflict":
      case "head-change":
      case "need-person":
        return unconnected(outcome.kind);
    }
  }

  return {
    claim: (session) => settled(api.claim(project, session)),
    runs: () => settled(api.factoryRuns(project)),
    extend: (task, occupancy) => send("extend", { task, occupancy }),
    record,
  };
}
