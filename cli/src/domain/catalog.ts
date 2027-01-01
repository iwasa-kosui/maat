import type { Brand } from "./brand.ts";
import { Fields, Json, Natural, Text, type Malformed, type Parser, type Parsers } from "./json.ts";
import { Result } from "./result.ts";

type ProjectShape = Readonly<{ id: Text; name: Text; createdAt: Natural }>;
type QuestionSummaryShape = Readonly<{ id: Text; title: Text; status: Text }>;
type OptionShape = Readonly<{ id: Text; label: Text; assessments: readonly Text[]; evidence: readonly Text[] }>;
type AssumptionShape = Readonly<{ statement: Text; word: Text }>;
type ResolutionShape = Readonly<{ option: Text; label: Text; reason: Text; accepted: Text }>;
type QuestionShape = Readonly<{
  id: Text;
  title: Text;
  status: Text;
  requirement: Text;
  criteria: readonly Text[];
  options: readonly Option[];
  assumptions: readonly Assumption[];
  resolution: Resolution | undefined;
  draft: Resolution | undefined;
  cause: Text;
  withdrawn: Text;
}>;
type EpicShape = Readonly<{ id: Text; name: Text }>;
type TaskShape = Readonly<{
  id: Text;
  name: Text;
  status: Text;
  assignee: Text;
  start: Text;
  due: Text;
  priority: Text;
  sprint: Text;
  epic: Epic | undefined;
}>;

export type Project = Brand<ProjectShape, "Project">;
export type QuestionSummary = Brand<QuestionSummaryShape, "QuestionSummary">;
export type Option = Brand<OptionShape, "Option">;
export type Assumption = Brand<AssumptionShape, "Assumption">;
export type Resolution = Brand<ResolutionShape, "Resolution">;
export type Question = Brand<QuestionShape, "Question">;
export type Epic = Brand<EpicShape, "Epic">;
export type Task = Brand<TaskShape, "Task">;
export type Received<T> = Brand<Readonly<{ value: T; raw: unknown }>, "Received">;

export const record = <S, T extends S>(parsers: Parsers<S>) => (value: unknown) => Json.record<S>(value, parsers) as Result<T, Malformed>;
export const list = <T>(item: Parser<T>) => (value: unknown) => Json.list(value, item);
export const optional = <T>(parse: Parser<T>) => (value: unknown): Result<T | undefined, Malformed> =>
  value === null || value === undefined ? Result.ok(undefined) : parse(value);

const project = record<ProjectShape, Project>({ id: Text.parse, name: Text.parse, createdAt: Natural.parse });
const summary = record<QuestionSummaryShape, QuestionSummary>({ id: Text.parse, title: Text.parse, status: Text.parse });
const option = record<OptionShape, Option>({
  id: Text.parse,
  label: Text.parse,
  assessments: list(Text.parse),
  evidence: list(Text.parse),
});
const assumption = record<AssumptionShape, Assumption>({ statement: Text.parse, word: Text.parse });
const resolution = record<ResolutionShape, Resolution>({
  option: Text.parse,
  label: Text.parse,
  reason: Text.parse,
  accepted: Text.parse,
});
const question = record<QuestionShape, Question>({
  id: Text.parse,
  title: Text.parse,
  status: Text.parse,
  requirement: Text.parse,
  criteria: list(Text.parse),
  options: list(option),
  assumptions: list(assumption),
  resolution: optional(resolution),
  draft: optional(resolution),
  cause: Text.parse,
  withdrawn: Text.parse,
});
const epic = record<EpicShape, Epic>({ id: Text.parse, name: Text.parse });
const task = record<TaskShape, Task>({
  id: Text.parse,
  name: Text.parse,
  status: Text.parse,
  assignee: Text.parse,
  start: Text.parse,
  due: Text.parse,
  priority: Text.parse,
  sprint: Text.parse,
  epic: optional(epic),
});

type Member = "projects" | "project" | "questions" | "question" | "tasks";

function member<T>(body: unknown, key: Member, parse: Parser<T>): Result<Received<T>, Malformed> {
  const json = Json.parse(body);
  if (!json.ok) return json;
  const fields = Fields.parse(json.value);
  if (!fields.ok) return fields;
  const raw = fields.value[key];
  const parsed = parse(raw);
  return parsed.ok ? Result.ok({ value: parsed.value, raw } as Received<T>) : parsed;
}

export const Catalog = {
  projects(body: unknown): Result<Received<readonly Project[]>, Malformed> {
    return member(body, "projects", list(project));
  },
  created(body: unknown): Result<Received<Project>, Malformed> {
    return member(body, "project", project);
  },
  questions(body: unknown): Result<Received<readonly QuestionSummary[]>, Malformed> {
    return member(body, "questions", list(summary));
  },
  question(body: unknown): Result<Received<Question>, Malformed> {
    return member(body, "question", question);
  },
  tasks(body: unknown): Result<Received<readonly Task[]>, Malformed> {
    return member(body, "tasks", list(task));
  },
};
