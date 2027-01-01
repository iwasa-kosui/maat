import { EpicId, OccupancyId, TaskId, type HaltAction, type RunAction, type SettingsChange, type TaskAction } from "./domain/factory.ts";
import { Natural, Text } from "./domain/json.ts";
import { ProjectId } from "./domain/project-id.ts";
import { Result } from "./domain/result.ts";

export type Operation =
  | Readonly<{ kind: "claim"; session: string | undefined }>
  | Readonly<{ kind: "runs" }>
  | Readonly<{ kind: "extend"; task: TaskId; occupancy: OccupancyId; keep: boolean }>
  | Readonly<{ kind: "record"; action: RunAction; body: Readonly<Record<string, string>> }>
  | Readonly<{ kind: "control"; action: TaskAction; body: Readonly<Record<string, string>> }>
  | Readonly<{ kind: "halt"; action: HaltAction }>
  | Readonly<{ kind: "configure"; change: SettingsChange }>
  | Readonly<{ kind: "supervise"; config: string }>;

export type FactoryCommand = Readonly<{
  name: "factory";
  url: string | undefined;
  json: boolean;
  project: ProjectId;
  operation: Operation;
}>;

type TextOption =
  | "url"
  | "session"
  | "occupancy"
  | "branch"
  | "pull-request"
  | "verification"
  | "reason"
  | "head"
  | "checks"
  | "merged"
  | "epic"
  | "task"
  | "repository"
  | "config";
export type Values = Readonly<{ [K in TextOption]?: string | undefined }> &
  Readonly<{ json?: boolean | undefined; keep?: boolean | undefined }>;

export const FACTORY_HELP = `  maatctl factory claim <プロジェクト> [--session <ID>] [--json]
  maatctl factory extend <プロジェクト> <タスク> --occupancy <ID> [--keep] [--json]
  maatctl factory submit <プロジェクト> <タスク> --occupancy <ID> --branch <ブランチ> --pull-request <URL> --verification <文> [--json]
  maatctl factory send-back <プロジェクト> <タスク> --occupancy <ID> --reason <文> [--json]
  maatctl factory accept <プロジェクト> <タスク> --occupancy <ID> --head <SHA> --checks passed|missing [--json]
  maatctl factory complete <プロジェクト> <タスク> --occupancy <ID> --merged <合格した head の SHA> [--json]
  maatctl factory fail <プロジェクト> <タスク> --occupancy <ID> --reason <文> [--json]
  maatctl factory branch <プロジェクト> <タスク> --occupancy <ID> --branch <ブランチ> [--pull-request <URL>] [--json]
  maatctl factory merge-failed <プロジェクト> <タスク> --occupancy <ID> --reason <文> [--json]
  maatctl factory conflict <プロジェクト> <タスク> --occupancy <ID> --reason <文> [--json]
  maatctl factory head-change <プロジェクト> <タスク> --occupancy <ID> --head <SHA> [--json]
  maatctl factory time-out <プロジェクト> <タスク> --occupancy <ID> [--json]
  maatctl factory need-person <プロジェクト> <タスク> --occupancy <ID> --reason <文> [--json]
  maatctl factory stop <プロジェクト> <タスク> [--json]
  maatctl factory stop-all <プロジェクト> [--json]
  maatctl factory lift-halt <プロジェクト> [--json]
  maatctl factory resume <プロジェクト> <タスク> [--json]
  maatctl factory complete-by-user <プロジェクト> <タスク> [--json]
  maatctl factory cancel <プロジェクト> <タスク> --reason <文> [--json]
  maatctl factory exclude <プロジェクト> <タスク> [--json]
  maatctl factory runs <プロジェクト> [--json]
  maatctl factory link <プロジェクト> (--epic <ID> | --task <ID>) --repository <URL> [--json]
  maatctl factory unlink <プロジェクト> (--epic <ID> | --task <ID>) [--json]
  maatctl factory limit <プロジェクト> <数> [--json]
  maatctl factory supervise <プロジェクト> --config <パス>`;

const REPORTS: Readonly<Record<RunAction, Readonly<Record<string, TextOption>>>> = {
  submit: { branch: "branch", pull_request: "pull-request", verification: "verification" },
  "send-back": { reason: "reason" },
  accept: { head: "head", checks: "checks" },
  complete: { merged: "merged" },
  fail: { reason: "reason" },
  branch: { branch: "branch" },
  "merge-failed": { reason: "reason" },
  conflict: { reason: "reason" },
  "head-change": { head: "head" },
  "time-out": {},
  "need-person": { reason: "reason" },
};
const OPTIONAL_REPORTS: Readonly<Partial<Record<RunAction, Readonly<Record<string, TextOption>>>>> = {
  branch: { pull_request: "pull-request" },
};
const CHECKS = new Set(["passed", "missing"]);

const INVALID_TASK = "タスクの ID は英小文字・数字と区切りのハイフンで指定してください";
const INVALID_EPIC = "エピックの ID は英小文字・数字と区切りのハイフンで指定してください";
const INVALID_OCCUPANCY = "占有の ID は英小文字・数字と区切りのハイフンで指定してください";

const REPORT_ACTIONS: readonly RunAction[] = [
  "submit",
  "send-back",
  "accept",
  "complete",
  "fail",
  "branch",
  "merge-failed",
  "conflict",
  "head-change",
  "time-out",
  "need-person",
];

export function parseFactory(values: Values, positionals: readonly string[]): Result<FactoryCommand, string> {
  const [action = "", name, argument] = positionals;
  const wrong = Result.err(`factory ${action} の引数かオプションが正しくありません`);
  const allows = (...names: readonly string[]) =>
    Object.keys(values).every((key) => key === "url" || key === "json" || names.includes(key));
  const takes = (count: number) => positionals.length === count;

  const built = (operation: Operation): Result<FactoryCommand, string> => {
    const project = ProjectId.parse(name);
    if (!project.ok) return Result.err("プロジェクトの ID は英小文字で始まる40文字以内の英小文字・数字・ハイフンで指定してください");
    return Result.ok({ name: "factory", url: values.url, json: values.json === true, project: project.value, operation });
  };

  const occupied = (build: (task: TaskId, occupancy: OccupancyId) => Result<Operation, string>) => {
    if (!takes(3) || values.occupancy === undefined) return wrong;
    const task = TaskId.parse(argument);
    if (!task.ok) return Result.err(INVALID_TASK);
    const occupancy = OccupancyId.parse(values.occupancy);
    if (!occupancy.ok) return Result.err(INVALID_OCCUPANCY);
    const operation = build(task.value, occupancy.value);
    return operation.ok ? built(operation.value) : operation;
  };

  const target = (kind: "link" | "unlink"): Result<SettingsChange, string> => {
    const { epic, task, repository } = values;
    if (!takes(2) || (epic === undefined) === (task === undefined)) return wrong;
    if (kind === "link" && !repository) return wrong;
    const address = Text.parse(repository ?? "");
    if (!address.ok) return wrong;
    if (epic !== undefined) {
      const id = EpicId.parse(epic);
      if (!id.ok) return Result.err(INVALID_EPIC);
      return Result.ok(
        kind === "link" ? { kind: "link-epic", epic: id.value, repository: address.value } : { kind: "unlink-epic", epic: id.value },
      );
    }
    const id = TaskId.parse(task);
    if (!id.ok) return Result.err(INVALID_TASK);
    return Result.ok(
      kind === "link" ? { kind: "designate-task", task: id.value, repository: address.value } : { kind: "unlink-task", task: id.value },
    );
  };

  const configured = (change: Result<SettingsChange, string>) =>
    change.ok ? built({ kind: "configure", change: change.value }) : change;

  const controlled = (control: TaskAction, reason?: string) => {
    if (!takes(3)) return wrong;
    const task = TaskId.parse(argument);
    if (!task.ok) return Result.err(INVALID_TASK);
    const body: Readonly<Record<string, string>> =
      reason === undefined ? { task: task.value } : { task: task.value, reason };
    return built({ kind: "control", action: control, body });
  };

  const excluded = () => {
    if (!takes(3)) return wrong;
    const task = TaskId.parse(argument);
    if (!task.ok) return Result.err(INVALID_TASK);
    const none = Text.parse("");
    return none.ok ? configured(Result.ok({ kind: "designate-task", task: task.value, repository: none.value })) : wrong;
  };

  const report = REPORT_ACTIONS.find((known) => known === action);
  if (report !== undefined) {
    const fields = Object.entries(REPORTS[report]);
    const optional = Object.entries(OPTIONAL_REPORTS[report] ?? {});
    if (!allows("occupancy", ...[...fields, ...optional].map(([, option]) => option))) return wrong;
    return occupied((task, occupancy) => {
      const body: [string, string][] = [
        ["task", task],
        ["occupancy", occupancy],
      ];
      for (const [key, option] of fields) {
        const value = values[option];
        if (value === undefined) return wrong;
        body.push([key, value]);
      }
      for (const [key, option] of optional) {
        const value = values[option];
        if (value !== undefined) body.push([key, value]);
      }
      if (report === "accept" && !CHECKS.has(values.checks ?? "")) return Result.err("--checks には passed か missing を指定してください");
      return Result.ok({ kind: "record", action: report, body: Object.fromEntries(body) });
    });
  }

  switch (action) {
    case "claim":
      return allows("session") && takes(2) ? built({ kind: "claim", session: values.session }) : wrong;
    case "runs":
      return allows() && takes(2) ? built({ kind: "runs" }) : wrong;
    case "supervise": {
      const { config, url, json } = values;
      // 接続先は設定ファイルで固定する
      if (!allows("config") || !takes(2) || !config || url !== undefined || json) return wrong;
      return built({ kind: "supervise", config });
    }
    case "extend":
      if (!allows("occupancy", "keep")) return wrong;
      return occupied((task, occupancy) => Result.ok({ kind: "extend", task, occupancy, keep: values.keep === true }));
    case "stop":
    case "resume":
    case "complete-by-user":
      return allows() ? controlled(action) : wrong;
    case "cancel":
      return allows("reason") && values.reason !== undefined ? controlled(action, values.reason) : wrong;
    case "stop-all":
    case "lift-halt":
      return allows() && takes(2) ? built({ kind: "halt", action }) : wrong;
    case "exclude":
      return allows() ? excluded() : wrong;
    case "link":
      return allows("epic", "task", "repository") ? configured(target("link")) : wrong;
    case "unlink":
      return allows("epic", "task") ? configured(target("unlink")) : wrong;
    case "limit": {
      if (!allows() || !takes(3)) return wrong;
      const limit = Natural.parse(/^[0-9]+$/.test(argument ?? "") ? Number(argument) : undefined);
      return limit.ok ? configured(Result.ok({ kind: "limit", limit: limit.value })) : Result.err("上限は整数で指定してください");
    }
    default:
      return Result.err("factory の指定された操作はありません");
  }
}
