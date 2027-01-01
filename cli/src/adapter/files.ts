import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Failure, Message } from "../domain/failure.ts";
import { Json } from "../domain/json.ts";
import { DirectoryRecord, Manifest } from "../domain/manifest.ts";
import { Result } from "../domain/result.ts";
import { SOURCE_NAMES, SourceSet, SourceText, type SourceFile } from "../domain/sources.ts";
import { sourceFile } from "./digest.ts";

export const MANIFEST_NAME = ".maatctl.json";

export type WorkingDirectory = Readonly<{ record: DirectoryRecord; local: SourceSet }>;

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

class Rejected extends Error {}

const codeOf = (error: unknown) => (error instanceof Error && "code" in error ? String(error.code) : "");

async function guarded<T>(directory: string, action: () => Promise<T>): Promise<Result<T, Failure>> {
  try {
    return Result.ok(await action());
  } catch (error) {
    const text = error instanceof Rejected ? error.message : `${directory} のファイル操作に失敗しました（${codeOf(error)}）`;
    return Result.err(Failure.of("failed", Message.of(text)));
  }
}

async function inspect(path: string) {
  let found;
  try {
    found = await lstat(path);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return "absent";
    throw error;
  }
  if (found.isSymbolicLink()) throw new Rejected(`${path} はシンボリックリンクのため扱えません`);
  if (!found.isFile()) throw new Rejected(`${path} は通常のファイルではありません`);
  return "file";
}

async function readText(path: string) {
  if ((await inspect(path)) === "absent") return undefined;
  const bytes = await readFile(path);
  try {
    return decoder.decode(bytes);
  } catch {
    throw new Rejected(`${path} は UTF-8 ではありません`);
  }
}

async function readRecord(directory: string) {
  const path = join(directory, MANIFEST_NAME);
  const text = await readText(path);
  if (text === undefined) return DirectoryRecord.absent();
  const json = Json.parse(text);
  const manifest = json.ok ? Manifest.parse(json.value) : json;
  if (!manifest.ok) throw new Rejected(`記録ファイル ${path} を読み取れません`);
  return DirectoryRecord.recorded(manifest.value);
}

async function readSources(directory: string) {
  const files: SourceFile[] = [];
  for (const name of SOURCE_NAMES) {
    const found = await readText(join(directory, name));
    if (found === undefined) continue;
    const text = SourceText.parse(found);
    if (!text.ok) throw new Rejected(`${join(directory, name)} を読み取れません`);
    files.push(sourceFile(name, text.value));
  }
  return SourceSet.of(files);
}

export function readDirectory(directory: string): Promise<Result<WorkingDirectory, Failure>> {
  return guarded(directory, async () => {
    try {
      if (!(await stat(directory)).isDirectory()) throw new Rejected(`${directory} はディレクトリではありません`);
    } catch (error) {
      if (codeOf(error) !== "ENOENT") throw error;
    }
    return { record: await readRecord(directory), local: await readSources(directory) };
  });
}

async function modeOf(path: string) {
  return (await inspect(path)) === "absent" ? undefined : (await lstat(path)).mode & 0o777;
}

async function replace(directory: string, name: string, text: string) {
  const destination = join(directory, name);
  const temporary = join(directory, `.maatctl-${randomUUID()}.tmp`);
  const mode = await modeOf(destination);
  try {
    await writeFile(temporary, text, { flag: "wx", mode: mode === undefined ? 0o666 : 0o600 });
    // 作成時の mode は umask の影響を受けるので、元の権限は作成後に指定する
    if (mode !== undefined) await chmod(temporary, mode);
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
}

export function writeDirectory(directory: string, files: readonly SourceFile[], manifest: Manifest): Promise<Result<void, Failure>> {
  return guarded(directory, async () => {
    await mkdir(directory, { recursive: true });
    for (const name of [...files.map((file) => file.name), MANIFEST_NAME]) await inspect(join(directory, name));
    for (const file of files) await replace(directory, file.name, file.text);
    await replace(directory, MANIFEST_NAME, `${JSON.stringify(Manifest.toRecord(manifest), null, 2)}\n`);
  });
}
