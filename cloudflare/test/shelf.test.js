import assert from "node:assert/strict";
import { test } from "node:test";
import { Shelf } from "../src/shelf.js";
import { openStorage, ROW_BYTES } from "./inprocess.js";

const large = (head) => head + "aé予📚".repeat(400_000);

test("分割する前の形式で保存した内容を読める", () => {
  const storage = openStorage();
  storage.db.exec("CREATE TABLE files (name TEXT PRIMARY KEY, body TEXT NOT NULL) WITHOUT ROWID");
  storage.db.exec("CREATE TABLE lines (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, body TEXT NOT NULL)");
  storage.db.exec("INSERT INTO files VALUES ('rdra.maat', 'method rdra')");
  storage.db.exec("INSERT INTO lines (name, body) VALUES ('history.jsonl', 'one'), ('history.jsonl', 'two')");
  const shelf = new Shelf(storage);
  assert.equal(shelf.read("rdra.maat"), "method rdra");
  assert.equal(shelf.read("history.jsonl"), "one\ntwo\n");
  shelf.append("history.jsonl", "three");
  assert.equal(shelf.read("history.jsonl"), "one\ntwo\nthree\n");
});

test("大きな値は文字の途中で切らずに分割し、順に結合する", () => {
  const storage = openStorage();
  const shelf = new Shelf(storage);
  for (const head of ["", "a", "aa", "aaa"]) {
    shelf.write("rdra.maat", large(head));
    assert.ok(shelf.read("rdra.maat") === large(head));
    const stored = storage.db.prepare("SELECT body FROM files UNION ALL SELECT body FROM file_parts").all();
    assert.ok(stored.length > 1);
    assert.ok(stored.every(({ body }) => body.isWellFormed() && !body.includes("\uFFFD") && Buffer.byteLength(body) < ROW_BYTES));
  }
  shelf.write("rdra.maat", "small");
  assert.equal(shelf.read("rdra.maat"), "small");
  for (const line of [large("1"), "2", large("3")]) shelf.append("history.jsonl", line);
  shelf.append("turns.jsonl", "other");
  assert.ok(shelf.read("history.jsonl") === `${large("1")}\n2\n${large("3")}\n`);
  assert.equal(shelf.read("turns.jsonl"), "other\n");
  assert.equal(shelf.read("conversation.jsonl"), null);
});

test("分割の途中で保存に失敗したら、元の値を残す", () => {
  const storage = openStorage();
  const shelf = new Shelf(storage);
  shelf.write("rdra.maat", "before");
  const { exec } = storage.sql;
  storage.sql.exec = (query, ...params) => {
    if (/^INSERT INTO (file|line)_parts/.test(query)) throw new Error("database or disk is full: SQLITE_FULL");
    return exec(query, ...params);
  };
  for (const save of [() => shelf.write("rdra.maat", large("")), () => shelf.append("history.jsonl", large(""))]) {
    assert.throws(save, { name: "StorageFull", message: "保存できる容量の上限を超えたため、保存できません" });
  }
  storage.sql.exec = exec;
  assert.equal(shelf.read("rdra.maat"), "before");
  assert.equal(shelf.read("history.jsonl"), null);
});
