import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { preventSleep } from "./adapter/caffeinate.ts";
import { TOKEN_VARIABLE } from "./adapter/child.ts";
import { createClaude } from "./adapter/claude.ts";
import { accessToken } from "./adapter/cloudflared.ts";
import { credentialsPath } from "./adapter/credentials.ts";
import { createGit } from "./adapter/git.ts";
import { createGitHub } from "./adapter/github.ts";
import { createApi } from "./adapter/http.ts";
import { createJournal } from "./adapter/journal.ts";
import { acquireLock } from "./adapter/lock.ts";
import { createMaatServer } from "./adapter/maat-server.ts";
import { createMaat } from "./adapter/maat.ts";
import { createWorkspaces, layoutOf } from "./adapter/workspace.ts";
import { FactoryConfig, SlotId } from "./domain/factory-config.ts";
import { SessionId } from "./domain/factory.ts";
import { Failure, Message } from "./domain/failure.ts";
import { Instant } from "./domain/instant.ts";
import type { ProjectId } from "./domain/project-id.ts";
import { Result } from "./domain/result.ts";
import { savedBearer, supervisorGate, type BearerSource } from "./usecase/bearer.ts";
import { supervise } from "./usecase/supervise.ts";

const CYCLE_MS = 5_000;
const TIMEOUT_MS = 30_000;

const refused = (text: string) => Result.err(Failure.of("usage", Message.of(text)));
const log = (message: string) => process.stdout.write(`${new Date().toISOString()} ${message}\n`);

function now() {
  const parsed = Instant.parse(Date.now());
  if (!parsed.ok) throw new Error("clock");
  return parsed.value;
}

function newSession() {
  const parsed = SessionId.parse(`factory-${randomUUID()}`);
  if (!parsed.ok) throw new Error("session");
  return parsed.value;
}

function read(path: string) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

export async function superviseFactory(project: ProjectId, path: string): Promise<Result<void, Failure>> {
  const text = read(path);
  if (text === undefined) return refused(`設定ファイル ${path} を読み取れません`);
  const parsed = FactoryConfig.parse(text, project);
  if (!parsed.ok) return refused(`設定が許可の範囲外なので起動しません（${parsed.error}）`);
  const config = parsed.value;

  const base = dirname(resolve(path));
  const layout = layoutOf(base);
  // node の実行ファイルは <runtime>/bin/node にある
  const workspaces = createWorkspaces(base, dirname(dirname(process.execPath)));
  if (!SlotId.within(config.maxParallel).every((slot) => workspaces.at(slot).ok)) {
    return refused(`作業場所に使えないパスなので起動しません。空白を含まないディレクトリに設定ファイルを置いてください: ${base}`);
  }
  const unlock = await acquireLock(base);
  if (unlock === undefined) {
    return Result.err(Failure.of("failed", Message.of(`別の監督プロセスが動いているので起動しません: ${base}`)));
  }
  const env = process.env;
  const { target } = config;
  const apiWith = (bearer: BearerSource, unauthorized?: () => void) =>
    createApi({ target, fetch, token: accessToken, bearer, unauthorized, timeoutMs: TIMEOUT_MS });
  const gate = supervisorGate(
    { read: savedBearer(env, "supervisor"), path: credentialsPath(env) },
    (candidate) => apiWith(async () => Result.ok(candidate)),
    project,
  );
  const controller = new AbortController();
  const { signal } = controller;
  for (const name of ["SIGTERM", "SIGINT"] as const) process.on(name, () => controller.abort());
  mkdirSync(join(base, "runs"), { recursive: true });
  const release = preventSleep(log);
  if (env[TOKEN_VARIABLE]) {
    log(`環境変数 ${TOKEN_VARIABLE} は使いません。監督プロセスは maatctl login --supervisor で保存したアクセストークンだけを使います`);
  }

  const server = createMaatServer({
    origin: config.target.origin,
    root: fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, ""),
    persistTo: join(base, "wrangler"),
    env,
    log,
  });

  try {
    await supervise(
      config,
      {
        maat: createMaat(apiWith(gate.bearer, gate.distrust), project),
        git: createGit({ layout, env, signal }),
        github: createGitHub({ cwd: base, env, signal }),
        claude: createClaude({ layout, command: config.claude, env, signal }),
        workspaces,
        journal: createJournal(base),
        server,
        now,
        newSession,
        wait: () => sleep(CYCLE_MS, undefined, { signal }).catch(() => undefined),
        log,
      },
      signal,
    );
  } finally {
    release();
    unlock();
  }
  return Result.ok(undefined);
}
