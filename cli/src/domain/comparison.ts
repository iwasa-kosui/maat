import type { Brand } from "./brand.ts";
import type { Manifest, ServerVersion, Version } from "./manifest.ts";
import { SOURCE_NAMES, type SourceName, type SourceSet } from "./sources.ts";

type ComparisonShape = Readonly<{
  changed: readonly SourceName[];
  deleted: readonly SourceName[];
  serverOnly: readonly SourceName[];
}>;
type VersionCheckShape =
  | Readonly<{ kind: "current"; version: Version }>
  | Readonly<{ kind: "moved"; recorded: Version; server: Version }>
  | Readonly<{ kind: "unrecorded" }>
  | Readonly<{ kind: "unverifiable" }>;

export type Comparison = Brand<ComparisonShape, "Comparison">;
export type VersionCheck = Brand<VersionCheckShape, "VersionCheck">;

const comparisonOf = (shape: ComparisonShape) => shape as Comparison;
const checkOf = (shape: VersionCheckShape) => shape as VersionCheck;

export const Comparison = {
  of(manifest: Manifest, local: SourceSet, server: SourceSet): Comparison {
    const missing = SOURCE_NAMES.filter((name) => !local[name] && server[name]);
    return comparisonOf({
      changed: SOURCE_NAMES.filter((name) => local[name] && local[name].digest !== server[name]?.digest),
      deleted: missing.filter((name) => manifest.digests[name] !== undefined),
      serverOnly: missing.filter((name) => manifest.digests[name] === undefined),
    });
  },

  difference(comparison: Comparison): "none" | "some" {
    return comparison.changed.length + comparison.deleted.length + comparison.serverOnly.length === 0 ? "none" : "some";
  },
};

export const VersionCheck = {
  of(recorded: ServerVersion, server: ServerVersion): VersionCheck {
    if (server.kind === "unversioned") return checkOf({ kind: "unverifiable" });
    if (recorded.kind === "unversioned") return checkOf({ kind: "unrecorded" });
    if (recorded.version === server.version) return checkOf({ kind: "current", version: server.version });
    return checkOf({ kind: "moved", recorded: recorded.version, server: server.version });
  },
};
