import { readCredentials, updateCredentials } from "../adapter/credentials.ts";
import { Credentials, type Purpose } from "../domain/credentials.ts";
import type { Failure } from "../domain/failure.ts";
import { Result } from "../domain/result.ts";
import type { Target } from "../domain/target.ts";

export async function logout(target: Target, purpose: Purpose, path: string): Promise<Result<"removed" | "absent", Failure>> {
  const saved = await readCredentials(path);
  if (!saved.ok) return saved;
  if (Credentials.tokenFor(saved.value, target.origin, purpose) === undefined) return Result.ok("absent");
  const written = await updateCredentials(path, (current) => Credentials.forget(current, target.origin, purpose));
  return written.ok ? Result.ok("removed") : written;
}
