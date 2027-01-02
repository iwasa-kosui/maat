import { credentialsPath, readCredentials, TOKEN_VARIABLE } from "../adapter/credentials.ts";
import { Credentials, MaatToken } from "../domain/credentials.ts";
import { Failure, Message } from "../domain/failure.ts";
import { Result } from "../domain/result.ts";
import { Target, type Origin } from "../domain/target.ts";
import type { Locator } from "./connection.ts";

export function bearerFor(locator: Locator, env: NodeJS.ProcessEnv) {
  return async (origin: Origin): Promise<Result<MaatToken | undefined, Failure>> => {
    const given = MaatToken.fromEnvironment(env[TOKEN_VARIABLE], origin, Target.named(locator));
    if (!given.ok) return Result.err(Failure.of("usage", Message.of(`${TOKEN_VARIABLE} の形式が正しくありません`)));
    if (given.value !== undefined) return Result.ok(given.value);
    const saved = await readCredentials(credentialsPath(env));
    return saved.ok ? Result.ok(Credentials.tokenFor(saved.value, origin)) : saved;
  };
}
