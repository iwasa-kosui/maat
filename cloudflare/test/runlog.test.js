import assert from "node:assert/strict";
import { test } from "node:test";
import { JSPI, openWorkshop } from "./inprocess.js";

const PLAN = `plan

task choose-days "分館へ本を運ぶ曜日を決める" {
  description "分館の開館日に合わせる"
}
`;

const RUN_LIMIT = 1_048_576;
const INDEX = "runlog/index.json";

const batch = (seq, text) => ({
  task: "choose-days",
  occupancy: "exec-1",
  stream: 1000,
  entries: [{ seq, at: 2000, kind: "message", text }],
  omitted: 0,
});

test("実行ログの追記は runlog の行を保存し、上限を超えた追記は古いまとまりの行を削除する", { skip: !JSPI }, async (t) => {
  const { storage, request } = await openWorkshop();
  const accepted = async (method, path, body) => {
    const response = await request(method, path, body);
    const text = await response.text();
    assert.equal(response.status, 200, text);
    return JSON.parse(text);
  };
  const changes = () => storage.db.prepare("SELECT total_changes() AS total").get().total;
  const stored = () => storage.db.prepare("SELECT name FROM files WHERE name LIKE 'runlog/%' ORDER BY name").all().map((row) => row.name);
  const appended = async (given) => {
    const before = changes();
    const reply = await accepted("POST", "/api/factory/log", given);
    return { reply, rows: changes() - before };
  };

  await accepted("PUT", "/api/sources", { "plan.maat": PLAN });
  await accepted("POST", "/api/factory/settings", { kind: "designate-task", task: "choose-days", repository: "https://github.com/example/library" });
  await accepted("POST", "/api/factory/claim", { session: "executor", environment: "local", run: "run-exec-1", occupancy: "exec-1" });

  const first = await appended(batch(1, "開館日を確認します"));
  assert.deepEqual(first.reply, { run: "run-exec-1", accepted: 1 });
  assert.deepEqual(stored(), ["runlog/index.json", "runlog/run-exec-1/1.json"].sort());

  const index = JSON.parse(storage.db.prepare("SELECT body FROM files WHERE name = ?").get(INDEX).body);
  index.runs[0].bytes[0] = RUN_LIMIT;
  storage.db.prepare("UPDATE files SET body = ? WHERE name = ?").run(JSON.stringify(index), INDEX);

  const second = await appended(batch(2, "返却棚を確認します"));
  assert.deepEqual(second.reply, { run: "run-exec-1", accepted: 1 });
  assert.deepEqual(stored(), ["runlog/index.json", "runlog/run-exec-1/2.json"].sort());
  const page = await accepted("GET", "/api/factory/log?run=run-exec-1");
  assert.deepEqual([page.first, page.next, page.trimmed, page.entries.map((entry) => entry.text)], [2, 3, true, ["返却棚を確認します"]]);

  t.diagnostic(`total_changes: 追記 ${first.rows} 行、まとまりを削除する追記 ${second.rows} 行`);
  assert.deepEqual([first.rows, second.rows], [2, 3]);
});
