import type { AgentRole } from "./agent-report.ts";
import type { Brand } from "./brand.ts";
import { record } from "./catalog.ts";
import { Repository } from "./delivery.ts";
import { Json, Natural, Text, type Malformed } from "./json.ts";
import { ProjectId } from "./project-id.ts";
import { Result } from "./result.ts";
import { Target } from "./target.ts";

export type Parallel = Brand<1 | 2, "Parallel">;
export type SlotId = Brand<1 | 2, "SlotId">;
export type CheckCommand = Brand<"node --test", "CheckCommand">;
export type ClaudePath = Brand<string, "ClaudePath">;
export type Model = Brand<string, "Model">;
export type Effort = Brand<"low" | "medium" | "high", "Effort">;
export type AgentModel = Brand<Readonly<{ model: Model; effort: Effort }>, "AgentModel">;
export type FactoryConfig = Brand<
  Readonly<{
    target: Target;
    project: ProjectId;
    repository: Repository;
    maxParallel: Parallel;
    checks: readonly CheckCommand[];
    claude: ClaudePath;
    executor: AgentModel;
    reviewer: AgentModel;
  }>,
  "FactoryConfig"
>;
export type ConfigRejection = "malformed" | "remote-target" | "project" | "parallel" | "repository" | "checks" | "claude" | "model";

type AgentShape = Readonly<{ model: Text; effort: Text }>;
type ConfigShape = Readonly<{
  url: Text;
  project: Text;
  repository: Text;
  maxParallel: Natural;
  checks: readonly Text[];
  claude: Text;
  executor: AgentShape;
  reviewer: AgentShape;
}>;

const APPROVED_PROJECT = "library";
const APPROVED_REPOSITORY = "https://github.com/iwasa-kosui/maat-factory-sandbox";
const SLOTS = [1, 2] as const;
const APPROVED_CHECKS = new Set<unknown>(["node --test"]);
const EFFORTS = new Set<unknown>(["low", "medium", "high"]);
const MODEL = /^claude-[a-z0-9-]+$/;

const agent = record<AgentShape, AgentShape>({ model: Text.parse, effort: Text.parse });
const shape = record<ConfigShape, ConfigShape>({
  url: Text.parse,
  project: Text.parse,
  repository: Text.parse,
  maxParallel: Natural.parse,
  checks: (value) => Json.list(value, Text.parse),
  claude: Text.parse,
  executor: agent,
  reviewer: agent,
});

const agentModel = (given: AgentShape): Result<AgentModel, ConfigRejection> =>
  MODEL.test(given.model) && EFFORTS.has(given.effort) ? Result.ok(given as unknown as AgentModel) : Result.err("model");

export const SlotId = {
  within(limit: Parallel): readonly SlotId[] {
    return SLOTS.slice(0, limit) as readonly unknown[] as readonly SlotId[];
  },
};

export const FactoryConfig = {
  agent(config: FactoryConfig, role: AgentRole): AgentModel {
    return role === "reviewer" ? config.reviewer : config.executor;
  },

  parse(body: unknown, requested: unknown): Result<FactoryConfig, ConfigRejection> {
    const json = Json.parse(body);
    const parsed: Result<ConfigShape, Malformed> = json.ok ? shape(json.value) : json;
    if (!parsed.ok) return parsed;
    const given = parsed.value;

    const target = Target.parse(given.url);
    if (!target.ok || target.value.kind !== "local") return Result.err("remote-target");
    const project = ProjectId.parse(given.project);
    if (!project.ok || project.value !== APPROVED_PROJECT || requested !== APPROVED_PROJECT) return Result.err("project");
    const maxParallel = SLOTS.find((slot) => slot === Number(given.maxParallel));
    if (maxParallel === undefined) return Result.err("parallel");
    const repository = Repository.parse(given.repository);
    if (!repository.ok || !Repository.matches(repository.value, APPROVED_REPOSITORY)) return Result.err("repository");
    if (given.checks.length === 0 || !given.checks.every((check) => APPROVED_CHECKS.has(check))) return Result.err("checks");
    if (!given.claude.startsWith("/")) return Result.err("claude");
    const executor = agentModel(given.executor);
    if (!executor.ok) return executor;
    const reviewer = agentModel(given.reviewer);
    if (!reviewer.ok) return reviewer;

    return Result.ok({
      target: target.value,
      project: project.value,
      repository: repository.value,
      maxParallel: maxParallel as unknown as Parallel,
      checks: given.checks as readonly unknown[] as readonly CheckCommand[],
      claude: given.claude as unknown as ClaudePath,
      executor: executor.value,
      reviewer: reviewer.value,
    } as FactoryConfig);
  },
};
