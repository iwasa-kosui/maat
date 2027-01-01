import type { Brand } from "./brand.ts";
import { Manifest, type DirectoryRecord, type ServerVersion } from "./manifest.ts";
import type { ProjectId } from "./project-id.ts";
import { SOURCE_NAMES, SourceSet, type SourceFile, type SourceName } from "./sources.ts";
import type { Target } from "./target.ts";

export type PullMode = "protect" | "force";
type PullPlanShape =
  | Readonly<{ kind: "foreign-record"; recorded: Manifest }>
  | Readonly<{ kind: "blocked"; conflicts: readonly SourceName[] }>
  | Readonly<{ kind: "touched"; names: readonly SourceName[] }>
  | Readonly<{ kind: "apply"; writes: readonly SourceFile[]; manifest: Manifest; localOnly: readonly SourceName[] }>;

export type PullPlan = Brand<PullPlanShape, "PullPlan">;

const planOf = (shape: PullPlanShape) => shape as PullPlan;

export type PullInput = Readonly<{
  record: DirectoryRecord;
  target: Target;
  project: ProjectId;
  local: SourceSet;
  server: SourceSet;
  version: ServerVersion;
  mode: PullMode;
}>;

export const PullPlan = {
  revalidate(plan: PullPlan, decidedOn: SourceSet, current: SourceSet): PullPlan {
    const names = SourceSet.differing(decidedOn, current);
    return names.length > 0 ? planOf({ kind: "touched", names }) : plan;
  },

  decide(input: PullInput): PullPlan {
    const { record, target, project, local, server, version, mode } = input;
    const recorded = record.kind === "recorded" ? record.manifest : undefined;
    if (recorded && (recorded.target.origin !== target.origin || recorded.project !== project)) {
      return planOf({ kind: "foreign-record", recorded });
    }
    const conflicts = SOURCE_NAMES.filter((name) => {
      const mine = local[name];
      if (!mine) return false;
      const theirs = server[name];
      return !theirs || (theirs.digest !== mine.digest && recorded?.digests[name] !== mine.digest);
    });
    if (mode === "protect" && conflicts.length > 0) return planOf({ kind: "blocked", conflicts });
    return planOf({
      kind: "apply",
      writes: SOURCE_NAMES.flatMap((name) => {
        const theirs = server[name];
        return theirs && theirs.digest !== local[name]?.digest ? theirs : [];
      }),
      manifest: Manifest.of(target, project, version, server),
      localOnly: SOURCE_NAMES.filter((name) => local[name] && !server[name]),
    });
  },
};
