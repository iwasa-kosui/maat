import assert from "node:assert/strict";
import { test } from "node:test";
import { JSPI, openWorkshop } from "./inprocess.js";

test("変更の差分は要求をまたいで保持し、日付が変われば計算し直す", { skip: !JSPI }, async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 5, 1, 3) });
  const { storage, request } = await openWorkshop();
  const reason = async () => (await (await request("GET", "/api/workspace")).json()).agent.unrecorded[0].reason;

  const proposed = await request("POST", "/mcp", {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "propose_changes", arguments: { version: 0, reason: "追加した理由", operations: [{ op: "add_element", element: { id: "guest", kind: "actor", name: "来館者" } }] } },
  }, { Accept: "application/json, text/event-stream" });
  assert.equal(proposed.status, 200, await proposed.clone().text());
  assert.equal(await reason(), "追加した理由");

  storage.db.exec("UPDATE lines SET body = replace(body, '追加した理由', '書き換えた理由') WHERE name = 'history.jsonl'");
  assert.equal(await reason(), "追加した理由");

  t.mock.timers.setTime(Date.UTC(2026, 5, 2, 3));
  assert.equal(await reason(), "書き換えた理由");
});
