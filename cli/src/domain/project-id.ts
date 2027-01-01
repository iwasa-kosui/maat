import type { Brand } from "./brand.ts";
import { Result } from "./result.ts";

export type ProjectId = Brand<string, "ProjectId">;

const PATTERN = /^[a-z][a-z0-9-]{0,39}$/;

export const ProjectId = {
  parse(input: unknown): Result<ProjectId, "invalid-project-id"> {
    return typeof input === "string" && PATTERN.test(input) ? Result.ok(input as ProjectId) : Result.err("invalid-project-id");
  },
};
