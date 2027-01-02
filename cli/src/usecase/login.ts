import { updateCredentials } from "../adapter/credentials.ts";
import type { Api } from "../adapter/http.ts";
import { Bearer, Credentials, Holder, MaatToken, type Purpose } from "../domain/credentials.ts";
import { Failure, Message } from "../domain/failure.ts";
import { Result } from "../domain/result.ts";
import type { Origin, Target } from "../domain/target.ts";
import { demandOf, NOT_FOR_SUPERVISOR, type BearerSource } from "./bearer.ts";
import type { Enter } from "./enter.ts";

export type LoginPorts = Readonly<{
  access: (origin: Origin) => Promise<Result<void, Failure>>;
  enter: Enter;
  current: BearerSource;
  api: (bearer: Bearer | undefined) => Api;
  announce: (holder: Holder) => void;
  path: string;
}>;

export type LoggedIn =
  | Readonly<{ kind: "unchanged" }>
  | Readonly<{ kind: "tokenless" }>
  | Readonly<{ kind: "saved"; holder: Holder; limited: boolean }>;

const UNCHANGED = { kind: "unchanged" } as const;
const TOKENLESS = { kind: "tokenless" } as const;

const unsaved = (cause: Failure) => {
  const reason = cause.category === "token-rejected" ? "トークンが無効か期限切れか失効しています" : cause.message;
  return Result.err(Failure.of(cause.category, Message.of(`アクセストークンを確認できないので保存していません。\n${reason}`)));
};

const unsuitable = (text: string) => Result.err(Failure.of("token-unsuitable", Message.of(text)));

async function withoutSaved(origin: Origin, api: Api): Promise<Result<LoggedIn, Failure>> {
  const demand = await demandOf(api);
  if (!demand.ok) return demand;
  if (demand.value === "open") return Result.ok(TOKENLESS);
  const text = `監督プロセス用のアクセストークンを保存していません。この接続先は監督プロセスにトークンを要求します。${origin}/tokens でエージェント用のトークンを発行し、maatctl login --supervisor --url ${origin} で保存してください`;
  return Result.err(Failure.of("login-required", Message.of(text)));
}

async function verified(target: Target, purpose: Purpose, ports: LoginPorts): Promise<Result<LoggedIn, Failure>> {
  const held = await ports.current(target.origin);
  if (!held.ok) return held;
  const api = ports.api(held.value);
  if (held.value === undefined) {
    if (purpose === "supervisor") return withoutSaved(target.origin, api);
    const readable = await api.projects();
    return readable.ok ? Result.ok(UNCHANGED) : readable;
  }
  if (purpose === "user") {
    const answered = await api.reachable();
    return answered.ok ? Result.ok(UNCHANGED) : answered;
  }
  const holder = await api.session();
  if (!holder.ok) return holder;
  return Holder.admits(holder.value, purpose) === "unfit" ? unsuitable(NOT_FOR_SUPERVISOR) : Result.ok(UNCHANGED);
}

export async function login(target: Target, purpose: Purpose, ports: LoginPorts): Promise<Result<LoggedIn, Failure>> {
  if (target.kind === "access") {
    const done = await ports.access(target.origin);
    if (!done.ok) return done;
  }
  const entered = await ports.enter(`${target.origin}/tokens`);
  if (!entered.ok) return entered;
  if (entered.value === undefined) return verified(target, purpose, ports);
  const token = MaatToken.parse(entered.value);
  if (!token.ok) {
    return Result.err(Failure.of("usage", Message.of("アクセストークンの形式が正しくありません。保存していません")));
  }
  const confirmed = await ports.api(Bearer.of(token.value, "saved", purpose)).session();
  if (!confirmed.ok) return unsaved(confirmed.error);
  const fit = Holder.admits(confirmed.value, purpose);
  if (fit === "unfit") return unsuitable(`${NOT_FOR_SUPERVISOR}。保存していません`);
  if (purpose === "supervisor") ports.announce(confirmed.value);
  const written = await updateCredentials(ports.path, (current) =>
    Credentials.remember(current, target.origin, purpose, token.value),
  );
  return written.ok ? Result.ok({ kind: "saved", holder: confirmed.value, limited: fit === "limited" }) : written;
}
