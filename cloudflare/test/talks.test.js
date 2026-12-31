import assert from "node:assert/strict";
import { test } from "node:test";
import { listen, startModel, startWorker, until } from "./harness.js";
import { JSPI, openStorage, openWorkshop } from "./inprocess.js";

const reply = (words) => async ({ text, finish }) => { text(words); finish("stop"); };

test("再起動しても、チャットの一覧と発言と題名が残る", async () => {
  const model = await startModel([reply("一つ目の応答です"), reply("二つ目の応答です")]);
  const vars = { MAAT_LITELLM_URL: model.url, MAAT_LITELLM_MODEL: "test-model" };
  let worker = await startWorker({ vars });
  try {
    const feed = await listen(worker);
    const finished = (count) => until(() => feed.events.filter(({ event }) => event === "done").length >= count);
    const created = await worker.post("/api/conversations", {});
    assert.equal(created.status, 201, await created.clone().text());
    const { conversation } = await created.json();
    assert.equal((await worker.post("/api/messages", { text: "貸出を延長したい" })).status, 202);
    await finished(1);
    assert.equal((await worker.post("/api/messages", { text: "督促を見直したい", conversation })).status, 202);
    await finished(2);
    assert.deepEqual(feed.events.filter(({ event }) => event === "done").map(({ data }) => data.conversation), ["main", conversation]);
    const renamed = await worker.post("/api/conversations/title", { conversation, title: "督促の相談" });
    assert.equal(renamed.status, 200, await renamed.clone().text());
    feed.close();
    const before = await worker.json("/api/conversations");

    await worker.stop({ keep: true });
    worker = await startWorker({ state: worker.state, vars });
    assert.deepEqual(await worker.json("/api/conversations"), before);
    assert.deepEqual(before.conversations.map(({ id, title }) => [id, title]), [["main", "貸出を延長したい"], [conversation, "督促の相談"]]);
    const first = await worker.json("/api/workspace");
    const second = await worker.json(`/api/workspace?conversation=${conversation}`);
    assert.deepEqual(first.conversation.map(({ text }) => text), ["貸出を延長したい", "一つ目の応答です"]);
    assert.deepEqual(second.conversation.map(({ text }) => text), ["督促を見直したい", "二つ目の応答です"]);
    assert.equal(model.requests[1].body.messages.some(({ content }) => String(content).includes("貸出を延長したい")), false);
  } finally {
    await worker.stop();
    await model.stop();
  }
});

test("応答中に Durable Object が失敗しても、応答していたチャットに理由を残して次を受け付ける", { skip: !JSPI }, async (t) => {
  t.mock.method(console, "error", () => {});
  const model = await startModel([reply("保存できない応答です"), reply("はい")]);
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
  try {
    const { request } = await openWorkshop(storage, { MAAT_LITELLM_URL: model.url, MAAT_LITELLM_MODEL: "test-model" });
    const state = async (path) => (await request("GET", path)).json();
    const idle = (path) => until(async () => {
      const found = await state(path);
      return found.agent.busy ? null : found;
    });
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
