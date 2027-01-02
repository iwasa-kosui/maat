import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { Credentials } from "../domain/credentials.ts";
import { Failure, Message } from "../domain/failure.ts";
import { Result } from "../domain/result.ts";
import { inherited } from "./process.ts";

export const TOKEN_VARIABLE = "MAAT_TOKEN";

const codeOf = (error: unknown) => (error instanceof Error && "code" in error ? String(error.code) : "");
const failed = (text: string) => Result.err(Failure.of("failed", Message.of(text)));

export const withoutToken = (env: NodeJS.ProcessEnv) => inherited(env, (name) => name === TOKEN_VARIABLE);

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

export async function writeCredentials(path: string, credentials: Credentials): Promise<Result<void, Failure>> {
  const directory = dirname(path);
  const temporary = join(directory, `.credentials-${randomUUID()}.tmp`);
  try {
    await mkdir(dirname(directory), { recursive: true });
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);
    await writeFile(temporary, `${JSON.stringify(Credentials.toRecord(credentials), null, 2)}\n`, { flag: "wx", mode: 0o600 });
    await chmod(temporary, 0o600);
    await rename(temporary, path);
    return Result.ok(undefined);
  } catch (error) {
    return failed(`${path} を保存できません（${codeOf(error)}）`);
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}
