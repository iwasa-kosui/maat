import type { Brand } from "./brand.ts";
import { Comparison, type VersionCheck } from "./comparison.ts";
import type { FailureCategory } from "./failure.ts";
import { Manifest, type ServerVersion, type Version } from "./manifest.ts";
import { SourceSet, type SourceFile, type SourceName } from "./sources.ts";

export type Consent = "preview" | "confirmed";
type PushPlanShape =
  | Readonly<{ kind: "unrecorded" }>
  | Readonly<{ kind: "unverifiable" }>
  | Readonly<{ kind: "unchanged" }>
  | Readonly<{ kind: "stale"; recorded: Version; server: Version }>
  | Readonly<{ kind: "deleted"; names: readonly SourceName[] }>
  | Readonly<{ kind: "preview"; files: readonly SourceFile[] }>
  | Readonly<{ kind: "send"; files: readonly SourceFile[]; expected: Version }>;

export type PushPlan = Brand<PushPlanShape, "PushPlan">;

const planOf = (shape: PushPlanShape) => shape as PushPlan;

export type PushInput = Readonly<{
  local: SourceSet;
  comparison: Comparison;
  version: VersionCheck;
  consent: Consent;
}>;

export const PushPlan = {
  decide(input: PushInput): PushPlan {
    const { local, comparison, version, consent } = input;
    if (version.kind === "unrecorded" || version.kind === "unverifiable") return planOf({ kind: version.kind });
    if (Comparison.difference(comparison) === "none") return planOf({ kind: "unchanged" });
    if (version.kind === "moved") return planOf({ kind: "stale", recorded: version.recorded, server: version.server });
    const missing = [...comparison.deleted, ...comparison.serverOnly];
    if (missing.length > 0) return planOf({ kind: "deleted", names: missing });
    const files = SourceSet.files(local).filter((file) => comparison.changed.includes(file.name));
    if (consent === "preview") return planOf({ kind: "preview", files });
    return planOf({ kind: "send", files, expected: version.version });
  },

  refusal(plan: PushPlan): FailureCategory | undefined {
    if (plan.kind === "stale") return "conflict";
    return plan.kind === "unrecorded" || plan.kind === "unverifiable" || plan.kind === "deleted" ? "failed" : undefined;
  },
};

type SettlementShape =
  | Readonly<{ kind: "update"; writes: readonly SourceFile[]; manifest: Manifest; rewritten: readonly SourceName[] }>
  | Readonly<{ kind: "keep"; touched: readonly SourceName[]; rewritten: readonly SourceName[] }>;

export type Settlement = Brand<SettlementShape, "Settlement">;

const settlementOf = (shape: SettlementShape) => shape as Settlement;

export type SettlementInput = Readonly<{
  manifest: Manifest;
  sent: SourceSet;
  current: SourceSet;
  server: SourceSet;
  version: ServerVersion;
}>;

export const Settlement = {
  // 送信中に手元が変わったときは記録の版を進めない。次の push が競合として止まり、上書きを防げる
  after(input: SettlementInput): Settlement {
    const { manifest, sent, current, server, version } = input;
    const rewritten = SourceSet.files(server)
      .filter((file) => sent[file.name]?.digest !== file.digest)
      .map((file) => file.name);
    const touched = SourceSet.differing(sent, current);
    if (touched.length > 0) return settlementOf({ kind: "keep", touched, rewritten });
    return settlementOf({
      kind: "update",
      writes: SourceSet.files(server).filter((file) => current[file.name]?.digest !== file.digest),
      manifest: Manifest.of(manifest.target, manifest.project, version, server),
      rewritten,
    });
  },
};
