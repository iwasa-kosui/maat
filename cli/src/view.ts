import type { Project, Question, QuestionSummary, Resolution, Task } from "./domain/catalog.ts";
import type { Comparison, VersionCheck } from "./domain/comparison.ts";
import type { Holder, Purpose } from "./domain/credentials.ts";
import type { Manifest } from "./domain/manifest.ts";
import type { PullPlan } from "./domain/pull.ts";
import type { PushPlan, Settlement } from "./domain/push.ts";
import type { SourceFile, SourceName } from "./domain/sources.ts";
import type { Origin, Target } from "./domain/target.ts";
import { DisplayText } from "./domain/text.ts";

export const DECISION_STATUS: Readonly<Record<string, string>> = {
  considering: "検討中",
  drafted: "決定案",
  decided: "決定済み",
  "needs-review": "要見直し",
  withdrawn: "取り下げ",
};
const TASK_STATUS: Readonly<Record<string, string>> = {
  "not-started": "未着手",
  "in-progress": "進行中",
  done: "完了",
  cancelled: "中止",
};
const PRIORITY: Readonly<Record<string, string>> = { highest: "最優先", high: "高", medium: "中", low: "低" };

export const cell = (value: unknown) => DisplayText.line(value) || "-";
export const word = (words: Readonly<Record<string, string>>, code: string) => (Object.hasOwn(words, code) ? words[code] : cell(code));
export const table = (rows: readonly (readonly unknown[])[]) => rows.map((row) => `${row.join("\t")}\n`).join("");
const names = (list: readonly SourceName[]) => list.join(", ");
const fileNames = (files: readonly SourceFile[]) => names(files.map((file) => file.name));

export function time(epoch: number) {
  const date = new Date(epoch);
  return Number.isNaN(date.getTime()) ? "-" : date.toISOString();
}

const usage = (purpose: Purpose) => (purpose === "supervisor" ? "監督プロセス用の" : "");

export function savedText(origin: Origin, purpose: Purpose, holder: Holder, path: string) {
  const kind = holder.kind === "agent" ? `エージェント用、対象: ${cell(holder.project)}` : "本人用";
  const location = purpose === "supervisor" ? `保存先: ${cell(path)}\n` : "";
  return `${origin} の${usage(purpose)}アクセストークンを保存しました（${kind}）\n${location}`;
}

export function scopeText(holder: Holder) {
  if (holder.kind !== "agent") return "";
  return `このトークンの対象のプロジェクトは ${cell(holder.project)} です。監督プロセスは、設定の project が異なる場合はこのトークンを使いません\n`;
}

export function limitedText(origin: Origin) {
  return `このトークンはエージェント用です。プロジェクトの一覧・作成と実行の停止・再開は実行できません。監督プロセスで使う値であれば、maatctl logout --url ${origin} で削除して maatctl login --supervisor --url ${origin} で保存してください\n`;
}

export function removedText(origin: Origin, purpose: Purpose, removed: "removed" | "absent") {
  if (removed === "absent") return `${origin} に保存した${usage(purpose)}アクセストークンはありません\n`;
  return `${origin} に保存した${usage(purpose)}アクセストークンを削除しました。サーバーで無効にするには ${origin}/tokens で失効させてください\n`;
}

export function projectsText(projects: readonly Project[]) {
  if (projects.length === 0) return "プロジェクトはありません\n";
  return table([
    ["ID", "名称", "作成日時"],
    ...projects.map((project) => [cell(project.id), cell(project.name), time(project.createdAt)]),
  ]);
}

export function questionsText(questions: readonly QuestionSummary[]) {
  if (questions.length === 0) return "論点はありません\n";
  return table([
    ["ID", "状態", "論点"],
    ...questions.map((question) => [cell(question.id), word(DECISION_STATUS, question.status), cell(question.title)]),
  ]);
}

function decision(heading: string, resolution: Resolution | undefined) {
  if (!resolution) return [];
  return [
    `${heading}:`,
    `  採用案: ${cell(resolution.label)}`,
    `  採用理由: ${cell(resolution.reason)}`,
    `  デメリット: ${cell(resolution.accepted)}`,
  ];
}

export function questionText(question: Question) {
  const lines = [
    `${cell(question.id)} ${cell(question.title)}`,
    `状態: ${word(DECISION_STATUS, question.status)}`,
    `要求: ${cell(question.requirement)}`,
  ];
  if (question.criteria.length > 0) lines.push("評価基準:", ...question.criteria.map((item) => `  ${cell(item)}`));
  if (question.options.length > 0) lines.push("選択肢:");
  for (const option of question.options) {
    lines.push(`  ${cell(option.id)} ${cell(option.label)}`);
    lines.push(...option.assessments.map((item) => `    評価: ${cell(item)}`));
    lines.push(...option.evidence.map((item) => `    根拠: ${cell(item)}`));
  }
  if (question.assumptions.length > 0) {
    lines.push("前提条件:", ...question.assumptions.map((item) => `  [${cell(item.word)}] ${cell(item.statement)}`));
  }
  lines.push(...decision("決定事項", question.resolution), ...decision("決定案", question.draft));
  if (question.cause !== "") lines.push(`見直しの理由: ${cell(question.cause)}`);
  if (question.withdrawn !== "") lines.push(`取り下げの理由: ${cell(question.withdrawn)}`);
  return `${lines.join("\n")}\n`;
}

export function tasksText(tasks: readonly Task[]) {
  if (tasks.length === 0) return "タスクはありません\n";
  return table([
    ["ID", "状態", "担当者", "開始日", "期限", "優先度", "スプリント", "エピック", "名称"],
    ...tasks.map((task) => [
      cell(task.id),
      word(TASK_STATUS, task.status),
      cell(task.assignee),
      cell(task.start),
      cell(task.due),
      task.priority === "" ? "-" : word(PRIORITY, task.priority),
      cell(task.sprint),
      cell(task.epic?.name ?? ""),
      cell(task.name),
    ]),
  ]);
}

export function readyTasksText(tasks: readonly Task[]) {
  return tasks.length === 0 ? "着手できるタスクはありません\n" : tasksText(tasks);
}

const destination = (target: Target, project: string) => `接続先: ${target.origin}\nプロジェクト: ${project}\n`;

export function reviewHeading(target: Target, manifest: Manifest) {
  return destination(target, manifest.project);
}

export function reviewWarnings(comparison: Comparison, version: VersionCheck) {
  const lines: string[] = [];
  if (comparison.deleted.length > 0) {
    lines.push(`手元で削除されたファイルがあります: ${names(comparison.deleted)}。API ではファイルを削除できません`);
  }
  if (comparison.serverOnly.length > 0) lines.push(`サーバーにだけあるファイルがあります: ${names(comparison.serverOnly)}`);
  if (version.kind === "moved") {
    lines.push(`書き出し後にサーバーの内容が更新されています（記録の版 ${version.recorded}、サーバーの版 ${version.server}）`);
  }
  return lines.map((line) => `${line}\n`).join("");
}

export function pulledText(directory: string, target: Target, plan: Extract<PullPlan, { kind: "apply" }>) {
  const { manifest, writes, localOnly } = plan;
  const lines = [
    `${directory} に書き出しました`,
    writes.length > 0 ? `更新したファイル: ${fileNames(writes)}` : "更新したファイルはありません",
  ];
  if (localOnly.length > 0) lines.push(`サーバーにないファイルが手元にあります: ${names(localOnly)}。push の送信対象になります`);
  lines.push(
    manifest.version.kind === "versioned"
      ? `版: ${manifest.version.version}`
      : "サーバーの版を取得できないため、この記録からは push できません",
  );
  return `${destination(target, manifest.project)}${lines.join("\n")}\n`;
}

export function pullRefusalText(plan: Exclude<PullPlan, { kind: "apply" }>) {
  if (plan.kind === "foreign-record") {
    const { target, project } = plan.recorded;
    return `このディレクトリには別の接続先かプロジェクトの記録があります（${target.origin} の ${project}）。別のディレクトリを指定してください`;
  }
  if (plan.kind === "touched") {
    return `実行中に手元のファイルが変更されました: ${names(plan.names)}。何も書き込まずに中止しました。変更内容を確認してから、再度実行してください`;
  }
  return `手元で変更されたファイルか記録のないファイルがあります: ${names(plan.conflicts)}。何も書き込まずに中止しました。上書きするには --force を指定してください`;
}

export function refetchGuidance(project: string, directory: string) {
  return `手元の変更を別の場所に保存してから maatctl pull ${project} ${directory} --force で取得し直してください。取得後に変更を反映して push を実行してください`;
}

export function pushRefusalText(plan: PushPlan, project: string, directory: string) {
  const guidance = refetchGuidance(project, directory);
  switch (plan.kind) {
    case "unrecorded":
      return `記録に版がないため、送信を中止しました。maatctl pull ${project} ${directory} で取得し直してください。手元に変更がある場合は、別の場所に保存してから --force を指定してください`;
    case "unverifiable":
      return "サーバーが版の照合に対応していないか、版を確認できない状態のため送信を中止しました";
    case "stale":
      return `書き出し後にサーバーの内容が更新されているため送信を中止しました（記録の版 ${plan.recorded}、サーバーの版 ${plan.server}）\n${guidance}`;
    case "deleted":
      return `手元にないファイルがあるため、送信を中止しました: ${names(plan.names)}。API ではファイルを削除できません\n${guidance}`;
    default:
      return "";
  }
}

export function previewText(files: readonly SourceFile[]) {
  return `送信対象: ${fileNames(files)}\n送信していません。送信するには --yes を指定してください\n`;
}

export function settledText(files: readonly SourceFile[], settlement: Settlement, guidance: string) {
  const lines = [`送信しました: ${fileNames(files)}`];
  if (settlement.rewritten.length > 0) lines.push(`サーバーが書き換えたファイル: ${names(settlement.rewritten)}`);
  if (settlement.kind === "keep") {
    lines.push(`送信中に手元のファイルが変更されました: ${names(settlement.touched)}`, "手元のファイルと記録は更新していません", guidance);
  } else {
    const { version } = settlement.manifest;
    lines.push(version.kind === "versioned" ? `手元の記録を版 ${version.version} に更新しました` : "手元の記録を更新しました");
  }
  return `${lines.join("\n")}\n`;
}
