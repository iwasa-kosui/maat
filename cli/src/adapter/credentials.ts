import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Credentials } from "../domain/credentials.ts";
import { Failure, Message } from "../domain/failure.ts";
import { Result } from "../domain/result.ts";
import { acquireFileLock } from "./lock.ts";

const LOCK_WAIT_MS = 50;
const LOCK_ATTEMPTS = 200;

const codeOf = (error: unknown) => (error instanceof Error && "code" in error ? String(error.code) : "");
const failed = (text: string) => Result.err(Failure.of("failed", Message.of(text)));

export function credentialsPath(env: NodeJS.ProcessEnv) {
  const configured = env["XDG_CONFIG_HOME"];
  const base = configured !== undefined && isAbsolute(configured) ? configured : join(env["HOME"] || homedir(), ".config");
  return join(base, "maatctl", "credentials.json");
}

export async function readCredentials(path: string): Promise<Result<Credentials, Failure>> {
  try {
    if (!(await lstat(path)).isFile()) return failed(`${path} は通常のファイルではないため読み取りません`);
    const parsed = Credentials.parse(await readFile(path, "utf8"));
    return parsed.ok ? parsed : failed(`${path} を読み取れません。ファイルを削除して、maatctl login を実行してください`);
  } catch (error) {
    return codeOf(error) === "ENOENT" ? Result.ok(Credentials.empty()) : failed(`${path} を読み取れません（${codeOf(error)}）`);
  }
}

async function replace(path: string, credentials: Credentials) {
  const temporary = join(dirname(path), `.credentials-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, `${JSON.stringify(Credentials.toRecord(credentials), null, 2)}\n`, { flag: "wx", mode: 0o600 });
    await chmod(temporary, 0o600);
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

async function lock(path: string) {
  for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt += 1) {
    const release = await acquireFileLock(`${path}.lock`);
    if (release !== undefined) return release;
    await sleep(LOCK_WAIT_MS);
  }
  return undefined;
}

export async function updateCredentials(
  path: string,
  change: (current: Credentials) => Credentials,
): Promise<Result<void, Failure>> {
  const directory = dirname(path);
  try {
    await mkdir(dirname(directory), { recursive: true });
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);
    const release = await lock(path);
    if (release === undefined) return failed(`${path} を別の maatctl が更新中です。時間をおいて再実行してください`);
    try {
      const current = await readCredentials(path);
      if (!current.ok) return current;
      await replace(path, change(current.value));
      return Result.ok(undefined);
    } finally {
      release();
    }
  } catch (error) {
    return failed(`${path} を保存できません（${codeOf(error)}）`);
  }
}
