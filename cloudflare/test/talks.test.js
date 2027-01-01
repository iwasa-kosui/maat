import assert from "node:assert/strict";
import { test } from "node:test";
import { listen, startModel, startWorker, until, withCleanup } from "./harness.js";
import { JSPI, openStorage, openWorkshop } from "./inprocess.js";

const reply = (words) => async ({ text, finish }) => { text(words); finish("stop"); };

test("再起動しても、会話の一覧と発言と題名が残る", async () => {
  await withCleanup(async (cleanup) => {
    const model = await startModel([reply("一つ目の応答です"), reply("二つ目の応答です")]);
    cleanup.add(model.stop);
    const vars = { MAAT_LITELLM_URL: model.url, MAAT_LITELLM_MODEL: "test-model" };
    let worker = await startWorker({ vars });
    cleanup.add(worker.stop);
    const feed = await listen(worker);
    cleanup.add(feed.close);
    const finished = (count) => until(() => feed.events.filter(({ event }) => event === "done").length >= count);
    assert.equal((await worker.post("/api/messages", { text: "貸出を延長したい" })).status, 202);
    await finished(1);
    const created = await worker.post("/api/conversations", {});
    assert.equal(created.status, 201, await created.clone().text());
    const { conversation } = await created.json();
    assert.equal((await worker.post("/api/messages", { text: "督促を見直したい", conversation })).status, 202);
    await finished(2);
    assert.deepEqual(feed.events.filter(({ event }) => event === "done").map(({ data }) => data.conversation), ["main", conversation]);
    const renamed = await worker.post("/api/conversations/title", { conversation, title: "督促の相談" });
    assert.equal(renamed.status, 200, await renamed.clone().text());
    feed.close();
    const before = await worker.json("/api/conversations");

    await worker.stop({ keep: true });
    worker = await startWorker({ state: worker.state, vars });
    cleanup.add(worker.stop);
    assert.deepEqual(await worker.json("/api/conversations"), before);
    assert.deepEqual(before.conversations.map(({ id, title }) => [id, title]), [["main", "貸出を延長したい"], [conversation, "督促の相談"]]);
    const first = await worker.json("/api/workspace");
    const second = await worker.json(`/api/workspace?conversation=${conversation}`);
    assert.deepEqual(first.conversation.map(({ text }) => text), ["貸出を延長したい", "一つ目の応答です"]);
    assert.deepEqual(second.conversation.map(({ text }) => text), ["督促を見直したい", "二つ目の応答です"]);
    assert.equal(model.requests[1].body.messages.some(({ content }) => String(content).includes("貸出を延長したい")), false);
  });
});

test("プロジェクトの識別子は、再起動しても同じで、保存先ごとに異なる", async () => {
  const identityOn = async (storage) => {
    const { request } = await openWorkshop(storage);
    return (await (await request("GET", "/api/workspace")).json()).project_id;
  };
  const storage = openStorage();
  const first = await identityOn(storage);
  assert.match(first, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.equal(await identityOn(storage), first);
  assert.notEqual(await identityOn(openStorage()), first);
});

test("応答中に Durable Object が失敗しても、応答していた会話に理由を残して次を受け付ける", { skip: !JSPI }, async (t) => {
  t.mock.method(console, "error", () => {});
  const storage = openStorage();
  const exec = storage.sql.exec;
  let failing = "";
  storage.sql.exec = (query, ...params) => {
    if (query.startsWith("INSERT INTO lines") && params[0] === failing && params[1].includes('"speaker":"agent"')) {
      failing = "";
      throw new Error("disk failed");
    }
    return exec(query, ...params);
  };
  const model = await startModel([reply("保存できない応答です"), reply("はい")]);
  try {
    const { request } = await openWorkshop(storage, { MAAT_LITELLM_URL: model.url, MAAT_LITELLM_MODEL: "test-model" });
    const state = async (path) => (await request("GET", path)).json();
    const idle = (path) => until(async () => {
      const found = await state(path);
      return found.agent.busy ? null : found;
    });
    assert.equal((await request("POST", "/api/conversations/title", { conversation: "main", title: "延長の相談" })).status, 200);
    const { conversation } = await (await request("POST", "/api/conversations", {})).json();
    failing = `conversation-${conversation}.jsonl`;
    assert.equal((await request("POST", "/api/messages", { text: "督促を見直したい", conversation })).status, 202);

    const failed = await idle(`/api/workspace?conversation=${conversation}`);
    assert.equal(failing, "");
    assert.match(failed.agent.failure, /内部でエラーが発生しました/);
    assert.deepEqual(failed.conversation.map(({ text }) => text), ["督促を見直したい"]);
    assert.equal((await state("/api/workspace")).agent.failure, "");
    assert.equal((await state("/api/conversations")).answering, "");

    assert.equal((await request("POST", "/api/messages", { text: "延長を見直したい" })).status, 202);
    const next = await idle("/api/workspace");
    await until(async () => (await state("/api/workspace")).conversation.length === 2);
    assert.equal(next.agent.failure, "");
    const names = storage.db.prepare("SELECT DISTINCT name FROM lines ORDER BY name").all().map(({ name }) => name);
    assert.deepEqual(names, ["conversation-" + conversation + ".jsonl", "conversation-index.jsonl", "conversation.jsonl", "turns.jsonl"]);
  } finally {
    await model.stop();
  }
});

test("再起動した後の画面の取得も、変わっていない会話の記録を読み直さない", { skip: !JSPI }, async () => {
  const storage = openStorage();
  const exec = storage.sql.exec;
  let read = [];
  storage.sql.exec = (query, ...params) => {
    if (query.startsWith("SELECT id, body FROM lines") && /^(conversation|turns)(-[0-9a-f]+)?\.jsonl$/.test(params[0])) read.push(params[0]);
    return exec(query, ...params);
  };
  const insert = (name, line) => storage.db.prepare("INSERT INTO lines (name, body) VALUES (?, ?)").run(name, JSON.stringify(line));
  const message = (id) => ({ format: 1, id, at: 5, speaker: "person", text: "延長を見直したい" });
  const turn = (id) => ({ format: 1, prompt: id, reply: id, applied: [], views: [], failure: "" });

  const first = await openWorkshop(storage);
  assert.equal((await first.request("POST", "/api/conversations/title", { conversation: "main", title: "延長の相談" })).status, 200);
  const chats = [];
  for (let index = 0; index < 50; index++) {
    const { conversation } = await (await first.request("POST", "/api/conversations", {})).json();
    chats.push(conversation);
    insert(`conversation-${conversation}.jsonl`, message(`p${index}`));
    insert(`turns-${conversation}.jsonl`, turn(`p${index}`));
  }
  for (const [index, conversation] of chats.entries()) {
    insert(`conversation-${conversation}.jsonl`, message(`q${index}`));
    insert(`turns-${conversation}.jsonl`, turn(`q${index}`));
  }
  read = [];
  assert.equal((await first.request("GET", "/api/workspace")).status, 200);
  assert.equal(read.length, 102);

  const restarted = await openWorkshop(storage);
  for (let round = 0; round < 2; round++) {
    read = [];
    assert.equal((await restarted.request("GET", "/api/workspace")).status, 200);
    assert.deepEqual(read, ["conversation.jsonl", "turns.jsonl"]);
  }
  assert.equal((await restarted.request("GET", "/api/conversations")).status, 200);
  read = [];
  const listed = await (await restarted.request("GET", "/api/conversations")).json();
  assert.equal(listed.conversations.length, 51);
  assert.equal(listed.conversations[1].title, "延長を見直したい");
  assert.equal(read.length, 0);

  insert(`conversation-${chats[7]}.jsonl`, message("again"));
  read = [];
  assert.equal((await restarted.request("GET", "/api/workspace")).status, 200);
  assert.deepEqual(read.sort(), [`conversation-${chats[7]}.jsonl`, "conversation.jsonl", `turns-${chats[7]}.jsonl`, "turns.jsonl"].sort());
});
