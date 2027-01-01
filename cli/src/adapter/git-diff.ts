import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Failure, Message } from "../domain/failure.ts";
import { Result } from "../domain/result.ts";
import type { SourceName, SourceText } from "../domain/sources.ts";
import { DisplayText } from "../domain/text.ts";

export type DiffEntry = Readonly<{ name: SourceName; before: SourceText | undefined; after: SourceText }>;
export type Color = "always" | "never";

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

const failed = (text: string) => Result.err(Failure.of("failed", Message.of(text)));

function environment(root: string) {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) if (!key.startsWith("GIT_")) env[key] = value;
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_GLOBAL = devNull;
  env.GIT_CEILING_DIRECTORIES = dirname(root);
  return env;
}

function compare(root: string, before: string, after: string, color: Color): Promise<Result<string, Failure>> {
  const args = ["-c", `core.attributesFile=${devNull}`, "diff", "--no-index", "--no-ext-diff", "--no-textconv", "--no-prefix"];
  args.push(color === "always" ? "--color=always" : "--no-color", "--", before, after);
  const options = { cwd: root, env: environment(root), maxBuffer: MAX_OUTPUT_BYTES, timeout: TIMEOUT_MS };
  return new Promise((resolve) => {
    execFile("git", args, options, (error, stdout) => {
      if (!error || error.code === 1) return resolve(Result.ok(stdout));
      resolve(failed(error.code === "ENOENT" ? "git が見つかりません" : "git diff の実行に失敗しました"));
    });
  });
}

export async function renderDiff(entries: readonly DiffEntry[], color: Color): Promise<Result<string, Failure>> {
  if (entries.length === 0) return Result.ok("");
  let root: string | undefined;
  try {
    root = await mkdtemp(join(tmpdir(), "maatctl-"));
    await mkdir(join(root, "server"));
    await mkdir(join(root, "local"));
    const patches: string[] = [];
    for (const { name, before, after } of entries) {
      await writeFile(join(root, "local", name), DisplayText.visible(after));
      if (before !== undefined) await writeFile(join(root, "server", name), DisplayText.visible(before));
      const patch = await compare(root, before === undefined ? "/dev/null" : `server/${name}`, `local/${name}`, color);
      if (!patch.ok) return patch;
      patches.push(patch.value);
    }
    return Result.ok(patches.join(""));
  } catch {
    return failed("差分の作成に失敗しました");
  } finally {
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  }
}
