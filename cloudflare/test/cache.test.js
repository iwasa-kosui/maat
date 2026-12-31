import assert from "node:assert/strict";
import { test } from "node:test";
import { JSPI, openWorkshop } from "./inprocess.js";

test("変更の差分は要求をまたいで保持し、日付の表記は今日の年に合わせる", { skip: !JSPI }, async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 5, 1, 3) });
  const { storage, request } = await openWorkshop();
  const change = async () => (await (await request("GET", "/api/workspace")).json()).agent.unrecorded[0].items[0].detail;

  const proposed = await request("POST", "/mcp", {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "propose_changes", arguments: { version: 0, reason: "目標日を置く", operations: [{ op: "add_milestone", milestone: { id: "release", name: "公開", due: "2026-07-01" } }] } },
  }, { Accept: "application/json, text/event-stream" });
  assert.equal(proposed.status, 200, await proposed.clone().text());
  assert.match(await change(), /目標日「7月1日」/);

  storage.db.exec("UPDATE lines SET body = replace(body, '公開', '差し替え') WHERE name = 'history.jsonl'");
  t.mock.timers.setTime(Date.UTC(2027, 5, 1, 3));
  assert.match(await change(), /目標日「2026年7月1日」/);
});
