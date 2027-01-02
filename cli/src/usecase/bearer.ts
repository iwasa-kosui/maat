import { TOKEN_VARIABLE } from "../adapter/child.ts";
import { credentialsPath, readCredentials } from "../adapter/credentials.ts";
import { Bearer, Credentials, Holder, MaatToken, type Purpose } from "../domain/credentials.ts";
import { Failure, Message, type FailureCategory } from "../domain/failure.ts";
import { Result } from "../domain/result.ts";
import { Target, type Origin } from "../domain/target.ts";
import type { Locator } from "./connection.ts";

export type BearerSource = (origin: Origin) => Promise<Result<Bearer | undefined, Failure>>;

const refused = (category: FailureCategory, text: string) => Result.err(Failure.of(category, Message.of(text)));

export function bearerFor(locator: Locator, env: NodeJS.ProcessEnv, purpose: Purpose): BearerSource {
  return async (origin) => {
    const given = MaatToken.fromEnvironment(env[TOKEN_VARIABLE], origin, Target.named(locator));
    if (!given.ok) return refused("usage", `${TOKEN_VARIABLE} の形式が正しくありません`);
    if (given.value !== undefined) return Result.ok(Bearer.of(given.value, "environment", purpose));
    const saved = await readCredentials(credentialsPath(env));
    if (!saved.ok) return refused("token-unreadable", saved.error.message);
    const token = Credentials.tokenFor(saved.value, origin, purpose);
    return Result.ok(token === undefined ? undefined : Bearer.of(token, "saved", purpose));
  };
}

export const NOT_FOR_SUPERVISOR =
  "監督プロセスには、エージェント用のアクセストークンを指定してください。本人用のトークンは使いません";

export function supervisorBearer(
  source: BearerSource,
  confirm: (bearer: Bearer) => Promise<Result<Holder, Failure>>,
): BearerSource {
  let confirmed: MaatToken | undefined;
  return async (origin) => {
    const held = await source(origin);
    if (!held.ok) return held;
    const bearer = held.value;
    if (bearer === undefined) {
      return confirmed === undefined ? held : refused("token-rejected", "監督プロセス用のアクセストークンがなくなりました");
    }
    if (bearer.token === confirmed) return held;
    const holder = await confirm(bearer);
    if (!holder.ok) {
      if (Failure.needsLogin(holder.error)) return holder;
      return Result.err(Failure.of("failed", holder.error.message, "temporary"));
    }
    if (Holder.admits(holder.value, "supervisor") === "unfit") return refused("token-unsuitable", NOT_FOR_SUPERVISOR);
    confirmed = bearer.token;
    return held;
  };
}
