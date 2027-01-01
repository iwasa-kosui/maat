import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createApi } from "../src/adapter/http.ts";
import { AccessToken } from "../src/domain/auth.ts";
import { ProjectId } from "../src/domain/project-id.ts";
import { Result } from "../src/domain/result.ts";
import { Target } from "../src/domain/target.ts";
import { pull } from "../src/usecase/pull.ts";
import { TOKEN } from "./support.ts";

const parsedTarget = Target.parse("https://maat.invalid");
const parsedToken = AccessToken.parse(TOKEN);
const parsedProject = ProjectId.parse("demo");
assert.ok(parsedTarget.ok && parsedToken.ok && parsedProject.ok);
const target = parsedTarget.value;
const token = parsedToken.value;
const project = parsedProject.value;

type Sent = Readonly<{ url: string; init: RequestInit }>;

function api(answer: () => Response | Promise<Response>, timeoutMs = 1000) {
  const sent: Sent[] = [];
  let issued = 0;
  const client = createApi({
    target,
    timeoutMs,
    token: async () => {
      issued += 1;
      return Result.ok(token);
    },
    fetch: async (url, init) => {
      sent.push({ url: String(url), init: init ?? {} });
      return answer();
    },
  });
  return { client, sent, issued: () => issued };
}

const header = (sent: Sent | undefined, name: string) => new Headers(sent?.init.headers).get(name);

describe("https の接続先", () => {
  it("トークンをヘッダーで送り、リダイレクトを追わない", async () => {
    const { client, sent, issued } = api(() => Response.json({ projects: [] }));
    await client.projects();
    await client.projects();
    assert.equal(header(sent[0], "cf-access-token"), TOKEN);
    assert.equal(sent[0]?.init.redirect, "manual");
    assert.equal(sent[0]?.url, "https://maat.invalid/api/projects");
    assert.equal(issued(), 1);
  });

  it("エラーの本文にトークンが含まれていても出力しない", async () => {
    for (const type of ["text/plain", "application/json"]) {
      const body = type === "text/plain" ? `echo ${TOKEN}` : JSON.stringify({ error: `echo ${TOKEN}` });
      const { client } = api(() => new Response(body, { status: 500, headers: { "Content-Type": type } }));
      const result = await client.projects();
      assert.ok(!result.ok);
      assert.ok(result.error.message.includes("echo"));
      assert.ok(!result.error.message.includes(TOKEN));
    }
  });

  it("応答がなければ打ち切り、作成の結果は不明と伝える", async () => {
    const hang = createApi({
      target,
      timeoutMs: 20,
      token: async () => Result.ok(token),
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          const alive = setTimeout(() => {}, 5000);
          init?.signal?.addEventListener("abort", () => {
            clearTimeout(alive);
            reject(init.signal?.reason);
          });
        }),
    });
    const result = await hang.createProject(project, "名称");
    assert.ok(!result.ok);
    assert.match(result.error.message, /時間内に応答がありません。作成されたかどうかは不明です/);
  });

  it("取得したファイルと記録にトークンを含めない", async () => {
    const root = await mkdtemp(join(tmpdir(), "maatctl-test-"));
    try {
      const { client } = api(() => Response.json({ "plan.maat": "p\n" }, { headers: { "Maat-Version": "1" } }));
      const result = await pull({
        project,
        directory: join(root, "demo"),
        mode: "protect",
        locator: { flag: "https://maat.invalid", environment: undefined },
        connect: () => client,
      });
      assert.ok(result.ok);
      for (const name of await readdir(join(root, "demo"))) {
        assert.ok(!(await readFile(join(root, "demo", name), "utf8")).includes(TOKEN));
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
