import { readCredentials, writeCredentials } from "../adapter/credentials.ts";
import { Credentials } from "../domain/credentials.ts";
import type { Failure } from "../domain/failure.ts";
import { Result } from "../domain/result.ts";
import type { Target } from "../domain/target.ts";

export async function logout(target: Target, path: string): Promise<Result<"removed" | "absent", Failure>> {
  const saved = await readCredentials(path);
  if (!saved.ok) return saved;
  if (Credentials.tokenFor(saved.value, target.origin) === undefined) return Result.ok("absent");
  const written = await writeCredentials(path, Credentials.forget(saved.value, target.origin));
  return written.ok ? Result.ok("removed") : written;
}
