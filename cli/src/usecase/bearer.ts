import { TOKEN_VARIABLE } from "../adapter/child.ts";
import { credentialsPath, readCredentials } from "../adapter/credentials.ts";
import type { Api } from "../adapter/http.ts";
import {
  Bearer,
  Credentials,
  Demand,
  Evidence,
  MaatToken,
  Stored,
  Trust,
  Usability,
  type Purpose,
  type Sending,
} from "../domain/credentials.ts";
import { Failure, Message, type FailureCategory } from "../domain/failure.ts";
import type { ProjectId } from "../domain/project-id.ts";
import { Result } from "../domain/result.ts";
import { Target, type Origin } from "../domain/target.ts";
import type { Locator } from "./connection.ts";

export type BearerSource = (origin: Origin) => Promise<Result<Bearer | undefined, Failure>>;
export type SessionApi = (bearer: Bearer | undefined) => Pick<Api, "session" | "demand">;
export type SavedStore = Readonly<{ read: BearerSource; path: string }>;
export type Gate = Readonly<{ bearer: BearerSource; distrust: () => void }>;

const refused = (category: FailureCategory, text: string) => Result.err(Failure.of(category, Message.of(text)));
const postponed = (cause: Failure) => Result.err(Failure.of("failed", cause.message, "temporary"));

export function savedBearer(env: NodeJS.ProcessEnv, purpose: Purpose): BearerSource {
  return async (origin) => {
    const saved = await readCredentials(credentialsPath(env));
    if (!saved.ok) return refused("token-unreadable", saved.error.message);
    const token = Credentials.tokenFor(saved.value, origin, purpose);
    return Result.ok(token === undefined ? undefined : Bearer.of(token, "saved", purpose));
  };
}

export function bearerFor(locator: Locator, env: NodeJS.ProcessEnv, purpose: Purpose): BearerSource {
  const saved = savedBearer(env, purpose);
  return async (origin) => {
    const given = MaatToken.fromEnvironment(env[TOKEN_VARIABLE], purpose, origin, Target.named(locator));
    if (!given.ok) return refused("usage", `${TOKEN_VARIABLE} の形式が正しくありません`);
    if (given.value !== undefined) return Result.ok(Bearer.of(given.value, "environment", purpose));
    return saved(origin);
  };
}

export const NOT_FOR_SUPERVISOR =
  "監督プロセスには、エージェント用のアクセストークンを指定してください。本人用のトークンは使いません";

type Unusable = Extract<Usability, { kind: "unusable" }>;

function guidance(found: Unusable, origin: Origin, project: ProjectId, path: string, detail: string) {
  const save = `maatctl login --supervisor --url ${origin} で、対象が ${project} のエージェント用のトークンを保存してください`;
  const read = `監督プロセスが読む保存ファイルは ${path} です`;
  switch (found.reason) {
    case "unsaved":
      return refused("login-required", `監督プロセス用のアクセストークンがありません。${read}。${save}`);
    case "unreadable":
      return refused(
        "token-unreadable",
        `監督プロセス用のアクセストークンを読み取れません。${read}。${detail}。保存し直す場合は、${save}`,
      );
    case "rejected":
      return refused("token-rejected", `監督プロセス用のアクセストークンが無効か期限切れか失効しています。${save}`);
    case "person":
      return refused("token-unsuitable", `${NOT_FOR_SUPERVISOR}。${save}`);
    case "other-project":
      return refused(
        "token-unsuitable",
        `保存した監督プロセス用のアクセストークンの対象は ${found.project} で、監督プロセスの設定の project は ${project} です。${save}`,
      );
  }
}

export async function demandOf(api: Pick<Api, "demand">): Promise<Result<Demand, Failure>> {
  const demand = await api.demand();
  if (demand.ok || demand.error.category !== "login-required") return demand;
  return Result.ok(Demand.required());
}

async function examine(
  held: Result<Bearer | undefined, Failure>,
  api: SessionApi,
): Promise<Result<Evidence, Failure>> {
  const demand = await demandOf(api(undefined));
  if (!demand.ok) return postponed(demand.error);
  if (demand.value === "open") return Result.ok(Evidence.open());
  if (!held.ok) return Result.ok(Evidence.unreadable());
  if (held.value === undefined) return Result.ok(Evidence.absent());
  const holder = await api(held.value).session();
  if (holder.ok) return Result.ok(Evidence.accepted(holder.value));
  if (holder.error.category === "token-rejected") return Result.ok(Evidence.rejected());
  return Failure.needsLogin(holder.error) ? holder : postponed(holder.error);
}

export function supervisorGate(store: SavedStore, api: SessionApi, project: ProjectId): Gate {
  let trust = Trust.none();
  const sent = (sends: Sending, held: Result<Bearer | undefined, Failure>) =>
    sends === "saved" ? held : Result.ok(undefined);

  return {
    distrust() {
      trust = Trust.none();
    },
    async bearer(origin) {
      const held = await store.read(origin);
      const stored = held.ok ? Stored.of(held.value?.token) : Stored.unreadable();
      const recalled = Trust.recall(trust, stored);
      if (recalled !== undefined) return sent(recalled, held);
      trust = Trust.none();
      const examined = await examine(held, api);
      if (!examined.ok) return examined;
      const usability = Usability.judge(examined.value, project);
      if (usability.kind === "unusable") {
        return guidance(usability, origin, project, store.path, held.ok ? "" : held.error.message);
      }
      trust = Trust.judged(stored, usability.sends);
      return sent(usability.sends, held);
    },
  };
}
