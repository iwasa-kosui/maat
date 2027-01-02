import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { preventSleep } from "./adapter/caffeinate.ts";
import { createClaude } from "./adapter/claude.ts";
import { accessToken } from "./adapter/cloudflared.ts";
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
import { bearerFor, supervisorBearer, type BearerSource } from "./usecase/bearer.ts";
import { supervise, type Server } from "./usecase/supervise.ts";

const CYCLE_MS = 5_000;
const TIMEOUT_MS = 30_000;
const STARTUP_ATTEMPTS = 60;
const STARTUP_WAIT_MS = 1_000;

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

async function checkToken(
  check: () => ReturnType<BearerSource>,
  server: Server,
  signal: AbortSignal,
): Promise<Result<void, Failure>> {
  for (let attempt = 0; attempt < STARTUP_ATTEMPTS && !signal.aborted; attempt += 1) {
    const found = await check();
    if (found.ok) return Result.ok(undefined);
    if (found.error.category === "token-unsuitable" || found.error.category === "usage") return found;
    if (found.error.duration !== "temporary") break;
    await server.ensure();
    await sleep(STARTUP_WAIT_MS, undefined, { signal }).catch(() => undefined);
  }
  return Result.ok(undefined);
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
  const apiWith = (bearer: BearerSource) => createApi({ target, fetch, token: accessToken, bearer, timeoutMs: TIMEOUT_MS });
  const bearer = supervisorBearer(
    bearerFor({ flag: target.origin, environment: undefined }, process.env, "supervisor"),
    (candidate) => apiWith(async () => Result.ok(candidate)).session(),
  );
  const controller = new AbortController();
  const { signal } = controller;
  for (const name of ["SIGTERM", "SIGINT"] as const) process.on(name, () => controller.abort());
  mkdirSync(join(base, "runs"), { recursive: true });
  const release = preventSleep(log);

  const server = createMaatServer({
    origin: config.target.origin,
    root: fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, ""),
    persistTo: join(base, "wrangler"),
    env,
    log,
  });

  try {
    const checked = await checkToken(() => bearer(target.origin), server, signal);
    if (!checked.ok) {
      await server.stop();
      return checked;
    }
    await supervise(
      config,
      {
        maat: createMaat(apiWith(bearer), project),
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
