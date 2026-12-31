import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { cleanups, librarySources, listen, startWorker, until } from "./harness.js";

const cleanup = cleanups();
let worker;
before(async () => {
  worker = await startWorker();
  cleanup.add(worker.stop);
});
after(cleanup.run);

const version = async () => (await worker.json("/api/workspace")).version;

test("画面と資源を返す", async () => {
  const page = await worker.get("/");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /default-src/);
  assert.match(await page.text(), /<html/);
  assert.equal((await worker.get("/assets/none.js")).status, 404);
});

test("ファイルを取り込み、決定して、書き出せる", async () => {
  const sources = await librarySources();
  const taken = await worker.put("/api/sources", sources);
  assert.equal(taken.status, 200, await taken.clone().text());
  assert.deepEqual(await worker.json("/api/sources"), sources);

  const start = await version();
  const question = (await worker.json("/api/workspace?question=phone-reservation")).question;
  const decision = { version: start, question: "phone-reservation", option: question.options[1].id, reason: "手間を減らす", accepted: "待ち時間が延びる", deviations: [] };
  const decided = await worker.post("/api/decide", decision);
  assert.equal(decided.status, 200, await decided.clone().text());
  assert.equal(await version(), start + 1);
  assert.match((await worker.json("/api/sources"))["decisions.maat"], /手間を減らす/);

  const stale = await worker.post("/api/decide", decision);
  assert.equal(stale.status, 409);
});

test("読み取れないファイルは、何も変えずに断る", async () => {
  const before = await worker.json("/api/sources");
  const at = await version();
  const refused = await worker.put("/api/sources", { "decisions.maat": "これは壊れている {" });
  assert.equal(refused.status, 422);
  assert.deepEqual(await worker.json("/api/sources"), before);
  assert.equal(await version(), at);
  assert.equal((await worker.put("/api/sources", { "../x": "a" })).status, 400);
  assert.equal((await worker.put("/api/sources", {})).status, 400);
});

test("同時に届いた撤回は1つだけを受け付ける", async () => {
  const at = await version();
  const body = { version: at, question: "home-delivery", reason: "同時に決める" };
  const found = await Promise.all(Array.from({ length: 5 }, () => worker.post("/api/withdraw", body)));
  const statuses = found.map((response) => response.status).sort();
  assert.deepEqual(statuses, [200, 409, 409, 409, 409], await found[0].clone().text());
  assert.equal(await version(), at + 1);
});

test("見直しが必要な決定を、検討に戻せる", async () => {
  const at = await version();
  const reopened = await worker.post("/api/reopen", { version: at, question: "overdue-suspension" });
  assert.equal(reopened.status, 200, await reopened.clone().text());
  assert.equal(await version(), at + 1);
  const { questions } = await worker.json("/api/workspace");
  assert.equal(questions.find(({ id }) => id === "overdue-suspension").status, "considering");
});

test("他のサイトからの要求を断る", async () => {
  for (const [path, method] of [["/api/undo", "POST"], ["/api/sources", "PUT"], ["/api/events", "GET"]]) {
    const response = await fetch(worker.base + path, { method, headers: { Origin: "https://evil.example", "Content-Type": "application/json" }, body: method === "GET" ? undefined : "{}" });
    assert.equal(response.status, 403, path);
    await response.body?.cancel();
  }
  const absent = await fetch(worker.base + "/api/undo", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(absent.status, 403);
});

test("大きすぎる入力を断る", async () => {
  assert.equal((await worker.post("/api/messages", { text: "a".repeat(2_000_000) })).status, 413);
  assert.equal((await worker.post("/api/decide", { reason: "a".repeat(65_537) })).status, 413);
  const wide = { "rdra.maat": "あ".repeat(1_500_000) };
  assert.ok(JSON.stringify(wide).length < 4 * 1024 * 1024);
  assert.equal((await worker.put("/api/sources", wide)).status, 413);
});

test("モデルを指定していなければ、発言を受け付けない", async () => {
  assert.equal((await worker.post("/api/messages", { text: "こんにちは" })).status, 503);
  assert.match((await worker.json("/api/workspace")).agent.hint, /MAAT_LITELLM_MODEL/);
});

test("MCP で変更を提案すると、画面に届き、取り消せる", async () => {
  const feed = await listen(worker);
  cleanup.add(feed.close);
  const call = (method, params) => worker.post("/mcp", { jsonrpc: "2.0", id: 1, method, params }, { Accept: "application/json, text/event-stream" });
  const listed = await (await call("tools/list", {})).json();
  assert.ok(listed.result.tools.some((tool) => tool.name === "propose_changes"), JSON.stringify(listed));
  const proposed = await (await call("tools/call", {
    name: "propose_changes",
    arguments: { version: await version(), reason: "追加", operations: [{ op: "add_element", element: { id: "guest-reader", kind: "actor", name: "来館者" } }] },
  })).json();
  assert.ok(!proposed.result?.isError && !proposed.error, JSON.stringify(proposed));
  assert.match((await worker.json("/api/sources"))["rdra.maat"], /guest-reader/);
  await until(() => feed.events.some(({ event }) => event === "applied"));
  feed.close();

  const at = await version();
  const undone = await worker.post("/api/undo", { version: at, target: at });
  assert.equal(undone.status, 200, await undone.clone().text());
  assert.doesNotMatch((await worker.json("/api/sources"))["rdra.maat"], /guest-reader/);
});

test("再起動しても保存した内容が残る", async () => {
  const [sources, at] = [await worker.json("/api/sources"), await version()];
  await worker.stop({ keep: true });
  worker = await startWorker({ state: worker.state });
  cleanup.add(worker.stop);
  assert.deepEqual(await worker.json("/api/sources"), sources);
  assert.equal(await version(), at);
});

test("認証の設定がなければ公開しない", async () => {
  const closed = await startWorker({ vars: { MAAT_LOCAL_WITHOUT_ACCESS: "", ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "" } });
  try {
    for (const path of ["/", "/api/workspace", "/api/sources", "/mcp"]) assert.equal((await closed.get(path)).status, 503);
  } finally {
    await closed.stop();
  }
});
