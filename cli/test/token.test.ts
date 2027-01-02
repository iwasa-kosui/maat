import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { withoutToken } from "../src/adapter/credentials.ts";
import { createApi } from "../src/adapter/http.ts";
import { readHidden } from "../src/adapter/terminal.ts";
import { AccessToken, LoginUrl } from "../src/domain/auth.ts";
import { Credentials, MaatToken } from "../src/domain/credentials.ts";
import { Failure, Message } from "../src/domain/failure.ts";
import { Result } from "../src/domain/result.ts";
import { Target } from "../src/domain/target.ts";
import { DisplayText } from "../src/domain/text.ts";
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

const accepting = (maat: FakeMaat, credential: unknown = { kind: "person" }) => {
  maat.intercept = (seen, response) => {
    if (seen.path !== "/api/session") return false;
    const body = seen.headers.authorization
      ? { configured: true, status: "signed_in", user: { id: 1, login: "o" }, credential }
      : { configured: true, status: "signed_out" };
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
    assert.deepEqual(await saved(), { version: 1, tokens: { [server.url]: PERSON } });
    assert.equal((await stat(credentials())).mode & 0o777, 0o600);
    assert.equal((await stat(dirname(credentials()))).mode & 0o777, 0o700);
    assert.deepEqual(authorizations(server), [`Bearer ${PERSON}`]);

    accepting(other, { kind: "agent", project: "demo" });
    assert.match((await signIn(other, AGENT)).stdout, /エージェント用、対象: demo/);
    assert.deepEqual((await saved()).tokens, { [server.url]: PERSON, [other.url]: AGENT });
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
    const ports = (entry: string | undefined, loggedIn = true): LoginPorts => ({
      access: async () => {
        calls.push("access");
        return loggedIn ? Result.ok(undefined) : Result.err(Failure.of("failed", Message.of("x")));
      },
      enter: async (page) => {
        calls.push(page);
        return Result.ok(entry);
      },
      api: (token) =>
        createApi({
          target,
          timeoutMs: 1000,
          token: async () => Result.ok(must(AccessToken.parse(TOKEN))),
          bearer: token === undefined ? undefined : async () => Result.ok(token),
          fetch: async (url, init) => {
            const headers = new Headers(init?.headers);
            calls.push(`${String(url)} ${headers.get("cf-access-token")} ${headers.get("Authorization")}`);
            return String(url).endsWith("/api/session")
              ? Response.json({ status: "signed_in", credential: { kind: "person" } })
              : Response.json({ projects: [] });
          },
        }),
      path,
    });

    assert.deepEqual(must(await login(target, ports(PERSON))), { kind: "saved", holder: { kind: "person" } });
    assert.deepEqual(calls, ["access", "https://maat.invalid/tokens", `https://maat.invalid/api/session ${TOKEN} Bearer ${PERSON}`]);
    calls.length = 0;
    assert.deepEqual(must(await login(target, ports(undefined))), { kind: "unchanged" });
    assert.deepEqual(calls.at(-1), `https://maat.invalid/api/projects ${TOKEN} null`);
    calls.length = 0;
    assert.equal((await login(target, ports(AGENT, false))).ok, false);
    assert.deepEqual(calls, ["access"]);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")).tokens, { "https://maat.invalid": PERSON });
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
    assert.deepEqual((await saved()).tokens, { [other.url]: AGENT });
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
    const held = Credentials.remember(Credentials.empty(), origin, token);
    assert.equal(Credentials.tokenFor(held, origin), token);
    assert.equal(Credentials.tokenFor(Credentials.forget(held, origin), origin), undefined);
    assert.equal(Credentials.tokenFor(held, origin), token);
  });

  it("監督プロセスが起動する子プロセスの環境から MAAT_TOKEN を除く", () => {
    assert.deepEqual(withoutToken({ PATH: "/bin", MAAT_TOKEN: AGENT }), { PATH: "/bin" });
  });
});

describe("監督プロセス", () => {
  const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));

  for (const source of ["MAAT_TOKEN", "保存したトークン"] as const) {
    it(`${source} で割り当てを要求する`, async () => {
      if (source === "保存したトークン") {
        accepting(server, { kind: "agent", project: "library" });
        assert.equal((await signIn(server, AGENT)).code, 0);
        server.requests.length = 0;
        server.intercept = () => false;
      }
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
      const env: Record<string, string> = { PATH: "/usr/bin:/bin", HOME: dirname(box.root) };
      if (source === "MAAT_TOKEN") env["MAAT_TOKEN"] = AGENT;
      const child = spawn(process.execPath, [MAIN, "factory", "supervise", "library", "--config", config], { env });
      let output = "";
      for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (output += String(data)));
      const closed = new Promise((resolve) => child.once("close", resolve));
      try {
        for (let attempt = 0; attempt < 200 && !server.requests.some((seen) => seen.path.includes("/api/factory/")); attempt += 1) {
          await sleep(50);
        }
      } finally {
        child.kill("SIGTERM");
        await closed;
      }
      const sent = server.requests.filter((seen) => seen.path.startsWith("/p/library/api/factory/"));
      assert.ok(sent.length > 0, output);
      assert.ok(sent.every((seen) => seen.headers.authorization === `Bearer ${AGENT}`), output);
      assert.ok(!output.includes(AGENT));
    });
  }
});
