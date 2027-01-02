#!/usr/bin/env node
import { setTimeout as sleep } from "node:timers/promises";
import pkg from "../package.json" with { type: "json" };
import { accessLogin, accessToken } from "./adapter/cloudflared.ts";
import { TOKEN_VARIABLE } from "./adapter/child.ts";
import { credentialsPath } from "./adapter/credentials.ts";
import { createApi, type Api } from "./adapter/http.ts";
import { HELP, parseCommand, type Command } from "./args.ts";
import type { Received } from "./domain/catalog.ts";
import { Comparison } from "./domain/comparison.ts";
import { SessionId } from "./domain/factory.ts";
import { Failure, Message, type ExitCode, type FailureCategory } from "./domain/failure.ts";
import { PushPlan } from "./domain/push.ts";
import { Result } from "./domain/result.ts";
import type { Target } from "./domain/target.ts";
import { DisplayText } from "./domain/text.ts";
import type { FactoryCommand } from "./factory-args.ts";
import { superviseFactory } from "./factory-supervise.ts";
import * as factoryView from "./factory-view.ts";
import { bearerFor } from "./usecase/bearer.ts";
import { connectionTo, type Locator } from "./usecase/connection.ts";
import { entryFrom } from "./usecase/enter.ts";
import { keep } from "./usecase/keep.ts";
import { login } from "./usecase/login.ts";
import { logout } from "./usecase/logout.ts";
import { pull } from "./usecase/pull.ts";
import { send } from "./usecase/push.ts";
import { review, type ReviewRequest } from "./usecase/review.ts";
import * as view from "./view.ts";

const TIMEOUT_MS = 30_000;
const EXTEND_INTERVAL_MS = 120_000;

const SESSION_REASONS = {
  unspecified: "セッションの ID がありません。--session か環境変数 MAAT_SESSION を指定してください",
  invalid: "セッションの ID は英小文字・数字と区切りのハイフンで指定してください",
};

const out = (text: string) => process.stdout.write(text);
const note = (text: string) => process.stderr.write(text);
const done = Result.ok(undefined);
const refused = (category: FailureCategory, text: string) => Result.err(Failure.of(category, Message.of(text)));

function locatorOf(url: string | undefined): Locator {
  return { flag: url, environment: process.env.MAAT_URL };
}

const connectWith = (locator: Locator) => (target: Target) =>
  createApi({ target, fetch, token: accessToken, bearer: bearerFor(locator, process.env, "user"), timeoutMs: TIMEOUT_MS });

function connected(url: string | undefined): Result<Readonly<{ target: Target; api: Api }>, Failure> {
  const locator = locatorOf(url);
  const target = connectionTo(locator);
  return target.ok ? Result.ok({ target: target.value, api: connectWith(locator)(target.value) }) : target;
}

const reviewRequest = (command: Readonly<{ url: string | undefined; directory: string }>): ReviewRequest => ({
  directory: command.directory,
  locator: locatorOf(command.url),
  color: process.stdout.isTTY ? "always" : "never",
  connect: connectWith(locatorOf(command.url)),
});

const jsonText = (value: unknown) => `${DisplayText.json(value)}\n`;

async function factory(command: FactoryCommand): Promise<Result<void, Failure>> {
  const { url, json, project, operation } = command;
  if (operation.kind === "supervise") return superviseFactory(project, operation.config);
  const connection = connected(url);
  if (!connection.ok) return connection;
  const { target, api } = connection.value;
  const print = <T>(received: Received<T>, text: (value: T) => string) =>
    out(json ? jsonText(received.raw) : text(received.value));

  switch (operation.kind) {
    case "runs": {
      const found = await api.factoryRuns(project);
      if (!found.ok) return found;
      print(found.value, factoryView.runsText);
      return done;
    }
    case "claim": {
      const session = SessionId.resolve(operation.session, process.env.MAAT_SESSION);
      if (!session.ok) return refused("usage", SESSION_REASONS[session.error]);
      const claimed = await api.claim(project, session.value);
      if (!claimed.ok) return claimed;
      const origin = url === undefined ? undefined : target.origin;
      print(claimed.value, (holding) => factoryView.claimText(holding, project, origin));
      return done;
    }
    case "extend": {
      const { task, occupancy } = operation;
      const extend = () => connectWith(locatorOf(url))(target).record(project, "extend", { task, occupancy });
      if (operation.keep) {
        return keep({
          extend,
          extended: (run) => print(run, factoryView.writtenText),
          missed: (failure) => note(`${failure.message}\n`),
          wait: () => sleep(EXTEND_INTERVAL_MS),
        });
      }
      const extended = await extend();
      if (!extended.ok) return extended;
      print(extended.value, factoryView.writtenText);
      return done;
    }
    case "record": {
      const recorded = await api.record(project, operation.action, operation.body);
      if (!recorded.ok) return recorded;
      print(recorded.value, factoryView.writtenText);
      return done;
    }
    case "control": {
      const controlled = await api.control(project, operation.action, operation.body);
      if (!controlled.ok) return controlled;
      print(controlled.value, factoryView.writtenText);
      return done;
    }
    case "halt": {
      const switched = await api.halt(project, operation.action);
      if (!switched.ok) return switched;
      print(switched.value, factoryView.switchedText);
      return done;
    }
    case "configure": {
      const configured = await api.configure(project, operation.change);
      if (!configured.ok) return configured;
      print(configured.value, factoryView.configuredText);
      return done;
    }
  }
}

async function execute(command: Command): Promise<Result<void, Failure>> {
  switch (command.name) {
    case "help":
      out(HELP);
      return done;
    case "version":
      out(`${pkg.version}\n`);
      return done;
    case "login": {
      const { purpose } = command;
      const locator = locatorOf(command.url);
      const target = connectionTo(locator);
      if (!target.ok) return target;
      const enter = entryFrom(command.input, process.stdin, note);
      if (!enter.ok) return enter;
      const { origin, kind } = target.value;
      const result = await login(target.value, purpose, {
        access: (to) => accessLogin(to, (url) => note(`ブラウザが開かない場合は次の URL を開いてください\n${url}\n`)),
        enter: enter.value,
        current: bearerFor(locator, process.env, purpose),
        api: (bearer) =>
          createApi({
            target: target.value,
            fetch,
            token: accessToken,
            bearer: bearer === undefined ? undefined : async () => Result.ok(bearer),
            timeoutMs: TIMEOUT_MS,
          }),
        announce: (holder) => out(view.scopeText(holder)),
        path: credentialsPath(process.env),
      });
      if (!result.ok) return result;
      if (result.value.kind === "tokenless") {
        out(`${origin} はトークンを要求しません。この接続先では、監督プロセスはトークンなしで動作します\n`);
        return done;
      }
      if (result.value.kind === "unchanged") {
        out(kind === "access" ? `${origin} にログインしました\n` : `${origin} は認証なしで接続できます\n`);
        return done;
      }
      out(view.savedText(origin, purpose, result.value.holder, credentialsPath(process.env)));
      if (result.value.limited) note(view.limitedText(origin));
      if (purpose === "user" && process.env[TOKEN_VARIABLE]) {
        note(`環境変数 ${TOKEN_VARIABLE} がある場合は、保存したトークンより優先します\n`);
      }
      return done;
    }
    case "logout": {
      const target = connectionTo(locatorOf(command.url));
      if (!target.ok) return target;
      const removed = await logout(target.value, command.purpose, credentialsPath(process.env));
      if (!removed.ok) return removed;
      out(view.removedText(target.value.origin, command.purpose, removed.value));
      if (process.env[TOKEN_VARIABLE]) note(`環境変数 ${TOKEN_VARIABLE} は削除していません\n`);
      return done;
    }
    case "projects": {
      const session = connected(command.url);
      if (!session.ok) return session;
      const found = await session.value.api.projects();
      if (!found.ok) return found;
      out(command.json ? jsonText({ projects: found.value.raw }) : view.projectsText(found.value.value));
      return done;
    }
    case "projects-create": {
      const session = connected(command.url);
      if (!session.ok) return session;
      const created = await session.value.api.createProject(command.id, command.title);
      if (!created.ok) return created;
      out(command.json ? jsonText({ project: created.value.raw }) : view.projectsText([created.value.value]));
      return done;
    }
    case "questions": {
      const session = connected(command.url);
      if (!session.ok) return session;
      const { api } = session.value;
      if (command.question === undefined) {
        const found = await api.questions(command.project);
        if (!found.ok) return found;
        out(command.json ? jsonText({ questions: found.value.raw }) : view.questionsText(found.value.value));
        return done;
      }
      const found = await api.question(command.project, command.question);
      if (!found.ok) return found;
      out(command.json ? jsonText({ question: found.value.raw }) : view.questionText(found.value.value));
      return done;
    }
    case "tasks": {
      const session = connected(command.url);
      if (!session.ok) return session;
      const { api } = session.value;
      const found = command.ready ? await api.readyTasks(command.project) : await api.tasks(command.project);
      if (!found.ok) return found;
      const text = command.ready ? view.readyTasksText : view.tasksText;
      out(command.json ? jsonText({ tasks: found.value.raw }) : text(found.value.value));
      return done;
    }
    case "pull": {
      const { project, directory, mode, url } = command;
      const locator = locatorOf(url);
      const result = await pull({ project, directory, mode, locator, connect: connectWith(locator) });
      if (!result.ok) return result;
      const { target, plan } = result.value;
      if (plan.kind !== "apply") return refused("failed", view.pullRefusalText(plan));
      out(view.pulledText(directory, target, plan));
      return done;
    }
    case "diff": {
      const found = await review(reviewRequest(command));
      if (!found.ok) return found;
      const { manifest, comparison, version, patch } = found.value;
      note(view.reviewHeading(manifest.target, manifest));
      out(Comparison.difference(comparison) === "none" ? "差分はありません\n" : patch);
      note(view.reviewWarnings(comparison, version));
      return done;
    }
    case "push": {
      const found = await review(reviewRequest(command));
      if (!found.ok) return found;
      const { manifest, comparison, version, patch, local, directory } = found.value;
      note(view.reviewHeading(manifest.target, manifest));
      out(patch);
      note(view.reviewWarnings(comparison, version));
      const plan = PushPlan.decide({ local, comparison, version, consent: command.consent });
      const guidance = view.refetchGuidance(manifest.project, directory);
      const category = PushPlan.refusal(plan);
      if (category) return refused(category, view.pushRefusalText(plan, manifest.project, directory));
      if (plan.kind === "preview") out(view.previewText(plan.files));
      if (plan.kind === "unchanged") out("送信する差分はありません\n");
      if (plan.kind !== "send") return done;
      const settled = await send(found.value, plan, Message.of(guidance));
      if (!settled.ok) return settled;
      out(view.settledText(plan.files, settled.value, guidance));
      return done;
    }
    case "factory":
      return factory(command);
  }
}

function tolerateClosedReader() {
  for (const stream of [process.stdout, process.stderr]) {
    // 読み手が先に閉じても、送信後の記録の更新まで処理を続ける
    stream.on("error", (error) => {
      if ("code" in error && error.code === "EPIPE") return;
      process.exitCode ||= 1;
      // stderr の失敗を stderr に書くと、エラーが繰り返し発生する
      if (stream === process.stdout) note(`出力に失敗しました（${"code" in error ? error.code : error.name}）\n`);
    });
  }
}

async function run(argv: readonly string[]): Promise<ExitCode | undefined> {
  const command = parseCommand(argv);
  const result = command.ok ? await execute(command.value) : command;
  if (result.ok) return undefined;
  note(`${result.error.message}\n`);
  return Failure.exitCode(result.error);
}

tolerateClosedReader();
try {
  const code = await run(process.argv.slice(2));
  if (code !== undefined) process.exitCode = code;
} catch (error) {
  note(`予期しないエラーが発生しました（${error instanceof Error ? error.name : "unknown"}）\n`);
  process.exitCode = 1;
}
