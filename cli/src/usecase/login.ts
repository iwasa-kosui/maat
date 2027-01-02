import { readCredentials, writeCredentials } from "../adapter/credentials.ts";
import type { Api } from "../adapter/http.ts";
import { Credentials, MaatToken, type Holder } from "../domain/credentials.ts";
import { Failure, Message } from "../domain/failure.ts";
import { Result } from "../domain/result.ts";
import type { Origin, Target } from "../domain/target.ts";

export type LoginPorts = Readonly<{
  access: (origin: Origin) => Promise<Result<void, Failure>>;
  enter: (page: string) => Promise<Result<string | undefined, Failure>>;
  api: (token: MaatToken | undefined) => Api;
  path: string;
}>;

export type LoggedIn = Readonly<{ kind: "unchanged" }> | Readonly<{ kind: "saved"; holder: Holder }>;

const unsaved = (cause: Failure) => {
  const reason = cause.category === "login-required" ? "トークンが無効か期限切れか失効しています" : cause.message;
  return Result.err(Failure.of(cause.category, Message.of(`アクセストークンを確認できないので保存していません。\n${reason}`)));
};

export async function login(target: Target, ports: LoginPorts): Promise<Result<LoggedIn, Failure>> {
  if (target.kind === "access") {
    const done = await ports.access(target.origin);
    if (!done.ok) return done;
  }
  const entered = await ports.enter(`${target.origin}/tokens`);
  if (!entered.ok) return entered;
  if (entered.value === undefined) {
    const readable = await ports.api(undefined).projects();
    return readable.ok ? Result.ok({ kind: "unchanged" }) : readable;
  }
  const token = MaatToken.parse(entered.value);
  if (!token.ok) {
    return Result.err(Failure.of("usage", Message.of("アクセストークンの形式が正しくありません。保存していません")));
  }
  const saved = await readCredentials(ports.path);
  if (!saved.ok) return saved;
  const confirmed = await ports.api(token.value).session();
  if (!confirmed.ok) return unsaved(confirmed.error);
  const written = await writeCredentials(ports.path, Credentials.remember(saved.value, target.origin, token.value));
  return written.ok ? Result.ok({ kind: "saved", holder: confirmed.value }) : written;
}
