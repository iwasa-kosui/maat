import assert from "node:assert/strict";
import { test } from "node:test";
import { migrate, MIGRATIONS } from "../src/schema.js";
import { Session } from "../src/session.js";
import { openStorage, registerRuntime } from "./inprocess.js";

const DAY = 24 * 60 * 60 * 1000;
const OLD_PROJECTS = "CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL) WITHOUT ROWID";

const rows = (storage, query, ...params) => storage.sql.exec(query, ...params).toArray().map((row) => ({ ...row }));
const schema = (storage) => rows(storage, "SELECT name, sql FROM sqlite_master ORDER BY name");

function existing() {
  const storage = openStorage();
  storage.sql.exec(OLD_PROJECTS);
  storage.sql.exec("INSERT INTO projects (id, name, created_at) VALUES (?, ?, ?)", "library", "図書館", 5);
  return storage;
}

async function openRegistry(storage = openStorage()) {
  registerRuntime();
  const { Registry } = await import("../src/registry.js");
  return { storage, registry: new Registry({ storage }, {}) };
}

test("既存の表だけがある状態から移行し、2回実行しても結果は変わらない", () => {
  const storage = existing();
  migrate(storage, 10);
  const [columns, applied] = [schema(storage), rows(storage, "SELECT * FROM schema_versions")];
  assert.deepEqual(applied, [{ version: 1, applied_at: 10 }, { version: 2, applied_at: 10 }]);
  assert.deepEqual(columns.map(({ name }) => name).filter((name) => !name.startsWith("sqlite_")), ["memberships", "projects", "schema_versions", "sessions", "tokens", "tokens_user", "users"]);
  assert.deepEqual(rows(storage, "SELECT * FROM projects"), [{ id: "library", name: "図書館", created_at: 5, visibility: "private", rostered: 0 }]);
  migrate(storage, 20);
  assert.deepEqual(schema(storage), columns);
  assert.deepEqual(rows(storage, "SELECT * FROM schema_versions"), applied);
});

test("移行の途中で失敗したら、何も残さず、次の実行で適用する", () => {
  const storage = existing();
  const before = schema(storage);
  const broken = [MIGRATIONS[0], ["CREATE TABLE extra (id INTEGER)", "ALTER TABLE absent ADD COLUMN x TEXT"]];
  assert.throws(() => migrate(storage, 10, broken));
  assert.deepEqual(schema(storage), before);
  migrate(storage, 20);
  assert.deepEqual(rows(storage, "SELECT * FROM schema_versions"), [{ version: 1, applied_at: 20 }, { version: 2, applied_at: 20 }]);
});

test("移行の後も、以前のコードの読み書きが動く", async () => {
  const { storage } = await openRegistry(existing());
  storage.sql.exec(OLD_PROJECTS);
  storage.sql.exec("INSERT INTO projects (id, name, created_at) VALUES (?, ?, ?)", "archive", "資料室", 9);
  assert.deepEqual(rows(storage, "SELECT id, name, created_at AS createdAt FROM projects ORDER BY created_at, id"), [
    { id: "library", name: "図書館", createdAt: 5 },
    { id: "archive", name: "資料室", createdAt: 9 },
  ]);
  assert.deepEqual(rows(storage, "SELECT visibility, rostered FROM projects WHERE id = 'archive'"), [{ visibility: "private", rostered: 0 }]);
});

test("ログインしていない作成は、今までどおりの値を返し、所属を登録しない", async () => {
  const { storage, registry } = await openRegistry();
  const made = registry.create({ id: "archive", name: "資料室" });
  assert.deepEqual(Object.keys(made.project).sort(), ["createdAt", "id", "name"]);
  assert.deepEqual(Object.keys({ ...registry.list()[0] }).sort(), ["createdAt", "id", "name"]);
  assert.deepEqual(rows(storage, "SELECT rostered FROM projects"), [{ rostered: 0 }]);
  assert.deepEqual(rows(storage, "SELECT * FROM memberships"), []);
});

const signing = (hash, userId, now, login = "octocat", replaced = null) =>
  ({ user: { id: userId, login, updatedAt: now }, session: Session.open(hash, userId, now), replaced, owner: null });

test("セッションは期限まで有効で、期限切れの行はログインのときに削除する", async () => {
  const { storage, registry } = await openRegistry();
  registry.signIn(signing("first", 7, 1000));
  assert.deepEqual(registry.signedIn("first", 1000 + 14 * DAY - 1), { id: 7, login: "octocat" });
  assert.equal(registry.signedIn("first", 1000 + 14 * DAY), null);
  assert.equal(registry.signedIn("unknown", 1000), null);
  assert.equal(rows(storage, "SELECT * FROM sessions").length, 1);
  registry.signIn(signing("second", 8, 1000 + 14 * DAY, "hubot"));
  assert.deepEqual(rows(storage, "SELECT hash FROM sessions"), [{ hash: "second" }]);
});

test("ログインのたびにログイン名を更新し、提示されたセッションだけを置き換える", async () => {
  const { storage, registry } = await openRegistry();
  registry.signIn(signing("laptop", 7, 1000));
  registry.signIn(signing("phone", 7, 2000));
  registry.signIn(signing("renewed", 7, 3000, "renamed", "laptop"));
  assert.equal(registry.signedIn("laptop", 3000), null);
  assert.deepEqual(registry.signedIn("phone", 3000), { id: 7, login: "renamed" });
  assert.deepEqual(rows(storage, "SELECT * FROM users"), [{ id: 7, login: "renamed", updated_at: 3000 }]);
  registry.signOut("phone");
  assert.equal(registry.signedIn("phone", 3000), null);
  assert.deepEqual(rows(storage, "SELECT hash FROM sessions"), [{ hash: "renewed" }]);
});
