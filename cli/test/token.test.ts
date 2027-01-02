import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { childEnvironment } from "../src/adapter/child.ts";
import { updateCredentials } from "../src/adapter/credentials.ts";
import { acquireFileLock } from "../src/adapter/lock.ts";
import { createMaat } from "../src/adapter/maat.ts";
import { createApi } from "../src/adapter/http.ts";
import { readHidden } from "../src/adapter/terminal.ts";
import { AccessToken, LoginUrl } from "../src/domain/auth.ts";
import {
  Bearer,
  Credentials,
  Demand,
  Evidence,
  Holder,
  MaatToken,
  Stored,
  Trust,
  Usability,
  type Purpose,
} from "../src/domain/credentials.ts";
import { SessionId } from "../src/domain/factory.ts";
import { Failure, Message } from "../src/domain/failure.ts";
import { ProjectId } from "../src/domain/project-id.ts";
import { Result } from "../src/domain/result.ts";
import { Target } from "../src/domain/target.ts";
import { DisplayText } from "../src/domain/text.ts";
import { supervisorGate, type BearerSource, type SessionApi } from "../src/usecase/bearer.ts";
import { entryFrom } from "../src/usecase/enter.ts";
import { login, type LoginPorts } from "../src/usecase/login.ts";
import { FakeMaat, sandbox, TOKEN, type Sandbox } from "./support.ts";

function must<T>(result: Readonly<{ ok: true; value: T }> | Readonly<{ ok: false }>): T {
  assert.ok(result.ok);
  return result.value;
}

const PERSON = `maat_pat_${"p".repeat(43)}`;
const AGENT = `maat_pat_${"a".repeat(43)}`;

let server: FakeMaat;
let other: FakeMaat;
let box: Sandbox;

const accepting = (maat: FakeMaat, credential: unknown = { kind: "person" }, configured = true) => {
  maat.intercept = (seen, response) => {
    if (seen.path !== "/api/session") return false;
    const body = seen.headers.authorization
      ? { configured: true, status: "signed_in", user: { id: 1, login: "o" }, credential }
      : { configured, status: "signed_out" };
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    return true;
  };
};

const credentials = () => join(dirname(box.root), ".config", "maatctl", "credentials.json");
const saved = async () => JSON.parse(await readFile(credentials(), "utf8"));
const signIn = (maat: FakeMaat, token: string) => box.run(["login", "--url", maat.url, "--token-stdin"], {}, `${token}\n`);
const authorizations = (maat: FakeMaat) => maat.requests.map((seen) => seen.headers.authorization);
const printed = (outcome: Readonly<{ stdout: string; stderr: string }>) => `${outcome.stdout}${outcome.stderr}`;

beforeEach(async () => {
  server = new FakeMaat();
  other = new FakeMaat();
  await server.start();
  await other.start();
  box = await sandbox();
});

afterEach(async () => {
  await server.stop();
  await other.stop();
  await box.remove();
});

describe("login", () => {
  it("接続先で確認できたトークンを、本人だけが読めるファイルに保存する", async () => {
    accepting(server);
    const result = await signIn(server, PERSON);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, `${server.url} のアクセストークンを保存しました（本人用）\n`);
    assert.ok(!printed(result).includes(PERSON));
    assert.deepEqual(await saved(), { version: 1, tokens: { [server.url]: { user: PERSON } } });
    assert.equal((await stat(credentials())).mode & 0o777, 0o600);
    assert.equal((await stat(dirname(credentials()))).mode & 0o777, 0o700);
    assert.deepEqual(authorizations(server), [`Bearer ${PERSON}`]);

    accepting(other, { kind: "agent", project: "demo" });
    assert.match((await signIn(other, AGENT)).stdout, /エージェント用、対象: demo/);
    assert.deepEqual((await saved()).tokens, { [server.url]: { user: PERSON }, [other.url]: { user: AGENT } });
  });

  it("確認できなければ保存せず、保存済みの内容も変えない", async () => {
    accepting(server);
    await signIn(server, PERSON);
    const before = await readFile(credentials(), "utf8");
    const answers = [
      [401, "アクセストークンを確認できません", 3],
      [404, "該当する内容がありません", 1],
      [200, JSON.stringify({ configured: true, status: "signed_out" }), 1],
      [200, JSON.stringify({ configured: true, status: "signed_in", user: { id: 1, login: "o" } }), 1],
    ] as const;
    for (const [status, body, code] of answers) {
      for (const maat of [server, other]) {
        maat.intercept = (_seen, response) => {
          response.writeHead(status, { "Content-Type": "text/plain" }).end(body);
          return true;
        };
        const result = await signIn(maat, AGENT);
        assert.equal(result.code, code, `${status} ${result.stderr}`);
        assert.match(result.stderr, /保存していません/);
        assert.ok(!printed(result).includes(AGENT));
        assert.equal(await readFile(credentials(), "utf8"), before);
      }
    }
  });

  it("形式の誤りと空の入力は、接続せずに拒否する", async () => {
    for (const input of ["", "\n", "token\n", `${PERSON} extra\n`, `${PERSON}\n${AGENT}\n`]) {
      const result = await box.run(["login", "--url", server.url, "--token-stdin"], {}, input);
      assert.equal(result.code, 2, JSON.stringify(input));
      assert.ok(!printed(result).includes(PERSON));
    }
    assert.equal(server.requests.length, 0);
    await assert.rejects(stat(credentials()));
  });

  it("端末でない場合に --token-stdin がなければ、いまの動作のままにする", async () => {
    const result = await box.run(["login", "--url", server.url]);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /認証なし/);
    assert.deepEqual(authorizations(server), [undefined]);
  });

  it("Access が手前にある接続先では、cloudflared のログインの後にトークンを確認して保存する", async () => {
    const target = must(Target.parse("https://maat.invalid"));
    const path = join(box.root, "config", "credentials.json");
    const calls: string[] = [];
    let held: Bearer | undefined;
    let status = 200;
    const ports = (entry: string | undefined, loggedIn = true): LoginPorts => ({
      access: async () => {
        calls.push("access");
        return loggedIn ? Result.ok(undefined) : Result.err(Failure.of("failed", Message.of("x")));
      },
      enter: async (page) => {
        calls.push(page);
        return Result.ok(entry);
      },
      current: async () => Result.ok(held),
      announce: () => {},
      api: (bearer) =>
        createApi({
          target,
          timeoutMs: 1000,
          token: async () => Result.ok(must(AccessToken.parse(TOKEN))),
          bearer: bearer === undefined ? undefined : async () => Result.ok(bearer),
          fetch: async (url, init) => {
            const headers = new Headers(init?.headers);
            calls.push(`${String(url)} ${headers.get("cf-access-token")} ${headers.get("Authorization")}`);
            if (status !== 200) return new Response("", { status });
            return String(url).endsWith("/api/session")
              ? Response.json({ status: "signed_in", credential: { kind: "person" } })
              : Response.json({ projects: [] });
          },
        }),
      path,
    });

    assert.deepEqual(must(await login(target, "user", ports(PERSON))), { kind: "saved", holder: { kind: "person" }, limited: false });
    assert.deepEqual(calls, ["access", "https://maat.invalid/tokens", `https://maat.invalid/api/session ${TOKEN} Bearer ${PERSON}`]);
    calls.length = 0;
    assert.deepEqual(must(await login(target, "user", ports(undefined))), { kind: "unchanged" });
    assert.deepEqual(calls.at(-1), `https://maat.invalid/api/projects ${TOKEN} null`);
    calls.length = 0;
    held = Bearer.of(must(MaatToken.parse(AGENT)), "saved", "user");
    assert.deepEqual(must(await login(target, "user", ports(undefined))), { kind: "unchanged" });
    assert.deepEqual(calls.at(-1), `https://maat.invalid/api/session ${TOKEN} Bearer ${AGENT}`);
    status = 401;
    const rejected = await login(target, "user", ports(undefined));
    assert.ok(!rejected.ok);
    assert.equal(rejected.error.category, "token-rejected");
    assert.match(rejected.error.message, /使った値は保存した値です/);
    calls.length = 0;
    assert.equal((await login(target, "user", ports(AGENT, false))).ok, false);
    assert.deepEqual(calls, ["access"]);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")).tokens, { "https://maat.invalid": { user: PERSON } });
  });
});

describe("保存したトークンの送り先", () => {
  beforeEach(async () => {
    accepting(server);
    assert.equal((await signIn(server, PERSON)).code, 0);
    server.requests.length = 0;
    server.intercept = () => false;
  });

  it("保存したオリジンにだけ送る", async () => {
    assert.equal((await box.run(["projects", "--url", server.url])).code, 0);
    assert.equal((await box.run(["projects", "--url", other.url])).code, 0);
    assert.equal((await box.run(["projects", "--url", server.url.replace("127.0.0.1", "localhost")])).code, 0);
    assert.deepEqual(authorizations(server), [`Bearer ${PERSON}`, undefined]);
    assert.deepEqual(authorizations(other), [undefined]);
  });

  it("別のオリジンへの転送を追わない", async () => {
    server.intercept = (seen, response) => {
      response.writeHead(307, { Location: `${other.url}${seen.path}` }).end();
      return true;
    };
    const result = await box.run(["projects", "--url", server.url]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /想定外のリダイレクト/);
    assert.equal(other.requests.length, 0);
  });

  it("エラーの本文にトークンが含まれていても出力しない", async () => {
    for (const type of ["text/plain", "application/json"]) {
      server.intercept = (_seen, response) => {
        const body = type === "text/plain" ? `echo ${PERSON}` : JSON.stringify({ error: `echo ${PERSON}` });
        response.writeHead(500, { "Content-Type": type }).end(body);
        return true;
      };
      const result = await box.run(["projects", "--url", server.url]);
      assert.equal(result.code, 1);
      assert.match(result.stderr, /echo \[省略\]/);
      assert.ok(!printed(result).includes(PERSON));
    }
  });

  it("MAAT_TOKEN を優先し、利用者が指定していない接続先には送らない", async () => {
    await box.run(["projects", "--url", server.url], { MAAT_TOKEN: AGENT });
    await box.run(["projects"], { MAAT_URL: server.url, MAAT_TOKEN: AGENT });
    assert.deepEqual(authorizations(server), [`Bearer ${AGENT}`, `Bearer ${AGENT}`]);

    server.requests.length = 0;
    assert.equal((await box.run(["pull", "demo", "--url", server.url])).code, 0);
    server.requests.length = 0;
    await box.run(["diff", "demo"], { MAAT_TOKEN: AGENT });
    await box.run(["diff", "demo"], { MAAT_TOKEN: AGENT, MAAT_URL: other.url });
    await box.run(["diff", "demo"], { MAAT_TOKEN: AGENT, MAAT_URL: server.url });
    assert.deepEqual(authorizations(server), [`Bearer ${PERSON}`, `Bearer ${PERSON}`, `Bearer ${AGENT}`]);
    assert.equal(other.requests.length, 0);
  });

  it("形式が誤った MAAT_TOKEN は送らずに失敗し、値を出力しない", async () => {
    const result = await box.run(["projects", "--url", server.url], { MAAT_TOKEN: "secret-value" });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /MAAT_TOKEN の形式/);
    assert.ok(!printed(result).includes("secret-value"));
    assert.equal(server.requests.length, 0);
    assert.equal((await box.run(["projects", "--url", "http://maat.invalid"], { MAAT_TOKEN: AGENT })).code, 2);
  });

  it("logout は、指定した接続先のトークンだけを削除する", async () => {
    accepting(other);
    await signIn(other, AGENT);
    server.requests.length = 0;
    const removed = await box.run(["logout", "--url", server.url]);
    assert.equal(removed.code, 0, removed.stderr);
    assert.match(removed.stdout, /削除しました/);
    assert.deepEqual((await saved()).tokens, { [other.url]: { user: AGENT } });
    assert.match((await box.run(["logout", "--url", server.url])).stdout, /保存したアクセストークンはありません/);
    assert.equal(server.requests.length, 0);
    await box.run(["projects", "--url", server.url]);
    assert.deepEqual(authorizations(server), [undefined]);
  });

  it("読み取れない保存ファイルとシンボリックリンクは、送らずに失敗する", async () => {
    const outside = join(box.root, "outside.json");
    await writeFile(outside, await readFile(credentials(), "utf8"));
    await rm(credentials());
    await symlink(outside, credentials());
    assert.equal((await box.run(["projects", "--url", server.url])).code, 1);
    await rm(credentials());
    await writeFile(credentials(), `{"version":1,"tokens":{"${server.url}/path":"${PERSON}"}}`);
    const broken = await box.run(["projects", "--url", server.url]);
    assert.equal(broken.code, 1);
    assert.ok(!printed(broken).includes(PERSON));
    assert.equal(server.requests.length, 0);
  });
});

describe("トークンがない場合", () => {
  it("Authorization を付けず、保存ファイルを作らない", async () => {
    assert.equal((await box.run(["projects", "--url", server.url])).code, 0);
    assert.equal((await box.run(["logout", "--url", server.url])).code, 0);
    assert.deepEqual(authorizations(server), [undefined]);
    await assert.rejects(stat(credentials()));
  });
});

class FakeTerminal extends PassThrough {
  isTTY = false;
  readonly modes: boolean[] = [];
  setRawMode(raw: boolean) {
    this.modes.push(raw);
    return this;
  }
}

describe("入力と伏せ字", () => {
  it("端末の入力は raw モードで読み、削除のキーを反映する", async () => {
    const terminal = new FakeTerminal();
    const reading = readHidden(terminal);
    terminal.write("abx\u007f");
    terminal.write("c\r");
    assert.deepEqual(await reading, Result.ok("abc"));
    assert.deepEqual(terminal.modes, [true, false]);
    const interrupted = new FakeTerminal();
    const stopped = readHidden(interrupted);
    interrupted.write("ab\u0003");
    assert.equal((await stopped).ok, false);
    assert.deepEqual(interrupted.modes, [true, false]);
  });

  it("表示と保存の型は、トークンを伏せ字にする", () => {
    assert.equal(String(DisplayText.line(`x ${PERSON} y`)), "x [省略] y");
    assert.equal(String(AccessToken.redact(undefined, PERSON)), "[省略]");
    assert.equal(LoginUrl.parse(`https://maat.invalid/?t=${PERSON}`).ok, false);
    const origin = must(Target.parse("https://maat.invalid")).origin;
    const token = must(MaatToken.parse(PERSON));
    const held = Credentials.remember(Credentials.empty(), origin, "user", token);
    assert.equal(Credentials.tokenFor(held, origin, "user"), token);
    assert.equal(Credentials.tokenFor(held, origin, "supervisor"), undefined);
    assert.equal(Credentials.tokenFor(Credentials.forget(held, origin, "user"), origin, "user"), undefined);
    assert.equal(Credentials.tokenFor(held, origin, "user"), token);
  });

  it("子プロセスの環境から MAAT_TOKEN を除く", () => {
    assert.deepEqual(childEnvironment({ PATH: "/bin", MAAT_TOKEN: AGENT }), { PATH: "/bin" });
  });
});

describe("監督プロセス", () => {
  const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));

  async function configured() {
    const base = join(await realpath(box.root), "factory");
    await mkdir(base);
    const model = { model: "claude-sonnet-5-6", effort: "medium" };
    const config = join(base, "config.json");
    await writeFile(
      config,
      JSON.stringify({
        url: server.url,
        project: "library",
        repository: "https://github.com/iwasa-kosui/maat-factory-sandbox",
        maxParallel: 1,
        checks: ["node --test"],
        claude: "/nonexistent/claude",
        executor: model,
        reviewer: model,
      }),
    );
    return config;
  }

  const factoryRequests = () => server.requests.filter((seen) => seen.path.startsWith("/p/library/api/factory/"));

  async function supervised(extra: Record<string, string>, reached: (output: string) => boolean = () => factoryRequests().length > 0) {
    const config = await configured();
    const env: Record<string, string> = { PATH: "/usr/bin:/bin", HOME: dirname(box.root) };
    for (const [name, value] of Object.entries(extra)) env[name] = value;
    const child = spawn(process.execPath, [MAIN, "factory", "supervise", "library", "--config", config], { env });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (output += String(data)));
    let code: number | null | undefined;
    const closed = new Promise<void>((resolve) =>
      child.once("close", (status) => {
        code = status;
        resolve();
      }),
    );
    let exited = false;
    try {
      for (let attempt = 0; attempt < 200 && code === undefined && !reached(output); attempt += 1) {
        await sleep(50);
      }
      exited = code !== undefined;
    } finally {
      child.kill("SIGTERM");
      await closed;
    }
    return { code, output, exited };
  }

  const agent = { kind: "agent", project: "library" };
  const store = (token: string, ...options: readonly string[]) =>
    box.run(["login", "--url", server.url, "--token-stdin", ...options], {}, token);
  const waiting = (output: string) => output.includes("認証できないので");
  const ignored = (output: string) => output.split("環境変数 MAAT_TOKEN は使いません").length - 1;

  it("監督プロセス用に保存したトークンで割り当てを要求し、MAAT_TOKEN は使わないことを1回だけ示す", async () => {
    accepting(server, agent);
    assert.equal((await store(AGENT, "--supervisor")).code, 0);
    server.requests.length = 0;
    const { output } = await supervised({ MAAT_TOKEN: PERSON });
    assert.ok(factoryRequests().length > 0, output);
    assert.deepEqual([...new Set(factoryRequests().map((seen) => seen.headers.authorization))], [`Bearer ${AGENT}`], output);
    assert.ok(server.requests.every((seen) => [undefined, `Bearer ${AGENT}`].includes(seen.headers.authorization)), output);
    assert.equal(ignored(output), 1, output);
    assert.ok(!output.includes(AGENT) && !output.includes(PERSON));
  });

  it("MAAT_TOKEN だけがある場合は使わずに、保存を待つ", async () => {
    accepting(server, agent);
    const { code, output, exited } = await supervised({ MAAT_TOKEN: AGENT }, waiting);
    assert.ok(!exited && code === 0, output);
    assert.match(output, /監督プロセス用のアクセストークンがありません/);
    assert.equal(ignored(output), 1, output);
    assert.equal(factoryRequests().length, 0);
    assert.deepEqual([...new Set(authorizations(server))], [undefined]);
    assert.ok(!output.includes(AGENT));
  });

  it("利用者用に保存したトークンは使わず、ログインを設定していない maat にはトークンなしで要求する", async () => {
    accepting(server, { kind: "person" });
    assert.equal((await store(PERSON)).code, 0);
    accepting(server, { kind: "person" }, false);
    server.requests.length = 0;
    const { output } = await supervised({});
    assert.ok(factoryRequests().length > 0, output);
    assert.ok(server.requests.every((seen) => seen.headers.authorization === undefined), output);
    assert.equal(ignored(output), 0, output);
  });

  it("保存した値が本人用なら、終了せずに割り当てを要求しないで待つ", async () => {
    accepting(server, { kind: "person" });
    const written = await updateCredentials(credentials(), (current) =>
      Credentials.remember(current, must(Target.parse(server.url)).origin, "supervisor", must(MaatToken.parse(PERSON))),
    );
    assert.ok(written.ok);
    const { code, output, exited } = await supervised({}, waiting);
    assert.ok(!exited && code === 0, output);
    assert.match(output, /エージェント用のアクセストークンを指定してください/);
    assert.equal(factoryRequests().length, 0);
    assert.ok(!output.includes(PERSON));
  });
});

describe("保存した値を使わない login の確認", () => {
  const refusing = () => {
    server.intercept = (_seen, response) => {
      response.writeHead(401, { "Content-Type": "text/plain" }).end("アクセストークンを確認できません");
      return true;
    };
  };

  it("保存した値が期限切れなら成功にせず、出どころと直し方を示す", async () => {
    accepting(server);
    assert.equal((await signIn(server, PERSON)).code, 0);
    refusing();
    const result = await box.run(["login", "--url", server.url]);
    assert.equal(result.code, 3);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /使った値は保存した値です/);
    assert.match(result.stderr, new RegExp(`maatctl login --url ${server.url} を実行するか、maatctl logout --url ${server.url} で削除`));
    assert.ok(!printed(result).includes(PERSON));
  });

  it("MAAT_TOKEN が無効なら、環境変数の値であることを示す", async () => {
    refusing();
    const result = await box.run(["login", "--url", server.url], { MAAT_TOKEN: AGENT });
    assert.equal(result.code, 3);
    assert.match(result.stderr, /使った値は環境変数 MAAT_TOKEN の値です/);
    assert.ok(!printed(result).includes(AGENT));
  });

  it("使えるトークンがあれば、その値で確認して成功する", async () => {
    accepting(server);
    assert.equal((await signIn(server, PERSON)).code, 0);
    server.requests.length = 0;
    const result = await box.run(["login", "--url", server.url]);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(server.requests.map((seen) => [seen.path, seen.headers.authorization]), [["/api/session", `Bearer ${PERSON}`]]);
  });
});

describe("利用者用と監督プロセス用の保存", () => {
  const agent = { kind: "agent", project: "library" };

  it("監督プロセス用の値は、利用者のコマンドに使わない", async () => {
    accepting(server, agent);
    const stored = await box.run(["login", "--url", server.url, "--supervisor", "--token-stdin"], {}, AGENT);
    assert.equal(stored.code, 0, stored.stderr);
    assert.match(stored.stdout, /監督プロセス用のアクセストークンを保存しました（エージェント用、対象: library）/);
    assert.deepEqual((await saved()).tokens, { [server.url]: { supervisor: AGENT } });
    server.requests.length = 0;
    server.intercept = () => false;
    await box.run(["projects", "--url", server.url]);
    await box.run(["factory", "stop", "library", "task", "--url", server.url]);
    assert.equal(server.requests.length, 2);
    assert.deepEqual(authorizations(server), [undefined, undefined]);

    accepting(server);
    assert.equal((await signIn(server, PERSON)).code, 0);
    server.requests.length = 0;
    server.intercept = () => false;
    await box.run(["factory", "stop", "library", "task", "--url", server.url]);
    assert.deepEqual(authorizations(server), [`Bearer ${PERSON}`]);

    assert.equal((await box.run(["logout", "--url", server.url, "--supervisor"])).code, 0);
    assert.deepEqual((await saved()).tokens, { [server.url]: { user: PERSON } });
  });

  it("監督プロセス用の保存は、対象のプロジェクトの名前を先に表示する", async () => {
    const target = must(Target.parse("http://127.0.0.1:8787"));
    const path = join(box.root, "config", "credentials.json");
    const announced: unknown[] = [];
    const ports: LoginPorts = {
      access: async () => Result.ok(undefined),
      enter: async () => Result.ok(AGENT),
      current: async () => Result.ok(undefined),
      announce: (holder) => announced.push([holder, existsSync(path)]),
      api: (bearer) =>
        createApi({
          target,
          timeoutMs: 1000,
          token: async () => Result.ok(must(AccessToken.parse(TOKEN))),
          bearer: async () => Result.ok(bearer),
          fetch: async () => Response.json({ status: "signed_in", credential: agent }),
        }),
      path,
    };
    assert.equal((await login(target, "supervisor", ports)).ok, true);
    assert.deepEqual(announced, [[agent, false]]);
    assert.equal(existsSync(path), true);

    accepting(server, agent);
    const stored = await box.run(["login", "--url", server.url, "--supervisor", "--token-stdin"], { MAAT_TOKEN: PERSON }, AGENT);
    assert.equal(stored.code, 0, stored.stderr);
    const scope = stored.stdout.indexOf("対象のプロジェクトは library です");
    assert.ok(scope >= 0 && scope < stored.stdout.indexOf("保存しました"), stored.stdout);
    assert.doesNotMatch(stored.stderr, /保存したトークンより優先します/);
  });

  it("監督プロセス用の値がなく接続先がトークンを要求する場合は、login-required で失敗して発行を案内する", async () => {
    accepting(server, agent);
    const empty = await box.run(["login", "--url", server.url, "--supervisor"], { MAAT_TOKEN: AGENT });
    assert.equal(empty.code, 3, empty.stderr);
    assert.equal(empty.stdout, "");
    assert.match(empty.stderr, new RegExp(`${server.url}/tokens でエージェント用のトークンを発行し`));
    assert.deepEqual(server.requests.map((seen) => [seen.path, seen.headers.authorization]), [["/api/session", undefined]]);
    await assert.rejects(stat(credentials()));
  });

  it("監督プロセス用の値がなく接続先がトークンを要求しない場合は、トークンなしで動作することを示す", async () => {
    accepting(server, agent, false);
    const empty = await box.run(["login", "--url", server.url, "--supervisor"], { MAAT_TOKEN: "secret-value" });
    assert.equal(empty.code, 0, empty.stderr);
    assert.match(empty.stdout, /この接続先では、監督プロセスはトークンなしで動作します/);
    assert.deepEqual(authorizations(server), [undefined]);
  });

  it("監督プロセス用の保存の成功は、保存先のパスを表示する", async () => {
    accepting(server, agent);
    const config = join(dirname(box.root), "xdg");
    const stored = await box.run(["login", "--url", server.url, "--supervisor", "--token-stdin"], { XDG_CONFIG_HOME: config }, AGENT);
    assert.equal(stored.code, 0, stored.stderr);
    assert.ok(stored.stdout.includes(`保存先: ${join(config, "maatctl", "credentials.json")}\n`), stored.stdout);
  });

  it("監督プロセス用の接続の確認は MAAT_TOKEN を使わない", async () => {
    accepting(server, agent);

    assert.equal((await box.run(["login", "--url", server.url, "--supervisor", "--token-stdin"], {}, AGENT)).code, 0);
    server.requests.length = 0;
    const checked = await box.run(["login", "--url", server.url, "--supervisor"], { MAAT_TOKEN: PERSON });
    assert.equal(checked.code, 0, checked.stderr);
    assert.deepEqual(server.requests.map((seen) => [seen.path, seen.headers.authorization]), [["/api/session", `Bearer ${AGENT}`]]);
  });

  it("本人用のトークンは、監督プロセス用に保存しない", async () => {
    accepting(server, { kind: "person" });
    const result = await box.run(["login", "--url", server.url, "--supervisor", "--token-stdin"], {}, PERSON);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /エージェント用のアクセストークンを指定してください.*保存していません/);
    await assert.rejects(stat(credentials()));
  });

  it("エージェント用のトークンを利用者用に保存すると、できない操作と確認を示す", async () => {
    accepting(server, agent);
    const result = await signIn(server, AGENT);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stderr, /実行の停止・再開は実行できません/);
    assert.match(result.stderr, /maatctl login --supervisor/);
    assert.ok(!printed(result).includes(AGENT));
  });

  it("--supervisor は login と logout だけが受け付ける", async () => {
    assert.equal((await box.run(["projects", "--url", server.url, "--supervisor"])).code, 2);
    assert.equal((await box.run(["factory", "runs", "library", "--url", server.url, "--supervisor"])).code, 2);
    assert.equal(server.requests.length, 0);
  });
});

describe("保存ファイルの同時の更新", () => {
  const lockPath = () => `${credentials()}.lock`;

  it("確認の間に別のプロセスが実行した logout を失わない", async () => {
    accepting(other);
    assert.equal((await signIn(other, AGENT)).code, 0);
    let removed: Readonly<{ code: number }> | undefined;
    server.intercept = async (_seen, response) => {
      removed = await box.run(["logout", "--url", other.url]);
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ status: "signed_in", credential: { kind: "person" } }));
      return true;
    };
    assert.equal((await signIn(server, PERSON)).code, 0);
    assert.equal(removed?.code, 0);
    assert.deepEqual((await saved()).tokens, { [server.url]: { user: PERSON } });
  });

  it("同時に実行した複数の login と logout の変更が、すべて残る", async () => {
    const agent = { kind: "agent", project: "library" };
    accepting(server, agent);
    accepting(other, agent);
    const urls = [server.url, server.url.replace("127.0.0.1", "localhost"), other.url, other.url.replace("127.0.0.1", "localhost")];
    const run = (command: string, url: string, purpose: Purpose) => {
      const options = purpose === "supervisor" ? ["--supervisor"] : [];
      return command === "login"
        ? box.run(["login", "--url", url, "--token-stdin", ...options], {}, AGENT)
        : box.run(["logout", "--url", url, ...options]);
    };
    const purposes = ["user", "supervisor"] as const;
    const logins = await Promise.all(urls.flatMap((url) => purposes.map((purpose) => run("login", url, purpose))));
    assert.deepEqual(logins.map((result) => result.code), Array(8).fill(0), logins.map((result) => result.stderr).join(""));
    const both = { user: AGENT, supervisor: AGENT };
    assert.deepEqual((await saved()).tokens, Object.fromEntries(urls.map((url) => [url, both])));
    const mixed = await Promise.all(urls.map((url, at) => run("logout", url, at % 2 === 0 ? "user" : "supervisor")));
    assert.deepEqual(mixed.map((result) => result.code), [0, 0, 0, 0]);
    assert.deepEqual(
      (await saved()).tokens,
      Object.fromEntries(urls.map((url, at) => [url, at % 2 === 0 ? { supervisor: AGENT } : { user: AGENT }])),
    );
    await assert.rejects(stat(lockPath()));
  });

  it("異常終了したプロセスのロックが残っていても保存できる", async () => {
    accepting(server);
    await mkdir(dirname(credentials()), { recursive: true });
    for (const left of [JSON.stringify({ pid: 2 ** 22 + 1, startedAt: Date.now() }), ""]) {
      await writeFile(lockPath(), left);
      const result = await signIn(server, PERSON);
      assert.equal(result.code, 0, result.stderr);
      await assert.rejects(stat(lockPath()));
    }
  });

  it("別のプロセスがロックを持つ間は書き込まず、解放の後に書き込む", async () => {
    accepting(server);
    await mkdir(dirname(credentials()), { recursive: true });
    const release = await acquireFileLock(lockPath());
    assert.ok(release);
    const pending = signIn(server, PERSON);
    await sleep(1_000);
    await assert.rejects(stat(credentials()));
    release();
    assert.equal((await pending).code, 0);
    assert.deepEqual((await saved()).tokens, { [server.url]: { user: PERSON } });
  });
});

describe("子プロセスに渡す環境", () => {
  it("cloudflared と git に MAAT_TOKEN を渡さない", async () => {
    const bin = join(dirname(box.root), "bin");
    const log = join(dirname(box.root), "children.log");
    const recording = (name: string, body: string) =>
      writeFile(join(bin, name), `#!/bin/sh\necho "${name} $1 $2" >> "${log}"\n/usr/bin/env >> "${log}"\n${body}\n`, { mode: 0o755 });
    assert.equal((await box.run(["pull", "demo", "--url", server.url])).code, 0);
    await box.write("demo/plan.maat", "changed\n");
    await recording("git", "exit 0");
    await recording("cloudflared", 'if [ "$2" = "token" ]; then printf %s "$FAKE_JWT"; fi\nexit 0');
    await box.run(["diff", "demo"], { MAAT_TOKEN: AGENT, MAAT_URL: server.url });
    await box.run(["projects", "--url", "https://maat.invalid"], { MAAT_TOKEN: AGENT, FAKE_JWT: TOKEN });
    await box.run(["login", "--url", "https://maat.invalid"], { MAAT_TOKEN: AGENT, FAKE_JWT: TOKEN });
    const recorded = await readFile(log, "utf8");
    for (const called of ["git -c", "cloudflared access token", "cloudflared access login"]) assert.ok(recorded.includes(called), called);
    assert.ok(recorded.includes("HOME="));
    assert.ok(!recorded.includes("MAAT_TOKEN") && !recorded.includes(AGENT));
  });
});

describe("端末での --token-stdin", () => {
  const terminal = (interactive: boolean) => {
    const input = new FakeTerminal();
    input.isTTY = interactive;
    return input;
  };

  it("標準入力が端末なら、読み取らずに拒否する", async () => {
    const input = terminal(true);
    const refused = entryFrom("stdin", input, () => {});
    assert.ok(!refused.ok);
    assert.equal(refused.error.category, "usage");
    assert.match(refused.error.message, /値が画面に表示されます/);
    assert.match(refused.error.message, /パイプで渡してください/);
    assert.deepEqual(input.modes, []);
    assert.equal(input.listenerCount("data"), 0);
  });

  it("パイプは読み、端末は非表示で読み、どちらでもない場合は読まない", async () => {
    const piped = terminal(false);
    const pipe = entryFrom("stdin", piped, () => {});
    assert.ok(pipe.ok);
    piped.end(`${PERSON}\n`);
    assert.deepEqual(await pipe.value("page"), Result.ok(PERSON));

    const typed = terminal(true);
    const notes: string[] = [];
    const prompt = entryFrom("terminal", typed, (text) => notes.push(text));
    assert.ok(prompt.ok);
    const reading = prompt.value("https://maat.invalid/tokens");
    typed.write(`${PERSON}\r`);
    assert.deepEqual(await reading, Result.ok(PERSON));
    assert.deepEqual(typed.modes, [true, false]);
    assert.ok(notes.join("").includes("https://maat.invalid/tokens") && !notes.join("").includes(PERSON));

    const skipped = entryFrom("terminal", terminal(false), () => {});
    assert.ok(skipped.ok);
    assert.deepEqual(await skipped.value("page"), Result.ok(undefined));
  });
});

describe("監督プロセスの認証の状態", () => {
  const origin = must(Target.parse("http://127.0.0.1:8787")).origin;
  const bearer = (token: string) => Bearer.of(must(MaatToken.parse(token)), "saved", "supervisor");
  const holder = (kind: string) =>
    must(Holder.confirmed(JSON.stringify({ status: "signed_in", credential: { kind, project: "library" } })));

  const project = must(ProjectId.parse("library"));
  const person = () => must(Holder.confirmed(JSON.stringify({ status: "signed_in", credential: { kind: "person" } })));

  it("使えるかの判定は、接続先の要求と保存の有無と接続先の応答と設定の project で決まる", () => {
    const judged = (evidence: Evidence) => Usability.judge(evidence, project);
    const other = must(ProjectId.parse("harbor"));
    const scoped = must(Holder.confirmed(JSON.stringify({ status: "signed_in", credential: { kind: "agent", project: other } })));
    assert.deepEqual(judged(Evidence.open()), { kind: "usable", sends: "nothing" });
    assert.deepEqual(judged(Evidence.unreadable()), { kind: "unusable", reason: "unreadable" });
    assert.deepEqual(judged(Evidence.absent()), { kind: "unusable", reason: "unsaved" });
    assert.deepEqual(judged(Evidence.rejected()), { kind: "unusable", reason: "rejected" });
    assert.deepEqual(judged(Evidence.accepted(person())), { kind: "unusable", reason: "person" });
    assert.deepEqual(judged(Evidence.accepted(holder("agent"))), { kind: "usable", sends: "saved" });
    assert.deepEqual(judged(Evidence.accepted(scoped)), { kind: "unusable", reason: "other-project", project: other });
  });

  it("確認の結果は、保存の状態が同じ間だけ使う", () => {
    const token = must(MaatToken.parse(AGENT));
    const states = [Stored.of(token), Stored.of(must(MaatToken.parse(PERSON))), Stored.of(undefined), Stored.unreadable()];
    for (const [at, judged] of states.entries()) {
      const trust = Trust.judged(judged, "nothing");
      assert.deepEqual(states.map((stored) => Trust.recall(trust, stored)), states.map((_, index) => (index === at ? "nothing" : undefined)));
    }
    assert.equal(Trust.recall(Trust.none(), Stored.of(token)), undefined);
  });

  it("接続先がトークンを要求するかは、ログインの設定の有無で読み取る", () => {
    const demand = (body: unknown) => Demand.announced(JSON.stringify(body));
    assert.deepEqual(demand({ configured: true, status: "signed_out" }), Result.ok(Demand.required()));
    assert.deepEqual(demand({ configured: false, status: "signed_out" }), Result.ok("open"));
    for (const body of [{ status: "signed_out" }, { configured: true, status: "signed_in" }, null]) {
      assert.equal(demand(body).ok, false, JSON.stringify(body));
    }
  });

  function gated() {
    const path = "/config/maatctl/credentials.json";
    const state: {
      current: Result<Bearer | undefined, Failure>;
      demand: Result<Demand, Failure>;
      session: Failure | undefined;
      asked: string[];
    } = { current: Result.ok(bearer(AGENT)), demand: Result.ok(Demand.required()), session: undefined, asked: [] };
    const api: SessionApi = (candidate) => ({
      session: async () => {
        state.asked.push("session");
        if (state.session) return Result.err(state.session);
        return Result.ok(candidate?.token === must(MaatToken.parse(PERSON)) ? person() : holder("agent"));
      },
      demand: async () => {
        state.asked.push("demand");
        return state.demand;
      },
    });
    const gate = supervisorGate({ read: async () => state.current, path }, api, project);
    const answered = async () => {
      const result = await gate.bearer(origin);
      return result.ok ? result.value?.token : result.error.category;
    };
    return { state, gate, answered, path };
  }

  const outage = Failure.of("failed", Message.of("通信に失敗しました"), "temporary");
  const broken = Failure.of("token-unreadable", Message.of("読み取れません"));
  const open = must(Demand.announced(JSON.stringify({ configured: false, status: "signed_out" })));

  it("値が変わった場合と 401 の後だけ、接続先の要求と資格情報を確認し直す", async () => {
    const { state, gate, answered } = gated();
    assert.equal(await answered(), AGENT);
    assert.equal(await answered(), AGENT);
    assert.deepEqual(state.asked, ["demand", "session"]);

    gate.distrust();
    assert.equal(await answered(), AGENT);
    assert.equal(state.asked.length, 4);

    state.current = Result.ok(bearer(PERSON));
    assert.equal(await answered(), "token-unsuitable");
    assert.equal(await answered(), "token-unsuitable");
    assert.equal(state.asked.length, 8);
  });

  it("接続先がトークンを要求しなければ、保存の状態にかかわらずトークンを送らない", async () => {
    const { state, answered } = gated();
    state.demand = Result.ok(open);
    for (const current of [Result.ok(bearer(AGENT)), Result.ok(bearer(PERSON)), Result.ok(undefined), Result.err(broken)]) {
      state.current = current;
      assert.equal(await answered(), undefined);
      assert.equal(await answered(), undefined);
    }
    assert.deepEqual(state.asked, ["demand", "demand", "demand", "demand"]);
  });

  it("接続先の要求を確認できなければ、要求しないとみなさずに通信の失敗にする", async () => {
    const { state, answered } = gated();
    state.demand = Result.err(outage);
    for (const current of [Result.ok(bearer(AGENT)), Result.ok(undefined), Result.err(broken)]) {
      state.current = current;
      assert.equal(await answered(), "failed");
    }
    state.demand = Result.err(Failure.of("login-required", Message.of("ログインが必要です")));
    state.current = Result.ok(undefined);
    assert.equal(await answered(), "login-required");
    state.demand = Result.ok(Demand.required());
    state.current = Result.ok(bearer(AGENT));
    state.session = outage;
    assert.equal(await answered(), "failed");
    state.session = Failure.of("token-rejected", Message.of("無効です"));
    assert.equal(await answered(), "token-rejected");
    state.session = undefined;
    assert.equal(await answered(), AGENT);
  });

  it("未保存と読み取りの失敗の案内は、監督プロセスが読む保存ファイルのパスを含む", async () => {
    const { state, gate, path } = gated();
    for (const current of [Result.ok(undefined), Result.err(broken)]) {
      state.current = current;
      const result = await gate.bearer(origin);
      assert.ok(!result.ok);
      assert.ok(result.error.message.includes(`監督プロセスが読む保存ファイルは ${path} です`), result.error.message);
    }
  });

  it("401 と読み取りの失敗を、占有の拒否と通信の失敗から区別する", async () => {
    const target = must(Target.parse("http://127.0.0.1:8787"));
    const session = must(SessionId.parse("factory-1"));
    const cause = async (answer: () => Response, source: BearerSource = async () => Result.ok(bearer(AGENT))) => {
      const api = createApi({
        target,
        timeoutMs: 1000,
        token: async () => Result.ok(must(AccessToken.parse(TOKEN))),
        bearer: source,
        fetch: async () => answer(),
      });
      const claimed = await createMaat(api, project).claim(session);
      return claimed.ok ? "ok" : claimed.error.cause;
    };
    assert.equal(await cause(() => new Response("", { status: 401 })), "login-required");
    assert.equal(await cause(() => new Response("", { status: 403 })), "refused");
    assert.equal(await cause(() => new Response("", { status: 500 })), "unreachable");
    const unreadable: BearerSource = async () => Result.err(Failure.of("token-unreadable", Message.of("読み取れません")));
    assert.equal(await cause(() => Response.json({}), unreadable), "login-required");
  });
});
