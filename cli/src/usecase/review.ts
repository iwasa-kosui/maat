import { readDirectory } from "../adapter/files.ts";
import { renderDiff, type Color } from "../adapter/git-diff.ts";
import type { Api, Snapshot } from "../adapter/http.ts";
import { Comparison, VersionCheck } from "../domain/comparison.ts";
import { Failure, Message } from "../domain/failure.ts";
import type { Manifest } from "../domain/manifest.ts";
import { Result } from "../domain/result.ts";
import type { SourceSet } from "../domain/sources.ts";
import type { Target } from "../domain/target.ts";
import { connectionTo, type Locator } from "./connection.ts";

export type ReviewRequest = Readonly<{
  directory: string;
  locator: Locator;
  color: Color;
  connect: (target: Target) => Api;
}>;

export type Review = Readonly<{
  directory: string;
  manifest: Manifest;
  api: Api;
  local: SourceSet;
  server: Snapshot;
  comparison: Comparison;
  version: VersionCheck;
  patch: string;
}>;

export async function review(request: ReviewRequest): Promise<Result<Review, Failure>> {
  const { directory, color } = request;
  const found = await readDirectory(directory);
  if (!found.ok) return found;
  const { record, local } = found.value;
  if (record.kind === "absent") {
    return Result.err(Failure.of("failed", Message.of(`${directory} に記録がありません。maatctl pull で取得してください`)));
  }
  const { manifest } = record;
  const target = connectionTo(request.locator, manifest.target);
  if (!target.ok) return target;
  const api = request.connect(target.value);
  const server = await api.sources(manifest.project);
  if (!server.ok) return server;
  const comparison = Comparison.of(manifest, local, server.value.sources);
  const entries = comparison.changed.flatMap((name) => {
    const mine = local[name];
    return mine ? { name, before: server.value.sources[name]?.text, after: mine.text } : [];
  });
  const patch = await renderDiff(entries, color);
  if (!patch.ok) return patch;
  const version = VersionCheck.of(manifest.version, server.value.version);
  return Result.ok({ directory, manifest, api, local, server: server.value, comparison, version, patch: patch.value });
}
