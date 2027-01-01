import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { cleanups, librarySources, startWorker } from "./harness.js";
import { JSPI, openStorage, openWorkshop } from "./inprocess.js";

const ADD_GUEST = [{ op: "add_element", element: { id: "guest", kind: "actor", name: "来館者" } }];
const BROKEN = { "rdra.maat": "これは壊れている {" };

const cleanup = cleanups();
let worker;
before(async () => {
  worker = await startWorker();
  cleanup.add(worker.stop);
});
after(cleanup.run);

async function saved() {
  const response = await worker.get("/api/sources");
  assert.equal(response.status, 200);
  return { version: response.headers.get("Maat-Version"), sources: await response.json() };
}

const take = (sources, expected) => worker.put("/api/sources", sources, expected === undefined ? {} : { "Maat-Expected-Version": expected });

async function refusedAs(response, status, code) {
  assert.equal(response.status, status, await response.clone().text());
  assert.match(response.headers.get("Content-Type"), /^application\/json/);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  const body = await response.json();
  assert.equal(body.code, code);
  assert.ok(body.error);
}

const renamed = async (name) => ({ "rdra.maat": (await librarySources())["rdra.maat"].replace('actor member "会員"', `actor member "${name}"`) });

test("空のプロジェクトは、本文が空で版が 0", async () => {
  assert.deepEqual(await saved(), { version: "0", sources: {} });
});

test("現在の版を指定した取り込みは成功し、応答と続く書き出しの版が一致する", async () => {
  const taken = await take(await librarySources(), "0");
  assert.equal(taken.status, 200, await taken.clone().text());
  const version = taken.headers.get("Maat-Version");
  assert.equal(version, "1");
  assert.equal(String((await taken.json()).version), version);
  assert.equal((await saved()).version, version);
});

test("古い版か先の版を指定した取り込みは 409 で、何も変わらない", async () => {
  const before = await saved();
  for (const expected of ["0", "99"]) await refusedAs(await take(await renamed("利用者"), expected), 409, "conflict");
  assert.deepEqual(await saved(), before);
});

test("数字だけではない版は 400 で、何も変わらない", async () => {
  const before = await saved();
  for (const expected of ["", "+1", "-1", "1.5", "1e0", "0x1", "1 1", "1, 1", "\u00a01", "99999999999999999999"]) {
    await refusedAs(await take(await renamed("利用者"), expected), 400, "malformed");
  }
  assert.deepEqual(await saved(), before);
});

test("版が一致しても内容を読み取れなければ 422 で、何も変わらない", async () => {
  const before = await saved();
  const refused = await take(BROKEN, before.version);
  assert.equal(refused.status, 422, await refused.clone().text());
  assert.deepEqual(await saved(), before);
});

test("版を指定しない取り込みは、これまでどおり成功する", async () => {
  const before = await saved();
  const taken = await take(await renamed("利用者"));
  assert.equal(taken.status, 200, await taken.clone().text());
  assert.equal(taken.headers.get("Maat-Version"), String(Number(before.version) + 1));
  assert.match((await saved()).sources["rdra.maat"], /actor member "利用者"/);
});

test("MCP の変更の後は、変更前の版を指定した取り込みが 409 になる", async () => {
  const before = await saved();
  const proposed = await worker.post("/mcp", {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "propose_changes", arguments: { version: Number(before.version), reason: "来館者を追加する", operations: ADD_GUEST } },
  }, { Accept: "application/json, text/event-stream" });
  const answered = await proposed.json();
  assert.ok(!answered.result?.isError && !answered.error, JSON.stringify(answered));
  const changed = await saved();
  assert.notEqual(changed.version, before.version);
  await refusedAs(await take(before.sources, before.version), 409, "conflict");
  assert.deepEqual(await saved(), changed);
});

test("Origin のない取り込みも、版を照合する", async () => {
  const before = await saved();
  const put = (sources, expected) =>
    fetch(`${worker.base}/api/sources`, { method: "PUT", headers: { "Maat-Expected-Version": expected }, body: JSON.stringify(sources) });
  await refusedAs(await put(await renamed("来訪者"), "0"), 409, "conflict");
  assert.deepEqual(await saved(), before);
  const taken = await put(await renamed("来訪者"), before.version);
  assert.equal(taken.status, 200, await taken.clone().text());
  assert.equal(taken.headers.get("Maat-Version"), (await saved()).version);
});

const inProcess = async () => {
  const storage = openStorage();
  const { request } = await openWorkshop(storage);
  assert.equal((await request("PUT", "/api/sources", await librarySources())).status, 200);
  const stored = () => ({
    history: storage.db.prepare("SELECT body FROM lines WHERE name = 'history.jsonl' ORDER BY id").all(),
    files: storage.db.prepare("SELECT name, body FROM files ORDER BY name").all(),
  });
  return { storage, request, stored };
};

test("保存した内容が壊れていても、版を照合して取り込みで修復できる", { skip: !JSPI }, async () => {
  const { storage, request, stored } = await inProcess();
  storage.db.prepare("UPDATE files SET body = ? WHERE name = 'rdra.maat'").run(BROKEN["rdra.maat"]);
  const found = await request("GET", "/api/sources");
  assert.equal(found.headers.get("Maat-Version"), "1");
  const before = stored();
  const library = await librarySources();
  assert.equal((await request("PUT", "/api/sources", library, { "Maat-Expected-Version": "0" })).status, 409);
  assert.deepEqual(stored(), before);
  const repaired = await request("PUT", "/api/sources", library, { "Maat-Expected-Version": "1" });
  assert.equal(repaired.status, 200, await repaired.clone().text());
});

test("履歴を読めない場合は、版を付けずに書き出し、版を指定した取り込みは 422 になる", { skip: !JSPI }, async () => {
  const { storage, request, stored } = await inProcess();
  storage.db.exec("DELETE FROM files WHERE name LIKE 'headings/%'; UPDATE lines SET body = 'broken' WHERE name = 'history.jsonl'");
  const before = stored();
  const found = await request("GET", "/api/sources");
  assert.equal(found.status, 200);
  assert.equal(found.headers.get("Maat-Version"), null);
  assert.deepEqual(Object.keys(await found.json()).sort(), Object.keys(await librarySources()).sort());
  const refused = await request("PUT", "/api/sources", await renamed("利用者"), { "Maat-Expected-Version": "1" });
  assert.equal(refused.status, 422);
  assert.equal((await refused.json()).code, "unverified");
  assert.deepEqual(stored(), before);
});
