import { randomUUID } from "node:crypto";
import { AccessToken } from "../domain/auth.ts";
import { Catalog } from "../domain/catalog.ts";
import { Demand, Holder, type Bearer } from "../domain/credentials.ts";
import { Factory, type HaltAction, type RunAction, type SessionId, type SettingsChange, type TaskAction } from "../domain/factory.ts";
import { Failure, Message, type Duration, type FailureCategory } from "../domain/failure.ts";
import { Json, type Malformed } from "../domain/json.ts";
import { ServerVersion, type Version } from "../domain/manifest.ts";
import type { ProjectId } from "../domain/project-id.ts";
import { HttpStatus, Verdict } from "../domain/response.ts";
import { Result } from "../domain/result.ts";
import { NamedText, SourceSet, type SourceFile } from "../domain/sources.ts";
import type { Origin, Target } from "../domain/target.ts";
import { DisplayText } from "../domain/text.ts";
import { sourceFile } from "./digest.ts";

export type Snapshot = Readonly<{ sources: SourceSet; version: ServerVersion }>;
export type ApiOptions = Readonly<{
  target: Target;
  fetch: typeof fetch;
  token: (origin: Origin) => Promise<Result<AccessToken, Failure>>;
  bearer?: ((origin: Origin) => Promise<Result<Bearer | undefined, Failure>>) | undefined;
  unauthorized?: (() => void) | undefined;
  timeoutMs: number;
}>;

type Call = Readonly<{
  method: "GET" | "POST" | "PUT";
  path: string;
  expected: number;
  headers?: Readonly<Record<string, string>>;
  body?: string;
  notFound?: string;
  unknownOutcome?: string;
}>;

const UNKNOWN_OUTCOME = {
  GET: "",
  POST: "作成されたかどうかは不明です。maatctl projects で確認してください",
  PUT: "取り込まれたかどうかは不明です。maatctl diff で確認してください",
};

const RERUN = "結果は不明です。同じコマンドを再実行してください";
const NO_FACTORY = "プロジェクトがないか、サーバーが Software Factory に対応していない可能性があります";

const checkRuns = (project: ProjectId) => `結果は不明です。maatctl factory runs ${project} で確認してください`;
const checkSettings = (project: ProjectId) => `結果は不明です。maatctl factory runs ${project} --json で確認してください`;

const failure = (category: FailureCategory, text: string, duration?: Duration) =>
  Failure.of(category, Message.of(text), duration);

function transportFailure(error: unknown, spec: Call, origin: Origin) {
  const { method, unknownOutcome = UNKNOWN_OUTCOME[method] } = spec;
  const timedOut = error instanceof Error && error.name === "TimeoutError";
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : undefined;
  const code = cause && "code" in cause && /^[A-Z0-9_]+$/.test(String(cause.code)) ? `（${cause.code}）` : "";
  const what = timedOut ? `${origin} から時間内に応答がありません` : `${origin} との通信に失敗しました${code}`;
  return failure("failed", method === "GET" ? what : `${what}。${unknownOutcome}`, "temporary");
}

function remedy(bearer: Bearer, origin: Origin) {
  const option = bearer.purpose === "supervisor" ? " --supervisor" : "";
  if (bearer.source === "environment") {
    return `使った値は環境変数 MAAT_TOKEN の値です。発行し直した値を指定するか、MAAT_TOKEN を削除して maatctl login --url ${origin} を実行してください`;
  }
  return `使った値は保存した値です。発行し直して maatctl login${option} --url ${origin} を実行するか、maatctl logout${option} --url ${origin} で削除してください`;
}

function refused(verdict: Exclude<Verdict, { kind: "accepted" }>, spec: Call, origin: Origin) {
  const { method, notFound, unknownOutcome = UNKNOWN_OUTCOME[method] } = spec;
  switch (verdict.kind) {
    case "login-required":
      return failure("login-required", `ログインが必要です。maatctl login --url ${origin} を実行してください`);
    case "token-rejected":
      return failure(
        "token-rejected",
        `ログインが必要です。アクセストークンが無効か期限切れか失効しています。${remedy(verdict.bearer, origin)}`,
      );
    case "forbidden":
      return failure("failed", `この操作を実行する権限がありません（HTTP 403）。${verdict.detail}`);
    case "redirected":
      return failure("failed", `想定外のリダイレクトを受け取りました（HTTP ${verdict.status}）。接続先の URL を確認してください`);
    case "conflict":
      return failure("conflict", verdict.detail, "temporary");
    case "unreadable":
      return failure("failed", `サーバーが内容を読み取れませんでした。\n${verdict.detail}`);
    case "rejected": {
      const note = verdict.outcome === "unknown" && method !== "GET" ? `\n${unknownOutcome}` : "";
      const cause = verdict.status === 404 && notFound !== undefined ? `\n${notFound}` : "";
      const text = `サーバーが要求を受け付けませんでした（HTTP ${verdict.status}）。${verdict.detail}${cause}${note}`;
      return failure("failed", text, verdict.outcome === "unknown" ? "temporary" : "lasting");
    }
  }
}

export function createApi(options: ApiOptions) {
  const { target, timeoutMs } = options;
  let issued: Promise<Result<AccessToken, Failure>> | undefined;

  async function call(spec: Call): Promise<Result<Readonly<{ body: string; version: string | null }>, Failure>> {
    const headers = new Headers(spec.headers);
    let token: AccessToken | undefined;
    if (target.kind === "access") {
      issued ??= options.token(target.origin);
      const found = await issued;
      if (!found.ok) return found;
      token = found.value;
      headers.set("cf-access-token", token);
    }
    const held = await options.bearer?.(target.origin);
    if (held && !held.ok) return held;
    const bearer = held?.value;
    if (bearer !== undefined) headers.set("Authorization", `Bearer ${bearer.token}`);
    if (spec.method !== "GET") {
      headers.set("Origin", target.origin);
      headers.set("Content-Type", "application/json");
    }
    let response: Response;
    let body = "";
    try {
      response = await options.fetch(`${target.origin}${spec.path}`, {
        method: spec.method,
        headers,
        body: spec.body ?? null,
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      // PUT の成功応答の本文は使わないので、読み取りの失敗を送信の失敗にしない
      if (spec.method === "PUT" && response.status === spec.expected) await response.body?.cancel().catch(() => {});
      else body = await response.text();
    } catch (error) {
      return Result.err(transportFailure(error, spec, target.origin));
    }
    const verdict = Verdict.of({
      target,
      expected: HttpStatus.of(spec.expected),
      status: HttpStatus.of(response.status),
      location: response.headers.get("Location"),
      contentType: response.headers.get("Content-Type"),
      body: AccessToken.redact(token, body),
      bearer,
    });
    if (verdict.kind === "token-rejected" || verdict.kind === "login-required") options.unauthorized?.();
    if (verdict.kind !== "accepted") return Result.err(refused(verdict, spec, target.origin));
    return Result.ok({ body, version: response.headers.get("Maat-Version") });
  }

  const unexpected = (path: string) => Result.err(failure("failed", `サーバーの応答が想定外の形式です（${path}）`));

  async function read<T>(spec: Call, parse: (body: unknown) => Result<T, Malformed>): Promise<Result<T, Failure>> {
    const reply = await call(spec);
    if (!reply.ok) return reply;
    const parsed = parse(reply.value.body);
    return parsed.ok ? parsed : unexpected(spec.path);
  }

  const post = (project: ProjectId, path: string, body: unknown, unknownOutcome: string): Call => ({
    method: "POST",
    path: `/p/${project}/api/factory/${path}`,
    expected: 200,
    body: JSON.stringify(body),
    notFound: NO_FACTORY,
    unknownOutcome,
  });

  return {
    factoryRuns: (project: ProjectId) =>
      read({ method: "GET", path: `/p/${project}/api/factory/runs`, expected: 200, notFound: NO_FACTORY }, Factory.runs),

    claim: (project: ProjectId, session: SessionId) =>
      read(
        post(project, "claim", { session, environment: "local", run: randomUUID(), occupancy: randomUUID() }, RERUN),
        Factory.claimed,
      ),

    record(project: ProjectId, action: RunAction | "extend", body: Readonly<Record<string, string>>) {
      const rerunnable = action === "submit" || action === "complete";
      return read(post(project, action, body, rerunnable ? RERUN : checkRuns(project)), Factory.written);
    },

    control: (project: ProjectId, action: TaskAction, body: Readonly<Record<string, string>>) =>
      read(post(project, action, body, checkRuns(project)), Factory.written),

    halt: (project: ProjectId, action: HaltAction) =>
      read(post(project, action, {}, checkRuns(project)), Factory.switched),

    configure: (project: ProjectId, change: SettingsChange) =>
      read(post(project, "settings", change, checkSettings(project)), Factory.configured),

    session: () => read({ method: "GET", path: "/api/session", expected: 200 }, Holder.confirmed),

    demand: () => read({ method: "GET", path: "/api/session", expected: 200 }, Demand.announced),

    reachable: () => read({ method: "GET", path: "/api/session", expected: 200 }, () => Result.ok(undefined)),

    projects: () => read({ method: "GET", path: "/api/projects", expected: 200 }, Catalog.projects),

    createProject: (id: ProjectId, name: string) =>
      read({ method: "POST", path: "/api/projects", expected: 201, body: JSON.stringify({ id, name }) }, Catalog.created),

    questions: (project: ProjectId) =>
      read({ method: "GET", path: `/p/${project}/api/workspace`, expected: 200 }, Catalog.questions),

    question: (project: ProjectId, question: string) =>
      read(
        { method: "GET", path: `/p/${project}/api/workspace?question=${encodeURIComponent(question)}`, expected: 200 },
        Catalog.question,
      ),

    tasks: (project: ProjectId) => read({ method: "GET", path: `/p/${project}/api/plan`, expected: 200 }, Catalog.tasks),

    readyTasks: (project: ProjectId) =>
      read(
        {
          method: "GET",
          path: `/p/${project}/api/tasks/ready`,
          expected: 200,
          notFound: "プロジェクトがないか、サーバーが着手できるタスクの表示に対応していない可能性があります",
        },
        Catalog.tasks,
      ),

    async sources(project: ProjectId): Promise<Result<Snapshot, Failure>> {
      const path = `/p/${project}/api/sources`;
      const reply = await call({ method: "GET", path, expected: 200 });
      if (!reply.ok) return reply;
      const json = Json.parse(reply.value.body);
      const named = json.ok ? NamedText.parseAll(json.value) : undefined;
      if (named && !named.ok && named.error.kind === "unknown-name") {
        return Result.err(failure("failed", `サーバーが未知のファイル名を返しました: ${DisplayText.line(named.error.name)}`));
      }
      const version = ServerVersion.fromHeader(reply.value.version);
      if (!named?.ok || !version.ok) return unexpected(path);
      const sources = SourceSet.of(named.value.map(({ name, text }) => sourceFile(name, text)));
      return Result.ok({ sources, version: version.value });
    },

    async putSources(project: ProjectId, files: readonly SourceFile[], expected: Version): Promise<Result<void, Failure>> {
      const reply = await call({
        method: "PUT",
        path: `/p/${project}/api/sources`,
        expected: 200,
        headers: { "Maat-Expected-Version": String(expected) },
        body: JSON.stringify(Object.fromEntries(files.map((file) => [file.name, file.text]))),
      });
      return reply.ok ? Result.ok(undefined) : reply;
    },
  };
}

export type Api = ReturnType<typeof createApi>;
