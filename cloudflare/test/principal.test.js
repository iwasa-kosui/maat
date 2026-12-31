import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { cleanups, librarySources, startWorker } from "./harness.js";

const cleanup = cleanups();
let worker;
let sources;
before(async () => {
  const person = await startWorker();
  cleanup.add(person.stop);
  sources = await librarySources();
  const taken = await person.put("/api/sources", sources);
  assert.equal(taken.status, 200, await taken.clone().text());
  await person.stop({ keep: true });
  worker = await startWorker({ state: person.state, vars: { MAAT_LOCAL_AS_SERVICE: "1" } });
  cleanup.add(worker.stop);
});
after(cleanup.run);

const claimed = { "X-Maat-Claims": encodeURIComponent(JSON.stringify({ email: "local@localhost", sub: "local" })) };

async function refused(headers) {
  for (const path of ["/api/decide", "/api/constraint/verify", "/api/constraint/exempt", "/api/messages", "/api/conversations", "/api/conversations/title"]) {
    assert.equal((await worker.post(path, {}, headers)).status, 403, path);
  }
  assert.equal((await worker.put("/api/sources", { "rdra.maat": "method rdra\n" }, headers)).status, 403);
  assert.deepEqual(await worker.json("/api/sources"), sources);
}

test("サービスは、決定・対話・ファイルの取り込みを実行できない", async () => {
  await refused({});
});

test("サービスは、閲覧・外部エージェントの接続・ファイルの書き出しを実行できる", async () => {
  assert.equal((await worker.get("/api/workspace")).status, 200);
  assert.equal((await worker.get("/api/sources")).status, 200);
  assert.equal((await worker.get("/api/conversations")).status, 200);
  const events = await worker.get("/api/events");
  assert.equal(events.status, 200);
  await events.body.cancel();
  const listed = await worker.post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, { Accept: "application/json, text/event-stream" });
  assert.equal(listed.status, 200, await listed.clone().text());
});

test("主体を偽装するヘッダーを付けても、権限は変わらない", async () => {
  await refused(claimed);
  await refused({ "x-maat-claims": claimed["X-Maat-Claims"] });
});
