import assert from "node:assert/strict";
import { test } from "node:test";
import { listen, startModel, startWorker, until, withCleanup } from "./harness.js";

const KEY = "sk-test-secret";

async function stage(script, run) {
  await withCleanup(async (cleanup) => {
    const model = await startModel(script);
    cleanup.add(model.stop);
    const worker = await startWorker({ vars: { MAAT_LITELLM_URL: model.url, MAAT_LITELLM_MODEL: "test-model", MAAT_LITELLM_API_KEY: KEY } });
    cleanup.add(worker.stop);
    const feed = await listen(worker);
    cleanup.add(feed.close);
    await run({ model, worker, feed });
  });
}

const say = async (worker, text) => {
  const response = await worker.post("/api/messages", { text });
  assert.equal(response.status, 202, await response.clone().text());
};
const finished = (feed, count = 1) => until(() => feed.events.filter(({ event }) => event === "done").length >= count);
const ADD = { reason: "利用者を追加する", operations: [{ op: "add_element", element: { id: "member", kind: "actor", name: "会員" } }] };

test("ツールで変更を適用し、応答を保存する。応答の間も画面を操作できる", async () => {
  let resume;
  const held = new Promise((resolve) => { resume = resolve; });
  await stage([
    async ({ text, call, finish }) => {
      text("会員を");
      await held;
      text("追加します");
      call(0, "propose_changes", ADD);
      finish("tool_calls");
    },
    async ({ text, finish }) => { text("追加しました"); finish("stop"); },
  ], async ({ model, worker, feed }) => {
    await say(worker, "会員が本を借りる");
    await until(() => feed.events.some(({ event }) => event === "text"));
    const during = await worker.json("/api/workspace");
    assert.equal(during.agent.busy, true);
    assert.match(during.agent.draft, /会員を/);
    assert.equal((await worker.post("/api/messages", { text: "割り込み" })).status, 409);
    resume();
    await finished(feed);

    const after = await worker.json("/api/workspace");
    assert.equal(after.agent.busy, false);
    assert.equal(after.agent.failure, "");
    assert.equal(after.conversation.length, 2);
    assert.match(after.conversation[1].text, /追加しました/);
    assert.equal(after.conversation[1].changes.length, 1);
    assert.match((await worker.json("/api/sources"))["rdra.maat"], /member/);
    assert.ok(feed.events.some(({ event }) => event === "applied"));

    assert.equal(model.requests.length, 2);
    assert.equal(model.requests[0].headers.authorization, `Bearer ${KEY}`);
    assert.equal(model.requests[0].url, "/v1/chat/completions");
    assert.ok(!JSON.stringify(model.requests.map(({ body }) => body)).includes(KEY));
    assert.ok(!worker.log().includes(KEY) || worker.log().indexOf(KEY) < worker.log().indexOf("Ready"));
  });
});

test("応答の間に画面で決めた変更を、応答が上書きしない", async () => {
  let resume;
  const held = new Promise((resolve) => { resume = resolve; });
  await stage([
    async ({ text, call, finish }) => { text("少々"); await held; call(0, "propose_changes", ADD); finish("tool_calls"); },
    async ({ text, finish }) => { text("確認しました"); finish("stop"); },
    async ({ text, finish }) => { text("確認しました"); finish("stop"); },
  ], async ({ worker, feed }) => {
    await say(worker, "会員が本を借りる");
    await until(() => feed.events.some(({ event }) => event === "text"));
    const put = await worker.put("/api/sources", { "rdra.maat": 'method rdra\n\nactor librarian "司書"\n' });
    assert.equal(put.status, 200, await put.clone().text());
    resume();
    await finished(feed);
    assert.match((await worker.json("/api/sources"))["rdra.maat"], /librarian/);
    assert.equal((await worker.json("/api/workspace")).agent.busy, false);
  });
});

test("接続先の失敗を画面に伝え、次の発言を受け付ける", async () => {
  await stage([
    async ({ response }) => response.writeHead(401).end(`invalid key ${KEY}`),
    async ({ text, response }) => { text("途中"); setTimeout(() => response.destroy(), 100); },
    async ({ text, finish }) => { text("はい"); finish("stop"); },
  ], async ({ worker, feed }) => {
    await say(worker, "一つ目");
    await finished(feed, 1);
    const refused = await worker.json("/api/workspace");
    assert.match(JSON.stringify(refused), /401/);
    assert.ok(!JSON.stringify(refused).includes(KEY));
    await say(worker, "二つ目");
    await finished(feed, 2);
    assert.equal((await worker.json("/api/workspace")).agent.busy, false);
    await say(worker, "三つ目");
    await finished(feed, 3);
    const { conversation } = await worker.json("/api/workspace");
    assert.equal(conversation.at(-1).text, "はい");
  });
});

test("画面を閉じても、30秒を超える応答を最後まで保存する", { timeout: 90_000 }, async () => {
  await stage([
    async ({ text, finish }) => {
      text("長く");
      await new Promise((resolve) => setTimeout(resolve, 35_000));
      text("考えました");
      finish("stop");
    },
  ], async ({ worker, feed }) => {
    await say(worker, "考えて");
    await until(() => feed.events.some(({ event }) => event === "text"));
    feed.close();
    await new Promise((resolve) => setTimeout(resolve, 36_000));
    const { conversation, agent } = await until(async () => {
      const found = await worker.json("/api/workspace");
      return found.agent.busy ? null : found;
    });
    assert.equal(agent.failure, "");
    assert.equal(conversation.at(-1).text, "長く考えました");
  });
});

test("回答ではない発言の後も、チャットの論点は回答待ちのまま残り、古い論点への回答は受け付けない", async () => {
  await stage([
    async ({ call, finish }) => {
      call(0, "ask", { phase: "analysis", question: "どちらを優先しますか", reply: "確認します。", choices: [{ label: "待つ会員" }] });
      finish("tool_calls");
    },
    async ({ text, finish }) => { text("督促を確認します"); finish("stop"); },
    async ({ text, finish }) => { text("承知しました"); finish("stop"); },
  ], async ({ worker, feed }) => {
    await say(worker, "延長を見直したい");
    await finished(feed, 1);
    const { key } = (await worker.json("/api/workspace")).focus.asked;

    const stale = await worker.post("/api/messages", { text: "古い論点への回答", asked: "gone" });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).code, "question-changed");

    assert.equal((await worker.post("/api/messages", { text: "督促も見直したい", asked: "" })).status, 202);
    await finished(feed, 2);
    const waiting = await worker.json("/api/workspace");
    assert.equal(waiting.focus.asked.open, true);
    assert.equal(waiting.conversation.at(-1).text, "督促を確認します");
    assert.equal((await worker.json("/api/conversations")).conversations[0].activity, "waiting");

    assert.equal((await worker.post("/api/messages", { text: "待つ会員", asked: key })).status, 202);
    await finished(feed, 3);
    assert.equal((await worker.json("/api/workspace")).focus.asked.open, false);
    assert.equal((await worker.json("/api/conversations")).conversations[0].activity, "idle");
  });
});
