import type { Brand } from "./brand.ts";
import { Fields, Natural, type Malformed } from "./json.ts";
import { ProjectId } from "./project-id.ts";
import { Result } from "./result.ts";
import { Sha256, SourceName, SourceSet } from "./sources.ts";
import { Target, type Origin } from "./target.ts";

export type Version = Brand<number, "Version">;
export type ServerVersion = Brand<
  Readonly<{ kind: "versioned"; version: Version }> | Readonly<{ kind: "unversioned" }>,
  "ServerVersion"
>;
export type Digests = Readonly<Partial<Record<SourceName, Sha256>>>;
export type Manifest = Brand<
  Readonly<{ target: Target; project: ProjectId; version: ServerVersion; digests: Digests }>,
  "Manifest"
>;
export type DirectoryRecord = Brand<
  Readonly<{ kind: "absent" }> | Readonly<{ kind: "recorded"; manifest: Manifest }>,
  "DirectoryRecord"
>;
export type ManifestRecord = Brand<
  Readonly<{ url: Origin; project: ProjectId; version: Version | null; files: Digests }>,
  "ManifestRecord"
>;

const malformed = Result.err<Malformed>("malformed");
const unversioned = () => ({ kind: "unversioned" }) as ServerVersion;
const versioned = (version: Version) => ({ kind: "versioned", version }) as ServerVersion;

export const ServerVersion = {
  fromHeader(header: unknown): Result<ServerVersion, Malformed> {
    if (header === null || header === undefined) return Result.ok(unversioned());
    if (typeof header !== "string" || !/^\d+$/.test(header)) return malformed;
    const parsed = Natural.parse(Number(header));
    return parsed.ok ? Result.ok(versioned(Number(parsed.value) as Version)) : parsed;
  },

  fromRecord(value: unknown): Result<ServerVersion, Malformed> {
    if (value === null) return Result.ok(unversioned());
    const parsed = Natural.parse(value);
    return parsed.ok ? Result.ok(versioned(Number(parsed.value) as Version)) : parsed;
  },
};

function parseDigests(input: unknown): Result<Digests, Malformed> {
  const fields = Fields.parse(input);
  if (!fields.ok) return fields;
  const parsed: [SourceName, Sha256][] = [];
  for (const [name, value] of Object.entries(fields.value)) {
    const digest = Sha256.parse(value);
    if (!SourceName.is(name) || !digest.ok) return malformed;
    parsed.push([name, digest.value]);
  }
  return Result.ok(Object.fromEntries(parsed) as Digests);
}

export const Manifest = {
  of(target: Target, project: ProjectId, version: ServerVersion, sources: SourceSet): Manifest {
    const digests = Object.fromEntries(SourceSet.files(sources).map((file) => [file.name, file.digest])) as Digests;
    return { target, project, version, digests } as Manifest;
  },

  parse(input: unknown): Result<Manifest, Malformed> {
    const fields = Fields.parse(input);
    if (!fields.ok) return fields;
    const target = Target.parse(fields.value.url);
    const project = ProjectId.parse(fields.value.project);
    const version = ServerVersion.fromRecord(fields.value.version);
    const digests = parseDigests(fields.value.files);
    if (!target.ok || !project.ok || !version.ok || !digests.ok) return malformed;
    return Result.ok({ target: target.value, project: project.value, version: version.value, digests: digests.value } as Manifest);
  },

  toRecord(manifest: Manifest): ManifestRecord {
    const { target, project, version, digests } = manifest;
    return {
      url: target.origin,
      project,
      version: version.kind === "versioned" ? version.version : null,
      files: digests,
    } as ManifestRecord;
  },
};

export const DirectoryRecord = {
  absent(): DirectoryRecord {
    return { kind: "absent" } as DirectoryRecord;
  },
  recorded(manifest: Manifest): DirectoryRecord {
    return { kind: "recorded", manifest } as DirectoryRecord;
  },
};
