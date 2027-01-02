import type { Holding, Intake, Run, RunList } from "./domain/factory.ts";
import { premiseNow } from "./domain/instructions.ts";
import type { ProjectId } from "./domain/project-id.ts";
import type { Origin } from "./domain/target.ts";
import { cell, DECISION_STATUS, table, time, word } from "./view.ts";

const ASSIGNMENT: Readonly<Record<string, string>> = { execute: "実行", review: "検収", merge: "merge" };
const ROLE: Readonly<Record<string, string>> = { executor: "実行者", reviewer: "検収者" };
const STATE: Readonly<Record<string, string>> = {
  running: "実行中",
  "awaiting-review": "検収待ち",
  reviewing: "検収中",
  "awaiting-merge": "merge 待ち",
  merging: "merge 中",
  "awaiting-rerun": "再実行待ち",
  "human-waiting": "要対応",
  stopped: "停止",
  done: "完了",
  ended: "終了",
};
const CAUSE: Readonly<Record<string, string>> = {
  "time-limit": "時間の上限を超過",
  "attempt-limit": "再試行と差し戻しの回数の上限を超過",
  "basis-undecided": "根拠の論点が未決",
  "merge-failed": "merge の失敗",
  "checks-missing": "PR に CI の検査が未設定",
  "permission-required": "許可されていない操作が必要",
  "tentative-contradicted": "仮の選択肢と異なる決定か、論点の取り下げ",
};
const NEXT_ACTIONS: Readonly<Record<string, readonly string[]>> = {
  execute: ["submit --branch <ブランチ> --pull-request <URL> --verification <検証の内容>"],
  review: ["send-back --reason <理由>", "accept --head <SHA> --checks <passed か missing>"],
  merge: ["complete --merged <合格した head の SHA>"],
};

const cause = (code: string) => (code === "" ? "-" : word(CAUSE, code));

function nextCommands(holding: Holding, project: ProjectId, origin: Origin | undefined) {
  const url = origin === undefined ? "" : ` --url ${origin}`;
  const actions = ["extend --keep", ...(NEXT_ACTIONS[holding.role] ?? []), "fail --reason <理由>"];
  return actions.map((action) => {
    const [name, ...options] = action.split(" ");
    const rest = options.join(" ");
    return `  maatctl factory ${name} ${project} ${holding.task} --occupancy ${holding.occupancy.id} ${rest}${url}`;
  });
}

export function claimText(holding: Holding | undefined, project: ProjectId, origin: Origin | undefined) {
  if (holding === undefined) return "割り当てはありません\n";
  const given = (label: string, value: string) => (value === "" ? [] : [`${label}: ${cell(value)}`]);
  const basis = holding.basis.map((item) => {
    const adopted = item.adopted === undefined ? "" : `: 採用された選択肢は ${cell(item.adopted.option)} ${cell(item.adopted.label)}`;
    return `  ${cell(item.id)} [${word(DECISION_STATUS, item.status)}] ${cell(item.title)}${adopted}`;
  });
  const tentative = holding.tentative.map(
    (item) => `  ${cell(item.question)} [${word(DECISION_STATUS, item.status)}] ${cell(item.title)}: ${cell(item.option)} ${cell(item.label)}`,
  );
  const previous = holding.previous.map(
    (item) => `  ${cell(item.question)} ${cell(item.title)}: ${cell(item.option)} ${cell(item.label)} → 今の前提: ${premiseNow(item, cell)}`,
  );
  const lines = [
    `割り当て: ${word(ASSIGNMENT, holding.role)}`,
    `タスク: ${holding.task} ${cell(holding.name)}`,
    ...given("説明", holding.description),
    `占有の ID: ${holding.occupancy.id}`,
    `期限: ${time(holding.occupancy.expires_at)}`,
    `リポジトリ: ${cell(holding.repository)}`,
    ...given("ブランチ", holding.branch),
    ...given("PR", holding.pull_request),
    ...given("検証の内容", holding.verification),
    ...given("合格した head", holding.head),
    ...given("差し戻しの理由", holding.returned_reason),
    ...given("実行者の失敗の理由", holding.failed_reason),
    ...given("直前の検収か merge の失敗の理由", holding.setback),
    ...(basis.length === 0 ? ["根拠の論点: -"] : ["根拠の論点:", ...basis]),
    ...(tentative.length === 0 ? [] : ["仮の選択肢:", ...tentative]),
    ...(holding.revised ? ["ブランチの実装は、今とは異なる前提で書かれた可能性があります"] : []),
    ...(previous.length === 0 ? [] : ["以前の仮の選択肢:", ...previous]),
    "次の操作:",
    ...nextCommands(holding, project, origin),
  ];
  return `${lines.join("\n")}\n`;
}

export function writtenText(run: Run) {
  const reason = run.state === "human-waiting" ? `理由: ${cause(run.cause)}\n` : "";
  const detail = run.reason === "" ? "" : `詳細: ${cell(run.reason)}\n`;
  return `状態: ${word(STATE, run.state)}\n${reason}${detail}`;
}

export function runsText(found: RunList) {
  const halted = found.halted ? "全体停止中です。新規の割り当てを停止しています\n" : "";
  if (found.runs.length === 0) return `${halted}実行はありません\n`;
  const rows = found.runs.map((run) => [
    cell(run.task),
    cell(run.name),
    word(STATE, run.state),
    cause(run.cause),
    cell(run.reason),
    run.attempts,
    run.occupancy === undefined ? "-" : word(ROLE, run.occupancy.role),
    cell(run.occupancy?.session ?? ""),
    run.occupancy === undefined ? "-" : time(run.occupancy.expires_at),
  ]);
  return `${halted}${table([["タスク", "名称", "状態", "理由", "詳細", "回数", "役割", "セッション", "期限"], ...rows])}`;
}

export function switchedText(intake: Intake) {
  return intake.halted ? "全体停止中です。新規の割り当てを停止しています\n" : "全体停止を解除しました\n";
}

export function configuredText() {
  return "設定を更新しました\n";
}
