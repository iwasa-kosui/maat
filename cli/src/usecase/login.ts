import { accessLogin } from "../adapter/cloudflared.ts";
import type { Api } from "../adapter/http.ts";
import type { LoginUrl } from "../domain/auth.ts";
import type { Failure } from "../domain/failure.ts";
import { Result } from "../domain/result.ts";
import type { Target } from "../domain/target.ts";

export async function login(target: Target, api: Api, notify: (url: LoginUrl) => void): Promise<Result<void, Failure>> {
  if (target.kind === "access") {
    const done = await accessLogin(target.origin, notify);
    if (!done.ok) return done;
  }
  const readable = await api.projects();
  return readable.ok ? Result.ok(undefined) : readable;
}
