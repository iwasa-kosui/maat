import assert from "node:assert/strict";
import { test } from "node:test";
import { librarySources, startModel, until } from "./harness.js";
import { JSPI, openStorage, openWorkshop } from "./inprocess.js";

const ADD_GUEST = [{ op: "add_element", element: { id: "guest", kind: "actor", name: "来館者" } }];

const workspace = async (request) => (await request("GET", "/api/workspace")).json();
const sources = async (request) => (await request("GET", "/api/sources")).json();

const propose = async (request, version) => {
  const response = await request("POST", "/mcp", {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "propose_changes", arguments: { version, reason: "来館者を追加する", operations: ADD_GUEST } },
  }, { Accept: "application/json, text/event-stream" });
  const answered = await response.json();
  assert.ok(!answered.result?.isError && !answered.error, JSON.stringify(answered));
};

// 見出しと控えの表を持たない、以前の形式の保存内容を作る
async function oldHistory(records) {
  const storage = openStorage();
  const { request } = await openWorkshop(storage);
  assert.equal((await request("PUT", "/api/sources", await librarySources())).status, 200);
  const { db } = storage;
  const first = JSON.parse(db.prepare("SELECT body FROM lines WHERE name = 'history.jsonl'").get().body);
  db.exec("DELETE FROM lines; DELETE FROM files WHERE name LIKE 'headings/%' OR name LIKE 'notes/%'");
  const insert = db.prepare("INSERT INTO lines (name, body) VALUES ('history.jsonl', ?)");
  let rdra = first.rdra;
  for (let number = 1; number <= records; number++) {
    rdra = number === 1 ? first.rdra : first.rdra.replace('actor member "会員"', `actor member "会員（改${number}）"`);
    const action = number === 1 ? "manual-edit" : "session-change";
    insert.run(JSON.stringify({ ...first, sequence: number, action, reason: number === 1 ? "" : `名称の変更 ${number}`, rdra }));
  }
  assert.notEqual(rdra, first.rdra);
  db.prepare("UPDATE files SET body = ? WHERE name = 'rdra.maat'").run(rdra);
  db.prepare("UPDATE files SET body = ? WHERE name = 'applied'").run(`${records}\n`);
  return storage;
}

function countingBodies(storage) {
  const counter = { read: 0 };
  const { exec } = storage.sql;
  storage.sql.exec = (query, ...params) => {
    const found = exec(query, ...params);
    if (!/^SELECT id, body FROM lines/.test(query) || params[0] !== "history.jsonl") return found;
    const rows = found.toArray();
    counter.read += rows.length;
    return { toArray: () => rows };
  };
  return counter;
}

test("以前の形式の履歴を開き、取り消しと手作業の編集の取り込みができる", { skip: !JSPI }, async () => {
  const storage = await oldHistory(4);
  const lines = () => storage.db.prepare("SELECT body FROM lines ORDER BY id").all().map(({ body }) => body);
  const before = lines();
  const { request } = await openWorkshop(storage);
  const opened = await workspace(request);
  assert.equal(opened.version, 4);
  assert.deepEqual(opened.agent.unrecorded.map(({ version }) => version), [2, 3, 4]);
  assert.match(JSON.stringify(opened.agent.unrecorded[2].items), /会員（改3）.*会員（改4）|会員（改4）.*会員（改3）/);
  assert.deepEqual(lines(), before);

  const undone = await request("POST", "/api/undo", { version: 4, target: 4 });
  assert.equal(undone.status, 200, await undone.clone().text());
  assert.match((await sources(request))["rdra.maat"], /会員（改3）/);

  const edited = (await sources(request))["rdra.maat"].replace("会員（改3）", "利用者");
  assert.equal((await request("PUT", "/api/sources", { "rdra.maat": edited })).status, 200);
  assert.equal((await workspace(request)).version, 6);
  assert.equal(JSON.parse(lines()[5]).action, "manual-edit");
});

test("600件の履歴でも、通常の要求が読む本文の件数は一定", { skip: !JSPI }, async () => {
  const counted = async (records) => {
    const storage = await oldHistory(records);
    const { request } = await openWorkshop(storage);
    await workspace(request);
    const counter = countingBodies(storage);
    const reads = {};
    const measure = async (name, run) => {
      const start = counter.read;
      await run();
      reads[name] = counter.read - start;
    };
    await measure("view", () => workspace(request));
    await measure("decide", async () => {
      const question = (await (await request("GET", "/api/workspace?question=phone-reservation")).json()).question;
      const decision = { version: records, question: "phone-reservation", option: question.options[1].id, reason: "手間を減らす", accepted: "待ち時間が延びる", deviations: [] };
      assert.equal((await request("POST", "/api/decide", decision)).status, 200);
    });
    await measure("apply", () => propose(request, records + 1));
    await measure("viewAfterApply", () => workspace(request));
    await measure("undo", async () => {
      assert.equal((await request("POST", "/api/undo", { version: records + 2, target: records + 2 })).status, 200);
    });
    await measure("viewAfterUndo", () => workspace(request));
    return reads;
  };
  const few = await counted(5);
  const many = await counted(600);
  assert.deepEqual(many, few);
  assert.equal(many.view, 1);
  assert.ok(Object.values(many).every((count) => count <= 4), JSON.stringify(many));
});

test("対話の適用の途中で保存に失敗したら、履歴もファイルも変えない", { skip: !JSPI }, async () => {
  const model = await startModel([
    async ({ call, finish }) => { call(0, "propose_changes", { reason: "来館者を追加する", operations: ADD_GUEST }); finish("tool_calls"); },
    async ({ text, finish }) => { text("追加しました"); finish("stop"); },
  ]);
  try {
    const storage = openStorage();
    const { request } = await openWorkshop(storage, { MAAT_LITELLM_URL: model.url, MAAT_LITELLM_MODEL: "test-model" });
    assert.equal((await request("PUT", "/api/sources", await librarySources())).status, 200);
    const stored = () => ({
      history: storage.db.prepare("SELECT body FROM lines WHERE name = 'history.jsonl' ORDER BY id").all(),
      files: storage.db.prepare("SELECT name, body FROM files ORDER BY name").all(),
    });
    const before = stored();
    const { exec } = storage.sql;
    let failed = false;
    storage.sql.exec = (query, ...params) => {
      if (/^INSERT INTO files /.test(query) && params[0] === "applied") {
        failed = true;
        throw new Error("database or disk is full: SQLITE_FULL");
      }
      return exec(query, ...params);
    };

    assert.equal((await request("POST", "/api/messages", { text: "来館者も借りる" })).status, 202);
    const after = await until(async () => {
      const found = await workspace(request);
      return !found.agent.busy && found.agent.failure ? found : null;
    });
    assert.ok(failed);
    assert.match(after.agent.failure, /保存できる容量の上限/);
    assert.equal(after.version, 1);
    assert.deepEqual(stored(), before);
  } finally {
    await model.stop();
  }
});
