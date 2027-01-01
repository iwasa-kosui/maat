import { readDirectory, writeDirectory } from "../adapter/files.ts";
import type { Api } from "../adapter/http.ts";
import type { Failure } from "../domain/failure.ts";
import type { ProjectId } from "../domain/project-id.ts";
import { PullPlan, type PullMode } from "../domain/pull.ts";
import { Result } from "../domain/result.ts";
import type { Target } from "../domain/target.ts";
import { connectionTo, type Locator } from "./connection.ts";

export type PullRequest = Readonly<{
  project: ProjectId;
  directory: string;
  mode: PullMode;
  locator: Locator;
  connect: (target: Target) => Api;
}>;

export type Pulled = Readonly<{ target: Target; plan: PullPlan }>;

export async function pull(request: PullRequest): Promise<Result<Pulled, Failure>> {
  const { project, directory, mode } = request;
  const found = await readDirectory(directory);
  if (!found.ok) return found;
  const { record, local } = found.value;
  const target = connectionTo(request.locator, record.kind === "recorded" ? record.manifest.target : undefined);
  if (!target.ok) return target;
  const server = await request.connect(target.value).sources(project);
  if (!server.ok) return server;
  const { sources, version } = server.value;
  let plan = PullPlan.decide({ record, target: target.value, project, local, server: sources, version, mode });
  if (plan.kind === "apply") {
    const latest = await readDirectory(directory);
    if (!latest.ok) return latest;
    plan = PullPlan.revalidate(plan, local, latest.value.local);
  }
  if (plan.kind === "apply") {
    const written = await writeDirectory(directory, plan.writes, plan.manifest);
    if (!written.ok) return written;
  }
  return Result.ok({ target: target.value, plan });
}
