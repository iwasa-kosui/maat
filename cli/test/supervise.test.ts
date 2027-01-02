import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, realpath, rm, utimes } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createClaude } from "../src/adapter/claude.ts";
import { credentialsPath, updateCredentials } from "../src/adapter/credentials.ts";
import { createGit } from "../src/adapter/git.ts";
import { createGitHub } from "../src/adapter/github.ts";
import { createApi } from "../src/adapter/http.ts";
import { createJournal } from "../src/adapter/journal.ts";
import { acquireLock } from "../src/adapter/lock.ts";
import { createMaat } from "../src/adapter/maat.ts";
import { createWorkspaces, layoutOf } from "../src/adapter/workspace.ts";
import { AccessToken } from "../src/domain/auth.ts";
import { Credentials, MaatToken } from "../src/domain/credentials.ts";
import { FactoryConfig } from "../src/domain/factory-config.ts";
import { Factory, SessionId } from "../src/domain/factory.ts";
import { Instant, Span } from "../src/domain/instant.ts";
import { ProjectId } from "../src/domain/project-id.ts";
import { Result } from "../src/domain/result.ts";
import { Target } from "../src/domain/target.ts";
import { savedBearer, supervisorGate, type BearerSource } from "../src/usecase/bearer.ts";
import { createSupervisor, supervise, type Claude, type Git, type Maat, type Ports, type Trouble } from "../src/usecase/supervise.ts";
import { FakeMaat, sandbox, TOKEN, type Handler } from "./support.ts";

function must<T>(result: Readonly<{ ok: true; value: T }> | Readonly<{ ok: false }>): T {
  assert.ok(result.ok);
  return result.value;
}

const REPOSITORY = "https://github.com/iwasa-kosui/maat-factory-sandbox";
const PULL = `${REPOSITORY}/pull/1`;
const TASK = "choose-delivery-days";
const BRANCH = `factory/${TASK}-1`;

// 子プロセスの引数と環境を記録し、behavior.json の指示どおりに振る舞う
const FAKE_CLAUDE = `
const fs = require("node:fs");
const path = require("node:path");
const here = __dirname;
const behavior = JSON.parse(fs.readFileSync(path.join(here, "behavior.json"), "utf8"));
const args = process.argv.slice(2);
const diff = fs.existsSync(".factory/diff.patch") ? fs.readFileSync(".factory/diff.patch", "utf8") : "";
const call = { pid: process.pid, args, env: process.env, cwd: process.cwd(), prompt: fs.readFileSync(0, "utf8"), diff, dotGit: fs.existsSync(".git") };
fs.appendFileSync(path.join(here, "claude-calls.jsonl"), JSON.stringify(call) + "\\n");
fs.appendFileSync(path.join(here, "events.log"), "claude\\n");
for (const [name, text] of Object.entries(behavior.files ?? {})) {
  fs.mkdirSync(path.dirname(name), { recursive: true });
  fs.writeFileSync(name, text);
}
process.stdout.write(JSON.stringify({ type: "system", subtype: "init" }) + "\\n");
const report = (line) => process.stdout.write(JSON.stringify(Object.assign({ type: "result", subtype: "success" }, line)) + "\\n");
if (behavior.error !== undefined) report({ is_error: true, result: behavior.error });
else if (behavior.output === undefined) setInterval(() => {}, 1000);
else if (behavior.after === undefined) report({ is_error: false, structured_output: behavior.output });
else {
  const timer = setInterval(() => {
    if (!fs.existsSync(behavior.after)) return;
    clearInterval(timer);
    report({ is_error: false, structured_output: behavior.output });
  }, 20);
}
`;

const FAKE_GH = `
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const here = __dirname;
const file = path.join(here, "gh.json");
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
fs.appendFileSync(path.join(here, "gh-calls.jsonl"), JSON.stringify(args) + "\\n");
fs.appendFileSync(path.join(here, "events.log"), "gh " + args[1] + "\\n");
const head = (branch) => execFileSync("git", ["--git-dir", state.origin, "rev-parse", "refs/heads/" + branch]).toString().trim();
const save = () => fs.writeFileSync(file, JSON.stringify(state));
if (args[1] === "list") {
  const open = state.pull && state.pull.state === "OPEN" ? [{ url: state.pull.url, isCrossRepository: false }] : [];
  process.stdout.write(JSON.stringify(open));
} else if (args[1] === "create") {
  state.pull = { url: "${PULL}", number: 1, state: "OPEN", branch: option("--head") };
  save();
  process.stdout.write(state.pull.url + "\\n");
} else if (args[1] === "view") {
  const { url, number, state: status, branch } = state.pull;
  const rollup = state.conclusion === "" ? [] : [{ status: "COMPLETED", conclusion: state.conclusion }];
  process.stdout.write(JSON.stringify({ url, number, state: status, baseRefName: "main", headRefName: branch,
    headRefOid: head(branch), isCrossRepository: false, mergeable: "MERGEABLE", statusCheckRollup: rollup }));
} else if (args[1] === "merge") {
  if (option("--match-head-commit") !== head(state.pull.branch)) process.exit(1);
  state.pull.state = "MERGED";
  save();
}
`;

let root: string;
let bin: string;
let base: string;
let origin: string;
let minutes: number;
let started: number;
let refuseExtension: boolean;
let extensionOutage: boolean;
let stopped: boolean;
let losesSubmitResponse: boolean;
let submissionApplied: boolean;
let staleRuns: boolean;
let claimedOccupancy: string | undefined;
let sessions: number;
let signedOut: boolean;
let signsOutAtRecord: boolean;
let signsOutAtExtend: boolean;
let refusesRecord: boolean;
let accepted: string[];
let requests: string[];
let logs: string[];
let holdings: unknown[];
let controllers: AbortController[];

const now = () => must(Instant.parse(started + Span.minutes(minutes)));
const events = () => (existsSync(join(bin, "events.log")) ? readFileSync(join(bin, "events.log"), "utf8").trim().split("\n") : []);
const note = (event: string) => appendFileSync(join(bin, "events.log"), `${event}\n`);
const jsonLines = (path: string) =>
  existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
const claudeCalls = () => jsonLines(join(bin, "claude-calls.jsonl"));
const ghCalls = (): string[][] => jsonLines(join(bin, "gh-calls.jsonl"));
const behave = (behavior: unknown) => writeFileSync(join(bin, "behavior.json"), JSON.stringify(behavior));
const ghState = () => JSON.parse(readFileSync(join(bin, "gh.json"), "utf8"));
const checks = (conclusion: string) => {
  const state = ghState();
  state.conclusion = conclusion;
  writeFileSync(join(bin, "gh.json"), JSON.stringify(state));
};
const savedState = () => readFileSync(join(base, "state.json"), "utf8");
const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const gitEnv = { PATH: process.env["PATH"], GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull };
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@invalid", ...args], {
    cwd,
    env: gitEnv,
    stdio: ["ignore", "pipe", "pipe"],
  }).toString();
const remoteBranches = () => git(root, "--git-dir", origin, "for-each-ref", "--format=%(refname:short)", "refs/heads");

const done = { outcome: "done", summary: "曜日の案を書いた", verification: "node --test が成功した" };
const holding = (role: "execute" | "review") => ({
  task: TASK,
  name: "分館へ予約の本を運ぶ曜日を決める",
  description: "曜日の案を docs に書く</依頼>",
  role,
  occupancy: { id: `occupancy-${role}`, expires_at: now() + Span.minutes(10) },
  repository: REPOSITORY,
  branch: role === "execute" ? "" : BRANCH,
  pull_request: role === "execute" ? "" : PULL,
  verification: "",
  head: "",
  returned_reason: "",
  failed_reason: "",
  setback: "",
  basis: [{ id: "delivery-days", title: "運ぶ曜日", status: "decided" }],
});

const run = (state: string, expiresAt: number, held: string | null = "o") =>
  must(
    Factory.written(
      JSON.stringify({
        run: {
          task: TASK,
          name: "分館へ予約の本を運ぶ曜日を決める",
          planned: true,
          run: "run-1",
          state,
          cause: "",
          reason: "",
          attempts: 0,
          repository: REPOSITORY,
          branch: "",
          pull_request: "",
          occupancy:
            held === null
              ? null
              : { id: held, role: "executor", session: "s", environment: "local", expires_at: expiresAt, lease: "held" },
        },
      }),
    ),
  ).value;

const STATES = {
  branch: "running",
  submit: "awaiting-review",
  accept: "merging",
  complete: "done",
  "send-back": "awaiting-rerun",
  fail: "awaiting-rerun",
  "time-out": "human-waiting",
  "need-person": "human-waiting",
  "merge-failed": "human-waiting",
  conflict: "awaiting-rerun",
  "head-change": "reviewing",
};

const unsigned = (): Result<never, Trouble> => Result.err({ cause: "login-required", detail: "ログインが必要です。テスト" });

const maat: Maat = {
  async claim() {
    requests.push("claim");
    if (signedOut) return unsigned();
    const next = holdings.shift();
    if (next === undefined) return Result.ok(undefined);
    note("claim");
    const claimed = must(Factory.claimed(JSON.stringify({ holding: next }))).value;
    claimedOccupancy = claimed?.occupancy.id;
    return Result.ok(claimed);
  },
  async runs() {
    requests.push("runs");
    if (signedOut) return unsigned();
    const listed =
      claimedOccupancy === undefined || staleRuns
        ? []
        : submissionApplied
          ? [run("awaiting-review", now(), null)]
          : [run(stopped ? "stopped" : "running", now() + Span.minutes(10), stopped ? null : claimedOccupancy)];
    return Result.ok(must(Factory.runs(JSON.stringify({ halted: stopped, runs: listed }))).value);
  },
  async extend() {
    requests.push("extend");
    if (signsOutAtExtend) {
      signsOutAtExtend = false;
      signedOut = true;
    }
    if (signedOut) return unsigned();
    note("extend");
    if (extensionOutage) return Result.err({ cause: "unreachable", detail: "通信に失敗しました" });
    if (refuseExtension || stopped || submissionApplied) return Result.err({ cause: "refused", detail: "占有は終了しています" });
    return Result.ok(run("running", now() + Span.minutes(10)));
  },
  async record(_task, _occupancy, outcome) {
    requests.push(`record:${outcome.kind}`);
    if (signsOutAtRecord) {
      signsOutAtRecord = false;
      signedOut = true;
    }
    if (signedOut) return unsigned();
    if (refusesRecord) return Result.err({ cause: "refused", detail: "占有は終了しています" });
    accepted.push(outcome.kind);
    note(`record:${outcome.kind}`);
    if (outcome.kind === "submit" && losesSubmitResponse) {
      losesSubmitResponse = false;
      submissionApplied = true;
      return Result.err({ cause: "unreachable", detail: "応答がありません" });
    }
    return Result.ok(run(STATES[outcome.kind], now() + Span.minutes(10)));
  },
};

const config = () => {
  const agent = { model: "claude-sonnet-5-6", effort: "medium" };
  return must(
    FactoryConfig.parse(
      JSON.stringify({
        url: "http://127.0.0.1:8787",
        project: "library",
        repository: REPOSITORY,
        maxParallel: 1,
        checks: ["node --test"],
        claude: join(bin, "claude"),
        executor: agent,
        reviewer: agent,
      }),
      "library",
    ),
  );
};

type Wrapped = Readonly<{ git?: (inner: Git) => Git; claude?: (inner: Claude) => Claude }>;

function ports(
  controller: AbortController,
  journal = createJournal(base),
  wait = () => sleep(10),
  port = maat,
  wrapped: Wrapped = {},
): Ports {
  const layout = layoutOf(base);
  const { signal } = controller;
  const env = { PATH: process.env["PATH"], HOME: root, LANG: "ja_JP.UTF-8", SECRET_VALUE: "x", MAAT_TOKEN: `maat_pat_${"s".repeat(43)}` };
  const git = createGit({ layout, env, signal, globalConfig: join(root, "gitconfig") });
  const claude = createClaude({ layout, command: config().claude, env, signal });
  return {
    maat: port,
    git: wrapped.git?.(git) ?? git,
    github: createGitHub({ command: join(bin, "gh"), cwd: base, env, signal }),
    claude: wrapped.claude?.(claude) ?? claude,
    workspaces: createWorkspaces(base, dirname(dirname(process.execPath))),
    journal,
    server: { ensure: async () => {}, stop: async () => {} },
    now,
    newSession: () => must(SessionId.parse(`session-${(sessions += 1)}`)),
    wait,
    log: (message) => void logs.push(message),
  };
}

function supervisor(journal = createJournal(base), port = maat, wrapped: Wrapped = {}) {
  const controller = new AbortController();
  controllers.push(controller);
  const created = createSupervisor(config(), ports(controller, journal, undefined, port, wrapped), controller.signal);
  must(created.restore());
  return { created, controller };
}

type Supervisor = ReturnType<typeof createSupervisor>;

async function cycle(target: Supervisor) {
  await target.cycle();
  await target.settled();
}

async function until(target: Supervisor, reached: () => boolean) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    await cycle(target);
    if (reached()) return;
    await sleep(50);
  }
  assert.fail(`条件に達しません: ${events().join(", ")}`);
}

const recorded = (kind: string) => () => events().includes(`record:${kind}`);
const without = (names: readonly string[]) => events().filter((event) => !names.includes(event));

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "maat-supervise-")));
  bin = join(root, "bin");
  base = join(root, "factory");
  origin = join(root, "remote", "iwasa-kosui", "maat-factory-sandbox.git");
  minutes = 0;
  started = Date.now();
  refuseExtension = false;
  extensionOutage = false;
  stopped = false;
  losesSubmitResponse = false;
  submissionApplied = false;
  staleRuns = false;
  claimedOccupancy = undefined;
  sessions = 0;
  signedOut = false;
  signsOutAtRecord = false;
  signsOutAtExtend = false;
  refusesRecord = false;
  accepted = [];
  requests = [];
  logs = [];
  holdings = [];
  controllers = [];
  await mkdir(bin);
  await mkdir(join(base, "runs"), { recursive: true });
  await mkdir(dirname(origin), { recursive: true });
  git(root, "init", "--bare", "--initial-branch=main", origin);
  const seed = join(root, "seed");
  git(root, "clone", origin, seed);
  writeFileSync(join(seed, "README.md"), "# library\n");
  git(seed, "add", "--all");
  git(seed, "commit", "-m", "init");
  git(seed, "push", "origin", "HEAD:refs/heads/main");
  writeFileSync(join(root, "gitconfig"), `[url "file://${join(root, "remote")}/"]\n\tinsteadOf = https://github.com/\n`);
  writeFileSync(join(bin, "claude.cjs"), FAKE_CLAUDE);
  writeFileSync(join(bin, "claude"), `#!/bin/sh\nFAKE_NODE_OPTIONS="$NODE_OPTIONS" NODE_OPTIONS= exec "${process.execPath}" "${join(bin, "claude.cjs")}" "$@"\n`);
  writeFileSync(join(bin, "gh.cjs"), FAKE_GH);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, "gh.cjs")}" "$@"\n`);
  writeFileSync(join(bin, "gh.json"), JSON.stringify({ origin, conclusion: "SUCCESS" }));
  await chmod(join(bin, "claude"), 0o755);
  await chmod(join(bin, "gh"), 0o755);
});

afterEach(async () => {
  for (const controller of controllers) controller.abort();
  for (const { pid } of claudeCalls()) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {}
  }
  await rm(root, { recursive: true, force: true });
});

async function submitted() {
  holdings.push(holding("execute"));
  behave({ files: { "docs/delivery.md": "火曜と金曜\n" }, output: done });
  const { created } = supervisor();
  await until(created, recorded("submit"));
  await cycle(created);
  return created;
}

async function working(journal = createJournal(base), port = maat) {
  holdings.push(holding("execute"));
  behave({});
  const target = supervisor(journal, port);
  await until(target.created, () => claudeCalls().length === 1);
  await cycle(target.created);
  return target;
}

describe("実行の一連", () => {
  it("claim、claude の起動、commit、push、PR の作成、記録を順に実行する", async () => {
    await submitted();
    assert.deepEqual(without(["extend"]), ["claim", "claude", "gh list", "gh create", "record:branch", "record:submit"]);
    assert.equal(git(root, "--git-dir", origin, "show", `${BRANCH}:docs/delivery.md`), "火曜と金曜\n");
    assert.equal(remoteBranches().trim().split("\n").sort().join(","), `${BRANCH},main`);
    const create = ghCalls().find((args) => args[1] === "create");
    assert.ok(create?.includes("--repo") && create.includes("iwasa-kosui/maat-factory-sandbox"));
    assert.ok(!existsSync(join(base, "runs", "1")));
    assert.equal(readdirSync(join(base, "logs")).length, 1);
  });

  it("claude に決めた引数と環境変数だけを渡し、依頼の文を区切る", async () => {
    await submitted();
    const [call] = claudeCalls();
    const tree = join(base, "runs", "1", "tree");
    assert.equal(call.cwd, tree);
    assert.equal(call.dotGit, false);
    assert.equal(call.args[call.args.indexOf("--tools") + 1], "Read,Edit,Write,Glob,Grep,Bash");
    assert.equal(call.args[call.args.indexOf("--permission-mode") + 1], "dontAsk");
    assert.deepEqual(
      Object.keys(call.env).filter((name) => !["FAKE_NODE_OPTIONS", "PWD", "SHLVL", "_", "__CF_USER_TEXT_ENCODING", "OLDPWD"].includes(name)).sort(),
      ["DISABLE_AUTOUPDATER", "HOME", "LANG", "NODE_OPTIONS", "PATH"],
    );
    assert.ok(!JSON.stringify(call).includes("maat_pat_"));
    assert.equal(call.env.FAKE_NODE_OPTIONS, `--permission --allow-fs-read=${tree} --allow-fs-write=${tree} --test-isolation=none`);
    assert.equal(call.prompt.split("</依頼>").length, 2);
    assert.ok(call.prompt.includes("delivery-days [decided] 運ぶ曜日"));
  });

  it("検収者は CI の確認、検収、合格の記録、merge、完了の記録を順に実行する", async () => {
    const created = await submitted();
    const before = events().length;
    holdings.push(holding("review"));
    behave({ output: { verdict: "pass", reason: "内容が合う" } });
    await until(created, recorded("complete"));
    const review = events().slice(before).filter((event) => event !== "extend");
    assert.deepEqual(review, ["claim", "gh view", "claude", "record:accept", "gh view", "gh merge", "record:complete"]);
    const merge = ghCalls().find((args) => args[1] === "merge") ?? [];
    const head = git(root, "--git-dir", origin, "rev-parse", BRANCH).trim();
    assert.deepEqual(merge, ["pr", "merge", "1", "--repo", "iwasa-kosui/maat-factory-sandbox", "--squash", "--match-head-commit", head]);
    const reviewer = claudeCalls()[1];
    assert.ok(reviewer.diff.includes("+火曜と金曜"));
    assert.equal(reviewer.args[reviewer.args.indexOf("--tools") + 1], "Read,Glob,Grep,Bash");
  });

  it("CI が失敗したら claude を起動せずに差し戻す", async () => {
    const created = await submitted();
    checks("FAILURE");
    holdings.push(holding("review"));
    await until(created, recorded("send-back"));
    assert.equal(claudeCalls().length, 1);
    assert.ok(!events().includes("gh merge"));
  });

  for (const [name, behavior] of [
    ["禁止するパスの変更", { files: { ".github/workflows/x.yml": "on: push\n" }, output: done }],
    ["秘密の値らしい PR の本文", { files: { "a.md": "a\n" }, output: { outcome: "done", summary: `ghp_${"a".repeat(36)}`, verification: "" } }],
  ] as const) {
    it(`${name}は push せず、人の対応待ちを記録する`, async () => {
      holdings.push(holding("execute"));
      behave(behavior);
      const { created } = supervisor();
      await until(created, recorded("need-person"));
      assert.equal(remoteBranches().trim(), "main");
      assert.ok(!events().some((event) => event.startsWith("gh")));
    });
  }
});

describe("差し戻し後の再実行", () => {
  const advanceMain = (path: string, text: string) => {
    const seed = join(root, "seed");
    mkdirSync(dirname(join(seed, path)), { recursive: true });
    writeFileSync(join(seed, path), text);
    git(seed, "add", "--all");
    git(seed, "commit", "-m", "advance");
    git(seed, "push", "origin", "HEAD:refs/heads/main");
  };

  async function rerun(files: Readonly<Record<string, string>>, expected: string) {
    const created = await submitted();
    advanceMain(files["main"] ?? "", "水曜\n");
    holdings.push(Object.fromEntries(Object.entries(holding("execute")).concat([["branch", BRANCH], ["pull_request", PULL]])));
    behave({ files: { "docs/notes.md": "追記\n" }, output: done });
    await until(created, () => events().filter((event) => event === expected).length === (expected === "record:submit" ? 2 : 1));
  }

  it("既存のブランチに main を取り込んで、同じ PR に push する", async () => {
    await rerun({ main: ".github/workflows/test.yml" }, "record:submit");
    const show = (path: string) => git(root, "--git-dir", origin, "show", `${BRANCH}:${path}`);
    assert.equal(show("docs/delivery.md"), "火曜と金曜\n");
    assert.equal(show("docs/notes.md"), "追記\n");
    assert.equal(show(".github/workflows/test.yml"), "水曜\n");
    assert.equal(ghCalls().filter((args) => args[1] === "create").length, 1);
  });

  it("競合の印が残っていれば push しない", async () => {
    await rerun({ main: "docs/delivery.md" }, "record:fail");
    const show = git(root, "--git-dir", origin, "show", `${BRANCH}:docs/delivery.md`);
    assert.equal(show, "火曜と金曜\n");
  });
});

describe("実行の停止の反映", () => {
  const pushed = () => remoteBranches().includes(BRANCH);

  it("作業中に停止したら、次の周期でエージェントを停止して push しない", async () => {
    const { created } = await working();
    const [call] = claudeCalls();
    stopped = true;
    await cycle(created);
    assert.ok(!running(call.pid));
    assert.ok(!pushed());
    assert.equal(readdirSync(join(base, "kept")).length, 1);
    assert.ok(!events().some((event) => event.startsWith("gh") || event.startsWith("record:")));
  });

  it("submit の応答だけが失われたら、再送して作業場所を削除する", async () => {
    losesSubmitResponse = true;
    await submitted();
    assert.equal(events().filter((event) => event === "record:submit").length, 2);
    assert.ok(!existsSync(join(base, "kept")));
    assert.ok(!existsSync(join(base, "runs", "1")));
    assert.equal(readdirSync(join(base, "logs")).length, 1);
  });

  it("push の直前に停止していたら、push も PR の作成もしない", async () => {
    refuseExtension = true;
    holdings.push(holding("execute"));
    behave({ files: { "docs/delivery.md": "火曜\n" }, output: done });
    const { created } = supervisor();
    await until(created, () => existsSync(join(base, "kept")));
    assert.ok(!pushed());
    assert.deepEqual(without(["extend"]), ["claim", "claude"]);
  });

  it("merge の直前に停止していたら merge しない", async () => {
    const created = await submitted();
    refuseExtension = true;
    holdings.push(holding("review"));
    behave({ output: { verdict: "pass", reason: "内容が合う" } });
    await until(created, () => existsSync(join(base, "kept")));
    assert.ok(recorded("accept")());
    assert.ok(!events().includes("gh merge"));
  });

  it("push の直前の延長が通信の失敗なら、push せずに再試行する", async () => {
    extensionOutage = true;
    holdings.push(holding("execute"));
    behave({ files: { "docs/delivery.md": "火曜\n" }, output: done });
    const { created } = supervisor();
    await until(created, () => events().includes("extend"));
    await cycle(created);
    assert.ok(!pushed());
    extensionOutage = false;
    minutes = 1;
    await until(created, recorded("submit"));
    assert.ok(pushed());
  });

  it("実行の一覧が古いだけで延長に成功したら、作業を続ける", async () => {
    const { created } = await working();
    const [call] = claudeCalls();
    staleRuns = true;
    const before = events().length;
    await cycle(created);
    await cycle(created);
    assert.deepEqual(events().slice(before), ["extend", "extend"]);
    assert.ok(running(call.pid));
    assert.equal(JSON.parse(savedState()).slots[0].kind, "working");
  });
});

const slot = () => JSON.parse(savedState()).slots[0];
const access = () => JSON.parse(savedState()).access;

async function passes(created: Supervisor, ...times: readonly number[]) {
  const stream = join(base, "runs", "1", "stream.jsonl");
  for (const minute of times) {
    minutes = minute;
    if (existsSync(stream)) await utimes(stream, new Date(now()), new Date(now()));
    await cycle(created);
  }
}

describe("認証の失敗", () => {
  const pushed = () => remoteBranches().includes(BRANCH);
  const waiting = () => logs.filter((line) => line.includes("認証")).length;

  async function signedOutBeforePush() {
    holdings.push(holding("execute"), holding("execute"));
    behave({ files: { "docs/delivery.md": "火曜と金曜\n" }, output: done });
    signsOutAtExtend = true;
    const { created } = supervisor();
    await until(created, () => signedOut);
    return created;
  }

  it("実行中に認証できなくなっても、エージェントと作業を保持し、新しいタスクを取らない", async () => {
    const { created } = await working();
    const [call] = claudeCalls();
    holdings.push(holding("execute"));
    signedOut = true;
    await passes(created, 1, 3, 9, 12, 20, 28);
    assert.ok(running(call.pid));
    assert.equal(slot().kind, "working");
    assert.equal(slot().base.lease, "unverified");
    assert.equal(access(), "login-required");
    assert.equal(holdings.length, 1);
    assert.deepEqual(accepted, []);
    assert.ok(!existsSync(join(base, "kept")) && !existsSync(join(base, "kept-week")));

    holdings = [];
    signedOut = false;
    await passes(created, 30, 32);
    assert.ok(running(call.pid));
    assert.equal(slot().kind, "working");
    assert.equal(slot().base.lease, undefined);
    assert.equal(access(), undefined);
    assert.ok(logs.includes("認証を確認できたので再開します"));
  });

  it("認証を待つ間は、間隔を空けて一覧の取得だけで確認し、ログを繰り返さない", async () => {
    const { created } = await working();
    signedOut = true;
    minutes = 1;
    await cycle(created);
    const from = requests.length;
    for (let turn = 0; turn < 5; turn += 1) await cycle(created);
    assert.deepEqual(requests.slice(from), []);
    assert.equal(waiting(), 1);
    await passes(created, 1.5, 2, 2.5);
    assert.deepEqual(requests.slice(from), ["runs", "runs", "runs"]);
    assert.equal(waiting(), 1);
    await passes(created, 11.5, 12, 12.5);
    assert.equal(waiting(), 2);
    assert.ok(logs.some((line) => line.includes("ログインが必要です")));
  });

  it("push の直前に認証できなければ保持し、回復の後に結果を1回だけ記録する", async () => {
    const created = await signedOutBeforePush();
    await passes(created, 1, 5, 15, 25);
    assert.ok(!pushed());
    assert.equal(slot().kind, "publishing");
    assert.deepEqual(accepted, []);
    assert.equal(claudeCalls().length, 1);

    holdings = [];
    signedOut = false;
    minutes = 26;
    await until(created, () => accepted.includes("submit"));
    for (let turn = 0; turn < 3; turn += 1) await cycle(created);
    assert.ok(pushed());
    assert.deepEqual(accepted, ["branch", "submit"]);
    assert.equal(claudeCalls().length, 1);
    assert.ok(!existsSync(join(base, "runs", "1")));
  });

  it("結果の記録の直前に認証できなくなっても、回復の後に1回だけ記録する", async () => {
    holdings.push(holding("execute"));
    behave({ files: { "docs/delivery.md": "火曜と金曜\n" }, output: done });
    signsOutAtRecord = true;
    const { created } = supervisor();
    await until(created, () => signedOut);
    await passes(created, 1, 5, 15, 25);
    assert.equal(slot().kind, "reporting");
    assert.equal(slot().outcome.kind, "submit");
    assert.deepEqual(accepted, []);
    assert.equal(requests.filter((request) => request.startsWith("record:")).length, 1);

    signedOut = false;
    minutes = 26;
    await until(created, () => accepted.length > 0);
    for (let turn = 0; turn < 3; turn += 1) await cycle(created);
    assert.deepEqual(accepted, ["submit"]);
    assert.ok(!existsSync(join(base, "runs", "1")));
    assert.equal(readdirSync(join(base, "logs")).length, 1);
  });

  it("回復の後にサーバーが延長を拒否したら、占有を失った既存の扱いにする", async () => {
    const { created } = await working();
    const [call] = claudeCalls();
    signedOut = true;
    await passes(created, 5, 12);
    assert.ok(running(call.pid));
    signedOut = false;
    refuseExtension = true;
    minutes = 14;
    await until(created, () => existsSync(join(base, "kept")));
    assert.ok(!running(call.pid));
    assert.equal(readdirSync(join(base, "kept")).length, 1);
    assert.deepEqual(accepted, []);
    assert.ok(!pushed());
  });

  it("回復の後にサーバーが結果の記録を拒否したら、作業場所を残して終える", async () => {
    holdings.push(holding("execute"));
    behave({ files: { "docs/delivery.md": "火曜\n" }, output: done });
    signsOutAtRecord = true;
    const { created } = supervisor();
    await until(created, () => signedOut);
    await passes(created, 15);
    assert.equal(slot().kind, "reporting");
    signedOut = false;
    refusesRecord = true;
    minutes = 16;
    await until(created, () => existsSync(join(base, "kept")));
    assert.deepEqual(accepted, []);
    assert.equal(readdirSync(join(base, "kept")).length, 1);
  });

  it("認証を待つ間の時間の超過は保持し、回復の後に記録する", async () => {
    const { created } = await working();
    const [call] = claudeCalls();
    signedOut = true;
    await passes(created, 9, 18, 27, 36, 45, 54, 60);
    assert.ok(!running(call.pid));
    await passes(created, 80, 120);
    assert.equal(slot().outcome.kind, "time-out");
    signedOut = false;
    minutes = 121;
    await until(created, () => accepted.length > 0);
    assert.deepEqual(accepted, ["time-out"]);
  });

  it("認証を待つ間に再起動しても、期限で作業を破棄しない", async () => {
    const first = await working();
    signedOut = true;
    await passes(first.created, 5);
    first.controller.abort();
    await first.created.shutdown();
    behave({ files: { "docs/delivery.md": "火曜\n" }, output: done });
    minutes = 30;
    const second = supervisor();
    await until(second.created, () => claudeCalls().length === 2);
    await cycle(second.created);
    await cycle(second.created);
    assert.ok(!existsSync(join(base, "kept-week")));
    signedOut = false;
    minutes = 31;
    await until(second.created, () => accepted.includes("submit"));
    assert.deepEqual(accepted, ["branch", "submit"]);
  });

  function interrupted(step: "prepare" | "start-agent") {
    const calls = { prepare: 0, "start-agent": 0 };
    const down = Result.err<Trouble>({ cause: "unreachable", detail: "通信に失敗しました" });
    const wrapped: Wrapped = {
      git: (inner) => ({
        review: inner.review,
        changes: inner.changes,
        push: inner.push,
        prepare: async (slotId, repository, branch, role) => {
          calls.prepare += 1;
          return step === "prepare" && calls.prepare === 1 ? down : inner.prepare(slotId, repository, branch, role);
        },
      }),
      claude: (inner) => ({
        find: inner.find,
        observe: inner.observe,
        stop: inner.stop,
        sweep: inner.sweep,
        start: async (launch) => {
          calls["start-agent"] += 1;
          return step === "start-agent" && calls["start-agent"] === 1 ? down : inner.start(launch);
        },
      }),
    };
    return { calls, wrapped };
  }

  for (const [name, step] of [
    ["作業場所の準備", "prepare"],
    ["エージェントの起動", "start-agent"],
  ] as const) {
    it(`${name}の再試行を待つ間に延長で認証が切れても失わず、占有を確認した後に1回だけ実行する`, async () => {
      const { calls, wrapped } = interrupted(step);
      holdings.push(holding("execute"));
      behave({});
      const { created } = supervisor(createJournal(base), maat, wrapped);
      await until(created, () => calls[step] === 1);
      signsOutAtExtend = true;
      await passes(created, 2, 3, 5);
      assert.ok(signedOut);
      assert.equal(calls[step], 1);
      assert.equal(claudeCalls().length, 0);

      signedOut = false;
      const from = requests.length;
      await passes(created, 6);
      assert.equal(calls[step], 1);
      assert.ok(requests.slice(from).includes("extend"));
      await until(created, () => claudeCalls().length === 1);
      for (let turn = 0; turn < 3; turn += 1) await cycle(created);
      assert.equal(calls[step], 2);
      assert.equal(claudeCalls().length, 1);
      assert.equal(slot().kind, "working");
    });

    it(`${name}の再試行を待つ間に一覧の取得で認証が切れたら、占有を確認するまで実行しない`, async () => {
      const { calls, wrapped } = interrupted(step);
      holdings.push(holding("execute"));
      behave({});
      const { created } = supervisor(createJournal(base), maat, wrapped);
      await until(created, () => calls[step] === 1);
      signedOut = true;
      await passes(created, 1, 1.5, 2);
      assert.equal(calls[step], 1);

      signedOut = false;
      minutes = 3;
      await until(created, () => claudeCalls().length === 1);
      for (let turn = 0; turn < 3; turn += 1) await cycle(created);
      assert.equal(calls[step], 2);
      assert.equal(claudeCalls().length, 1);
    });
  }

  it("merge の直前に認証が切れたら、回復の後に占有の延長をやり直してから1回だけ merge する", async () => {
    const created = await submitted();
    holdings.push(holding("review"));
    behave({ output: { verdict: "pass", reason: "内容が合う" } });
    signsOutAtExtend = true;
    await until(created, () => signedOut);
    await passes(created, 1, 3);
    assert.ok(!events().includes("gh merge"));

    signedOut = false;
    const from = events().length;
    minutes = 4;
    await until(created, recorded("complete"));
    const after = events().slice(from);
    assert.equal(after.filter((event) => event === "gh merge").length, 1);
    assert.ok(after.indexOf("extend") < after.indexOf("gh merge"), after.join(", "));
  });

  it("割り当ての要求で認証できなければ、タスクを取らず、回復の後に取る", async () => {
    holdings.push(holding("execute"));
    behave({});
    signedOut = true;
    const { created } = supervisor();
    await passes(created, 0, 0.1, 0.2);
    assert.equal(claudeCalls().length, 0);
    assert.equal(holdings.length, 1);
    assert.deepEqual(requests, ["runs"]);
    signedOut = false;
    minutes = 1;
    await until(created, () => claudeCalls().length === 1);
  });
});

describe("監督プロセスのトークンの確認", () => {
  const value = (letter: string) => `maat_pat_${letter.repeat(43)}`;
  const AGENT = value("a");
  const RENEWED = value("n");
  const OTHER = value("o");
  const PERSON = value("p");
  const EXPIRED = value("e");
  const HOLDERS: Readonly<Record<string, Readonly<{ kind: string; project?: string }>>> = {
    [AGENT]: { kind: "agent", project: "library" },
    [RENEWED]: { kind: "agent", project: "library" },
    [OTHER]: { kind: "agent", project: "harbor" },
    [PERSON]: { kind: "person" },
  };
  const FACTORY = "/p/library/api/factory/";
  let server: FakeMaat;
  let login: boolean;

  const serve: Handler = async (seen, response) => {
    const reply = (status: number, body: unknown) => {
      response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
      return true;
    };
    const given = seen.headers.authorization?.slice("Bearer ".length);
    const holder = given === undefined ? undefined : HOLDERS[given];
    const refusedToken = given !== undefined && (!login || holder === undefined);
    if (refusedToken) return reply(401, { error: "アクセストークンを確認できません" });
    if (seen.path === "/api/session") {
      return holder === undefined
        ? reply(200, { configured: login, status: "signed_out" })
        : reply(200, { configured: true, status: "signed_in", credential: holder });
    }
    if (login && holder === undefined) return reply(401, { error: "ログインが必要です" });
    if (holder?.kind === "agent" && holder.project !== "library") return reply(404, { error: "指定されたプロジェクトが見つかりません" });
    const answer = <T>(result: Result<T, Trouble>, wrap: (found: T) => unknown) =>
      result.ok ? reply(200, wrap(result.value)) : reply(result.error.cause === "refused" ? 404 : 500, { error: result.error.detail });
    const action = seen.path.slice(FACTORY.length);
    if (action === "runs") return answer(await maat.runs(), (found) => found);
    const body = JSON.parse(seen.body);
    if (action === "claim") return answer(await maat.claim(body.session), (found) => ({ holding: found ?? null }));
    const written = (found: unknown) => ({ run: found });
    if (action === "extend") return answer(await maat.extend(body.task, body.occupancy), written);
    return answer(await maat.record(body.task, body.occupancy, JSON.parse(JSON.stringify({ kind: action }))), written);
  };

  const sent = () => server.requests.filter((seen) => seen.path.startsWith(FACTORY));
  const bearers = () => [...new Set(sent().map((seen) => seen.headers.authorization))];
  const logged = (text: RegExp) => logs.some((line) => text.test(line));
  const saved = () => credentialsPath({ HOME: root });
  const origin = () => must(Target.parse(server.url)).origin;
  const store = async (token: string) => {
    const held = must(MaatToken.parse(token));
    assert.ok((await updateCredentials(saved(), (current) => Credentials.remember(current, origin(), "supervisor", held))).ok);
  };
  const forget = async () => {
    assert.ok((await updateCredentials(saved(), (current) => Credentials.forget(current, origin(), "supervisor"))).ok);
  };

  function gated() {
    const target = must(Target.parse(server.url));
    const project = must(ProjectId.parse("library"));
    const apiWith = (bearer: BearerSource, unauthorized?: () => void) => {
      const token = async () => Result.ok(must(AccessToken.parse(TOKEN)));
      return createApi({ target, fetch, token, bearer, unauthorized, timeoutMs: 5000 });
    };
    const env = { HOME: root, MAAT_TOKEN: OTHER };
    const gate = supervisorGate(
      { read: savedBearer(env, "supervisor"), path: saved() },
      (candidate) => apiWith(async () => Result.ok(candidate)),
      project,
    );
    return createMaat(apiWith(gate.bearer, gate.distrust), project);
  }

  beforeEach(async () => {
    login = true;
    server = new FakeMaat();
    await server.start();
    server.intercept = serve;
  });

  afterEach(async () => {
    await server.stop();
  });

  const REASONS = {
    unsaved: /監督プロセス用のアクセストークンがありません/,
    unreadable: /監督プロセス用のアクセストークンを読み取れません/,
    rejected: /無効か期限切れか失効しています/,
    person: /本人用のトークンは使いません/,
    other: /対象は harbor で、監督プロセスの設定の project は library です/,
  };

  for (const [name, change, reason] of [
    ["別のプロジェクト用のトークンに変わる", () => store(OTHER), REASONS.other],
    ["本人用のトークンに変わる", () => store(PERSON), REASONS.person],
    ["期限切れのトークンに変わる", () => store(EXPIRED), REASONS.rejected],
    ["保存が消える", () => forget(), REASONS.unsaved],
  ] as const) {
    it(`実行中に${name}と作業を保持し、正しいトークンの保存後に再起動なしで結果を1回だけ記録する`, async () => {
      await store(AGENT);
      const finish = join(bin, "finish");
      holdings.push(holding("execute"));
      behave({ files: { "docs/delivery.md": "火曜と金曜\n" }, output: done, after: finish });
      const { created } = supervisor(createJournal(base), gated());
      await until(created, () => claudeCalls().length === 1);
      await cycle(created);
      const [call] = claudeCalls();

      holdings.push(holding("execute"));
      await change();
      server.requests.length = 0;
      await passes(created, 1, 3, 9, 12);
      assert.ok(running(call.pid));
      assert.equal(slot().kind, "working");
      writeFileSync(finish, "");
      await until(created, () => slot().kind === "publishing");
      await passes(created, 15, 25);
      assert.equal(slot().kind, "publishing");
      assert.equal(access(), "login-required");
      assert.equal(holdings.length, 1);
      assert.deepEqual(accepted, []);
      assert.deepEqual(sent(), []);
      assert.ok(!existsSync(join(base, "kept")) && !existsSync(join(base, "kept-week")));
      assert.ok(logged(reason), logs.join("\n"));

      holdings = [];
      await store(RENEWED);
      minutes = 26;
      await until(created, () => accepted.includes("submit"));
      for (let turn = 0; turn < 3; turn += 1) await cycle(created);
      assert.deepEqual(accepted, ["branch", "submit"]);
      assert.equal(claudeCalls().length, 1);
      assert.deepEqual(bearers(), [`Bearer ${RENEWED}`]);
    });
  }

  it("結果の記録の直前に別のプロジェクト用のトークンに変わっても、回復の後に1回だけ記録する", async () => {
    await store(AGENT);
    const inner = gated();
    let swapped = false;
    const port: Maat = {
      claim: inner.claim,
      runs: inner.runs,
      extend: inner.extend,
      record: async (task, occupancy, outcome) => {
        if (!swapped) await store(OTHER);
        swapped = true;
        return inner.record(task, occupancy, outcome);
      },
    };
    holdings.push(holding("execute"));
    behave({ files: { "docs/delivery.md": "火曜と金曜\n" }, output: done });
    const { created } = supervisor(createJournal(base), port);
    await until(created, () => swapped);
    await passes(created, 1, 5, 15, 25);
    assert.equal(slot().kind, "reporting");
    assert.deepEqual(accepted, []);
    assert.deepEqual(bearers(), [`Bearer ${AGENT}`]);
    assert.ok(!sent().some((seen) => seen.path.startsWith(`${FACTORY}branch`) || seen.path.startsWith(`${FACTORY}submit`)));

    await store(AGENT);
    minutes = 26;
    await until(created, () => accepted.length > 0);
    for (let turn = 0; turn < 3; turn += 1) await cycle(created);
    assert.deepEqual(accepted, ["submit"]);
    assert.ok(!existsSync(join(base, "runs", "1")));
  });

  for (const [name, prepare, reason] of [
    ["保存されていない", async () => {}, REASONS.unsaved],
    ["読み取れない", async () => {
      mkdirSync(dirname(saved()), { recursive: true });
      writeFileSync(saved(), "{");
    }, REASONS.unreadable],
    ["期限切れ", () => store(EXPIRED), REASONS.rejected],
    ["本人用", () => store(PERSON), REASONS.person],
    ["別のプロジェクト用", () => store(OTHER), REASONS.other],
  ] as const) {
    it(`起動時のトークンが${name}場合はタスクを取らずに待ち、正しいトークンの保存後に始める`, async () => {
      await prepare();
      holdings.push(holding("execute"));
      behave({});
      const { created } = supervisor(createJournal(base), gated());
      await passes(created, 0, 0.1, 1, 2);
      assert.equal(claudeCalls().length, 0);
      assert.equal(holdings.length, 1);
      assert.deepEqual(sent(), []);
      assert.ok(logged(reason), logs.join("\n"));

      await rm(saved(), { force: true });
      await store(AGENT);
      minutes = 3;
      await until(created, () => claudeCalls().length === 1);
      assert.deepEqual(bearers(), [`Bearer ${AGENT}`]);
    });
  }

  it("待つ間に理由が変わったら、新しい理由の案内を出す", async () => {
    const { created } = supervisor(createJournal(base), gated());
    await passes(created, 0);
    await store(OTHER);
    await passes(created, 1, 2, 3);
    assert.equal(logs.filter((line) => line.startsWith("認証を待っています") && REASONS.other.test(line)).length, 1);
  });

  it("再起動の時点で別のプロジェクト用のトークンなら、実行中の作業を保持して待つ", async () => {
    await store(AGENT);
    const first = await working(createJournal(base), gated());
    first.controller.abort();
    await first.created.shutdown();
    await store(OTHER);
    server.requests.length = 0;
    const second = supervisor(createJournal(base), gated());
    await until(second.created, () => claudeCalls().length === 2);
    await passes(second.created, 1, 3);
    assert.equal(slot().kind, "working");
    assert.equal(access(), "login-required");
    assert.deepEqual(sent(), []);

    await store(AGENT);
    await passes(second.created, 4, 5);
    assert.equal(access(), undefined);
    assert.equal(slot().kind, "working");
  });

  it("使えると確認したトークンで延長が 404 なら、占有を失った扱いにする", async () => {
    await store(AGENT);
    const { created } = await working(createJournal(base), gated());
    const [call] = claudeCalls();
    refuseExtension = true;
    minutes = 2;
    await until(created, () => existsSync(join(base, "kept")));
    assert.ok(!running(call.pid));
    assert.equal(access(), undefined);
    assert.equal(server.requests.filter((seen) => seen.path === "/api/session").length, 2);
  });

  for (const [name, prepare] of [
    ["古いトークンが残っていても", () => store(EXPIRED)],
    ["別のプロジェクト用のトークンが残っていても", () => store(OTHER)],
    ["保存ファイルが壊れていても", async () => {
      mkdirSync(dirname(saved()), { recursive: true });
      writeFileSync(saved(), "{");
    }],
  ] as const) {
    it(`ログインを設定していない maat は、${name}トークンなしで実行する`, async () => {
      login = false;
      await prepare();
      holdings.push(holding("execute"));
      behave({ files: { "docs/delivery.md": "火曜\n" }, output: done });
      const { created } = supervisor(createJournal(base), gated());
      await until(created, () => accepted.includes("submit"));
      assert.deepEqual(bearers(), [undefined]);
      assert.deepEqual(server.requests.filter((seen) => seen.headers.authorization !== undefined), []);
      assert.equal(server.requests.filter((seen) => seen.path === "/api/session").length, 1);
    });
  }

  for (const [name, before, after, sends] of [
    ["要求する状態から要求しない状態", true, false, undefined],
    ["要求しない状態から要求する状態", false, true, `Bearer ${AGENT}`],
  ] as const) {
    it(`実行中に接続先が${name}に変わっても、作業を保持して確認し直す`, async () => {
      login = before;
      if (before) await store(AGENT);
      const finish = join(bin, "finish");
      holdings.push(holding("execute"));
      behave({ files: { "docs/delivery.md": "火曜と金曜\n" }, output: done, after: finish });
      const { created } = supervisor(createJournal(base), gated());
      await until(created, () => claudeCalls().length === 1);
      await cycle(created);
      const [call] = claudeCalls();

      login = after;
      await passes(created, 1);
      assert.equal(access(), "login-required");
      assert.ok(running(call.pid));
      if (after) {
        await passes(created, 2, 3);
        assert.equal(access(), "login-required");
        assert.ok(logged(REASONS.unsaved), logs.join("\n"));
        assert.ok(logged(new RegExp(`保存ファイルは ${saved()} です`)), logs.join("\n"));
        await store(AGENT);
      }
      server.requests.length = 0;
      await passes(created, 4, 5);
      assert.equal(access(), undefined);
      writeFileSync(finish, "");
      await until(created, () => accepted.includes("submit"));
      assert.deepEqual(accepted, ["branch", "submit"]);
      assert.equal(claudeCalls().length, 1);
      assert.deepEqual(bearers(), [sends]);
    });
  }

  it("ログインを設定していない maat は、保存がなくてもトークンなしで実行する", async () => {
    login = false;
    holdings.push(holding("execute"));
    behave({ files: { "docs/delivery.md": "火曜\n" }, output: done });
    const { created } = supervisor(createJournal(base), gated());
    await until(created, () => accepted.includes("submit"));
    assert.deepEqual(bearers(), [undefined]);
    assert.equal(server.requests.filter((seen) => seen.path === "/api/session").length, 1);
  });
});

describe("停止と再起動", () => {
  it("60分で claude を停止して時間の超過を記録する", async () => {
    const { created } = await working();
    const [call] = claudeCalls();
    const stream = join(base, "runs", "1", "stream.jsonl");
    for (const minute of [9, 18, 27, 36, 45, 54]) {
      minutes = minute;
      await utimes(stream, new Date(now()), new Date(now()));
      await cycle(created);
    }
    assert.ok(running(call.pid));
    assert.ok(!recorded("time-out")());
    minutes = 60;
    await until(created, recorded("time-out"));
    assert.ok(!running(call.pid));
    assert.ok(!recorded("fail")());
  });

  it("延長が拒否されたら claude を停止して作業ツリーを残す", async () => {
    const { created } = await working();
    const [call] = claudeCalls();
    refuseExtension = true;
    minutes = 2;
    await until(created, () => existsSync(join(base, "kept")));
    assert.ok(!running(call.pid));
    assert.ok(!existsSync(join(base, "runs", "1")));
    assert.equal(readdirSync(join(base, "kept")).length, 1);
  });

  it("停止の要求で claude を止めて状態を残し、再起動後に同じ割り当てで起動し直す", async () => {
    const first = await working();
    const [before] = claudeCalls();
    first.controller.abort();
    await first.created.shutdown();
    assert.ok(!running(before.pid));
    assert.equal(JSON.parse(savedState()).slots[0].kind, "working");

    behave({ files: { "docs/delivery.md": "火曜\n" }, output: done });
    const second = supervisor();
    await until(second.created, recorded("submit"));
    assert.equal(claudeCalls().length, 2);
    assert.equal(events().filter((event) => event === "claim").length, 1);
  });

  it("起動の記録の前に再起動しても、claude を二重に起動しない", async () => {
    const journal = createJournal(base);
    let crashed = false;
    const first = await working({
      load: journal.load,
      save: (snapshot) => {
        crashed ||= snapshot.slots.some((slot) => slot.kind === "working");
        if (!crashed) journal.save(snapshot);
      },
    });
    first.controller.abort();
    assert.equal(JSON.parse(savedState()).slots[0].kind, "starting");

    const second = supervisor();
    await second.created.settled();
    await cycle(second.created);
    assert.equal(JSON.parse(savedState()).slots[0].kind, "working");
    assert.equal(claudeCalls().length, 1);
    second.controller.abort();
    await second.created.shutdown();
    assert.ok(!running(claudeCalls()[0].pid));
  });

  it("監督の TZ が端末と違っても、起動したエージェントを生存と判定する", async () => {
    const original = process.env["TZ"];
    process.env["TZ"] = "Pacific/Kiritimati";
    try {
      const { created } = await working();
      await cycle(created);
      assert.equal(JSON.parse(savedState()).slots[0].kind, "working");
      assert.equal(claudeCalls().length, 1);
    } finally {
      if (original === undefined) delete process.env["TZ"];
      else process.env["TZ"] = original;
    }
  });

  it("claude にログインできなければ割り当ての要求を止め、再起動で再開する", async () => {
    holdings.push(holding("execute"), holding("execute"));
    behave({ error: "Not logged in · Please run /login" });
    const first = supervisor();
    await until(first.created, recorded("need-person"));
    await cycle(first.created);
    await cycle(first.created);
    await cycle(first.created);
    assert.equal(events().filter((event) => event === "claim").length, 1);

    first.controller.abort();
    await first.created.shutdown();
    behave({ output: done });
    const second = supervisor();
    await until(second.created, () => claudeCalls().length === 2);
  });

  it("state.json が壊れていれば割り当てを要求しない", async () => {
    writeFileSync(join(base, "state.json"), "{");
    holdings.push(holding("execute"));
    const controller = new AbortController();
    let waits = 0;
    const wait = async () => {
      waits += 1;
      if (waits === 3) controller.abort();
    };
    await supervise(config(), ports(controller, createJournal(base), wait), controller.signal);
    assert.deepEqual(events(), []);
    assert.equal(savedState(), "{");
  });
});

describe("起動の検査", () => {
  it("動いている監督プロセスのロックがあれば取れず、終了したプロセスのロックは取り直す", async () => {
    const path = join(base, "supervisor.lock");
    const release = await acquireLock(base);
    assert.ok(release);
    assert.equal(await acquireLock(base), undefined);
    release();
    assert.ok(!existsSync(path));

    const exited = execFileSync("/bin/sh", ["-c", "echo $$"]).toString().trim();
    writeFileSync(path, JSON.stringify({ pid: Number(exited), startedAt: Date.now() }));
    const again = await acquireLock(base);
    assert.ok(again);
    again();
  });

  it("範囲の外の設定では起動しない", async () => {
    const box = await sandbox();
    const agent = { model: "claude-sonnet-5-6", effort: "medium" };
    const settings = {
      url: "http://127.0.0.1:8787",
      project: "library",
      repository: REPOSITORY,
      maxParallel: 3,
      checks: ["node --test"],
      claude: "/opt/claude",
      executor: agent,
      reviewer: agent,
    };
    await box.write("config.json", JSON.stringify(settings));
    const outcome = await box.run(["factory", "supervise", "library", "--config", "config.json"]);
    assert.equal(outcome.code, 2, outcome.stderr);
    assert.match(outcome.stderr, /範囲外なので起動しません（parallel）/);
    assert.ok(!existsSync(join(box.root, "state.json")));
    await box.remove();
  });
});
