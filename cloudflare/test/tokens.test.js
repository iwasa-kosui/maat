import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import http from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { homeReply } from "../src/home.js";
import { migrate, MIGRATIONS } from "../src/schema.js";
import { AccessToken, bearerOf, Reach } from "../src/token.js";
import { cleanups, librarySources, startWorker, until, withCleanup } from "./harness.js";
import { JSPI, openStorage, registerRuntime } from "./inprocess.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2027, 0, 3, 1);
const SECRET = "client-secret-for-test";
const VALUE = /^maat_pat_[A-Za-z0-9_-]{43}$/;

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const rows = (storage, query, ...params) => storage.sql.exec(query, ...params).toArray().map((row) => ({ ...row }));
const asking = (label, extra = {}) => AccessToken.parseRequest({ label, kind: "person", ...extra }).request;
const agentOf = (label, project) => asking(label, { kind: "agent", project });

test("発行の要求は、名称・種類・対象・期限を検証し、期限の指定がなければ90日にする", () => {
  const parsed = AccessToken.parseRequest({ label: "  手元の端末  ", kind: "person" });
  assert.deepEqual(parsed.request, { label: "手元の端末", kind: "person", project: null, days: 90 });
  assert.ok(Object.isFrozen(parsed.request));
  assert.equal(AccessToken.parseRequest({ label: "ci", kind: "agent", project: "library", days: 365 }).request.days, 365);
  for (const input of [
    null, [], "x", {}, { label: "", kind: "person" }, { label: "a\nb", kind: "person" }, { label: "a".repeat(81), kind: "person" },
    { label: "a", kind: "admin" }, { label: "a", kind: "agent" }, { label: "a", kind: "agent", project: "A" }, { label: "a", kind: "person", project: "library" },
    { label: "a", kind: "person", days: 0 }, { label: "a", kind: "person", days: 366 }, { label: "a", kind: "person", days: 1.5 },
    { label: "a", kind: "person", days: "30" }, { label: "a", kind: "person", days: null }, { label: "a", kind: "person", userId: 1 },
  ]) {
    assert.equal(AccessToken.parseRequest(input).reason, "invalid", JSON.stringify(input));
  }
});

test("トークンは不変の値で、期限か失効の後は使えない", () => {
  const request = asking("端末", { days: 2 });
  const { token } = AccessToken.issue({ id: "id", hash: "hash", userId: 7, request, held: 0, member: false, now: 1000 });
  assert.ok(Object.isFrozen(token));
  assert.equal(token.expiresAt, 1000 + 2 * DAY);
  assert.equal(AccessToken.live(token, token.expiresAt - 1), true);
  assert.equal(AccessToken.live(token, token.expiresAt), false);
  const revoked = AccessToken.revoke(token, 7, 2000).token;
  assert.equal(revoked.revokedAt, 2000);
  assert.equal(token.revokedAt, null);
  assert.equal(AccessToken.live(revoked, 2000), false);
  assert.deepEqual(AccessToken.revoke(token, 8, 2000), AccessToken.revoke(undefined, 8, 2000));
  assert.equal(AccessToken.revoke(revoked, 7, 3000).reason, "missing");
  assert.equal(AccessToken.revoke(token, 7, token.expiresAt).reason, "missing");
  const used = AccessToken.used(token, "2027-01-03");
  assert.equal(used.usedOn, "2027-01-03");
  assert.equal(AccessToken.used(used, "2027-01-03"), null);
});

test("maat のトークンだけを取り出し、ほかの Bearer は対象にしない", () => {
  const value = AccessToken.value("a".repeat(43));
  assert.match(value, VALUE);
  assert.deepEqual(bearerOf(`Bearer ${value}`), { kind: "maat", value });
  assert.deepEqual(bearerOf(`bearer  ${value}`), { kind: "maat", value });
  for (const other of [null, "", "Bearer abc", "Basic dXNlcg==", "Bearer maat_pa"]) assert.equal(bearerOf(other).kind, "other", String(other));
  for (const broken of [`Bearer ${value}x`, "Bearer maat_pat_", `Bearer abc, Bearer ${value}`, `Basic ${value}`, value]) {
    assert.equal(bearerOf(broken).kind, "malformed", broken);
  }
});

test("エージェント用の対象は1つのプロジェクトで、トークンの要求はログインの経路に届かない", () => {
  const agent = { kind: "agent", project: "library" };
  for (const kind of ["project", "bare"]) {
    assert.equal(Reach.of(agent, { kind, id: "library" }), "within");
    assert.equal(Reach.of(agent, { kind, id: "archive" }), "hidden");
  }
  for (const kind of ["home", "projects", "named", "auth"]) assert.equal(Reach.of(agent, { kind }), "beyond", kind);
  for (const kind of ["home", "projects", "named", "session", "project"]) assert.equal(Reach.of({ kind: "person" }, { kind }), "within", kind);
  assert.equal(Reach.of({ kind: "person" }, { kind: "auth" }), "beyond");
});

test("トークンを管理できるのは、ブラウザでログインした本人だけ", { skip: !JSPI }, async () => {
  registerRuntime();
  const { tokenManagement } = await import("../src/account.js");
  const user = (credential) => ({ kind: "user", user: { id: 7, login: "octocat" }, credential });
  assert.equal(tokenManagement({ kind: "visitor" }), 401);
  assert.equal(tokenManagement(user({ kind: "browser" })), 204);
  assert.equal(tokenManagement(user({ kind: "person" })), 403);
  assert.equal(tokenManagement(user({ kind: "agent", project: "library" })), 403);
});

async function openRegistry(storage = openStorage()) {
  registerRuntime();
  const { Registry } = await import("../src/registry.js");
  const registry = new Registry({ storage }, {});
  for (const [id, login] of [[7, "octocat"], [8, "hubot"]]) {
    storage.sql.exec("INSERT INTO users (id, login, updated_at) VALUES (?, ?, ?)", id, login, NOW);
  }
  for (const [project, owner] of [["library", 7], ["archive", 8]]) {
    registry.create({ id: project, name: project });
    storage.sql.exec("INSERT INTO memberships (project_id, user_id, role) VALUES (?, ?, 'admin')", project, owner);
  }
  let serial = 0;
  const issue = (userId, request, now = NOW) => {
    serial += 1;
    const id = serial.toString(16).padStart(32, "0");
    return { id, hash: `hash-${serial}`, done: registry.issueToken({ id, hash: `hash-${serial}`, userId, request, now }) };
  };
  return { storage, registry, issue };
}

test("登録簿は、所属しているプロジェクトだけを対象にし、期限と失効を反映する", async () => {
  const { registry, issue } = await openRegistry();
  const own = issue(7, agentOf("ci", "library"));
  assert.equal(own.done.ok, true);
  assert.deepEqual(Object.keys(own.done.token).sort(), ["createdAt", "expiresAt", "id", "kind", "label", "project", "usedOn"]);
  for (const project of ["archive", "absent"]) {
    assert.deepEqual([issue(7, agentOf("x", project)).done.reason, issue(7, agentOf("x", project)).done.message], ["invalid", "対象には、所属しているプロジェクトを指定してください"]);
  }
  assert.deepEqual(registry.authenticate(own.hash, NOW), { kind: "user", user: { id: 7, login: "octocat" }, credential: { kind: "agent", project: "library" } });
  assert.equal(registry.authenticate("unknown", NOW), null);
  assert.equal(registry.authenticate(own.hash, own.done.token.expiresAt - 1).user.id, 7);
  assert.equal(registry.authenticate(own.hash, own.done.token.expiresAt), null);

  const others = registry.revokeToken({ id: own.id, userId: 8, now: NOW });
  const absent = registry.revokeToken({ id: "f".repeat(32), userId: 8, now: NOW });
  assert.deepEqual(others, absent);
  assert.equal(others.reason, "missing");
  assert.equal(registry.authenticate(own.hash, NOW).user.id, 7);
  assert.deepEqual(registry.revokeToken({ id: own.id, userId: 7, now: NOW }), { ok: true });
  assert.equal(registry.authenticate(own.hash, NOW), null);
  assert.equal(registry.revokeToken({ id: own.id, userId: 7, now: NOW }).reason, "missing");
  assert.deepEqual(registry.tokens(7, NOW).tokens, []);
});

test("一覧は本人の有効なトークンと所属するプロジェクトだけで、値もハッシュも返さない", async () => {
  const { registry, issue } = await openRegistry();
  const mine = issue(7, asking("端末"));
  issue(7, asking("短期", { days: 1 }));
  issue(8, asking("他人"));
  const listed = registry.tokens(7, NOW + 2 * DAY);
  assert.deepEqual(listed.tokens.map(({ id, label }) => [id, label]), [[mine.id, "端末"]]);
  assert.deepEqual(listed.projects.map(({ id }) => id), ["library"]);
  assert.doesNotMatch(JSON.stringify(listed), /hash|maat_pat_/);
});

test("有効なトークンは利用者ごとに20個までで、失効と期限切れは数えない", async () => {
  const { registry, issue } = await openRegistry();
  const issued = Array.from({ length: 20 }, (_, at) => issue(7, asking(`t${at}`, { days: 1 })));
  assert.ok(issued.every(({ done }) => done.ok));
  assert.equal(issue(7, asking("over")).done.reason, "limit");
  assert.equal(issue(8, asking("other")).done.ok, true);
  registry.revokeToken({ id: issued[0].id, userId: 7, now: NOW });
  assert.equal(issue(7, asking("after-revoke")).done.ok, true);
  assert.equal(issue(7, asking("over")).done.reason, "limit");
  assert.equal(issue(7, asking("after-expiry"), NOW + DAY).done.ok, true);
});

test("最終使用日は、日付が変わった場合にだけ更新する", async () => {
  const storage = openStorage();
  const written = [];
  const exec = storage.sql.exec;
  storage.sql.exec = (query, ...params) => {
    if (query.startsWith("UPDATE tokens SET used_on")) written.push(params[0]);
    return exec(query, ...params);
  };
  const { registry, issue } = await openRegistry(storage);
  const { hash } = issue(7, asking("端末"));
  for (const now of [NOW, NOW + 60_000, Date.UTC(2027, 0, 3, 14, 59), Date.UTC(2027, 0, 3, 15)]) registry.authenticate(hash, now);
  assert.deepEqual(written, ["2027-01-03", "2027-01-04"]);
  assert.equal(registry.tokens(7, NOW).tokens[0].usedOn, "2027-01-04");
});

test("前の版の登録簿にトークンの表を追加し、2回実行しても結果は変わらない", () => {
  const storage = openStorage();
  migrate(storage, 10, [MIGRATIONS[0]]);
  storage.sql.exec("INSERT INTO users (id, login, updated_at) VALUES (7, 'octocat', 10)");
  migrate(storage, 20);
  const schema = () => rows(storage, "SELECT name, sql FROM sqlite_master ORDER BY name");
  const [after, applied] = [schema(), rows(storage, "SELECT * FROM schema_versions")];
  assert.deepEqual(applied, [{ version: 1, applied_at: 10 }, { version: 2, applied_at: 20 }]);
  assert.deepEqual(rows(storage, "SELECT name FROM pragma_table_info('tokens')").map(({ name }) => name), ["id", "hash", "user_id", "kind", "project_id", "label", "created_at", "expires_at", "revoked_at", "used_on"]);
  assert.deepEqual(rows(storage, "SELECT * FROM users"), [{ id: 7, login: "octocat", updated_at: 10 }]);
  migrate(storage, 30);
  assert.deepEqual(schema(), after);
  assert.deepEqual(rows(storage, "SELECT * FROM schema_versions"), applied);
});

async function entrance(workshop) {
  registerRuntime();
  const { default: worker } = await import("../src/index.js");
  const { registry, issue, storage } = await openRegistry();
  const tokens = {};
  for (const [name, userId, request] of [["person", 8, asking("端末")], ["agent", 7, agentOf("ci", "library")]]) {
    const value = AccessToken.value(name[0].repeat(43));
    const id = sha256(name).slice(0, 32);
    assert.equal(registry.issueToken({ id, hash: sha256(value), userId, request, now: Date.now() }).ok, true);
    tokens[name] = value;
  }
  const seen = [];
  const env = {
    MAAT_LOCAL_WITHOUT_ACCESS: "1",
    GITHUB_CLIENT_ID: "client-id",
    MAAT_GITHUB_CLIENT_SECRET: SECRET,
    REGISTRY: { idFromName: (name) => name, get: () => registry },
    WORKSHOP: { idFromName: (name) => name, get: () => ({ fetch: async (request) => { seen.push(request); return workshop ? workshop(request) : new Response("ok"); } }) },
  };
  const ask = (path, headers = {}, options = {}) => worker.fetch(new Request(`http://127.0.0.1${path}`, { headers, ...options }), env);
  return { ask, seen, tokens, storage, registry, issue };
}

test("maat のトークンは Workshop に届かず、ほかの Authorization はそのまま届く", async () => {
  const { ask, seen, tokens } = await entrance();
  const forwarded = () => [seen.at(-1).headers.get("Authorization"), JSON.parse(decodeURIComponent(seen.at(-1).headers.get("X-Maat-Claims")))];
  const person = { email: "local@localhost", sub: "local" };

  assert.equal((await ask("/p/library/mcp", { Authorization: `Bearer ${tokens.agent}` })).status, 200);
  assert.deepEqual(forwarded(), [null, { common_name: "maat-agent-token" }]);
  assert.equal((await ask("/p/archive/mcp", { Authorization: `Bearer ${tokens.person}` })).status, 200);
  assert.deepEqual(forwarded(), [null, person]);
  assert.equal((await ask("/p/library/mcp", { Authorization: "Bearer dialogue-token" })).status, 200);
  assert.deepEqual(forwarded(), ["Bearer dialogue-token", person]);

  const count = seen.length;
  const broken = await ask("/p/library/mcp", { Authorization: `Bearer ${tokens.agent}x` });
  assert.deepEqual([broken.status, broken.headers.get("cache-control")], [401, "no-store"]);
  assert.equal((await ask("/p/archive/mcp", { Authorization: `Bearer ${tokens.agent}` })).status, 404);
  assert.equal(seen.length, count);
});

test("Cookie とトークンの両方がある要求は、トークンの利用者だけを使う", async () => {
  const { ask, tokens, storage, registry } = await entrance();
  const cookie = "c".repeat(43);
  storage.sql.exec("INSERT INTO sessions (hash, user_id, created_at, expires_at) VALUES (?, 7, ?, ?)", sha256(cookie), Date.now(), Date.now() + DAY);
  const session = async (headers) => (await ask("/api/session", headers)).json();
  const Cookie = `maat-session=${cookie}`;
  assert.deepEqual(await session({ Cookie }), { configured: true, status: "signed_in", user: { id: 7, login: "octocat" } });
  assert.deepEqual(await session({ Cookie, Authorization: `Bearer ${tokens.person}` }), { configured: true, status: "signed_in", user: { id: 8, login: "hubot" }, credential: { kind: "person" } });
  assert.equal((await ask("/api/session", { Cookie, Authorization: `Bearer ${AccessToken.value("z".repeat(43))}` })).status, 401);
  assert.equal((await ask("/auth/logout", { Cookie, Authorization: `Bearer ${tokens.person}`, Origin: "http://127.0.0.1" }, { method: "POST" })).status, 403);
  assert.equal(registry.signedIn(sha256(cookie), Date.now()).id, 7);
});

test("エージェント用トークンの MCP の要求は、Authorization なしで wasm に届いて成功する", { skip: !JSPI }, async () => {
  registerRuntime();
  const { Workshop } = await import("../src/workshop.js");
  const workshop = new Workshop({ storage: openStorage(), waitUntil: () => {} }, {});
  const { ask, tokens } = await entrance((incoming) => workshop.fetch(incoming));
  const list = (authorization) => ask("/p/library/mcp", { Authorization: authorization, Accept: "application/json, text/event-stream", "Content-Type": "application/json" }, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) });
  const listed = await list(`Bearer ${tokens.agent}`);
  assert.equal(listed.status, 200, await listed.clone().text());
  assert.equal((await list("Bearer dialogue-token")).status, 401);
});

async function startGitHub() {
  const github = { user: { id: 1001, login: "octocat" } };
  const server = http.createServer(async (request, response) => {
    for await (const chunk of request) void chunk;
    const reply = (status, value) => response.writeHead(status, { "Content-Type": "application/json" }).end(value === undefined ? "" : JSON.stringify(value));
    if (request.url === "/login/oauth/access_token") return reply(200, { access_token: "access-token-for-test", token_type: "bearer" });
    if (request.url === "/user") return reply(200, github.user);
    return reply(204);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  github.url = `http://127.0.0.1:${server.address().port}`;
  github.stop = () => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); };
  return github;
}

async function signIn(worker) {
  const pair = (cookie) => cookie.split(";")[0];
  const started = await fetch(`${worker.origin}/auth/github/start`, { redirect: "manual" });
  const state = new URL(started.headers.get("location")).searchParams.get("state");
  const done = await fetch(`${worker.origin}/auth/github/callback?code=code&state=${state}`, { redirect: "manual", headers: { Cookie: pair(started.headers.getSetCookie()[0]) } });
  assert.equal(done.status, 303, await done.clone().text());
  return pair(done.headers.getSetCookie()[0]);
}

function client(worker) {
  const call = (path, { token, cookie, method = "GET", body, headers = {} } = {}) => {
    const sent = { ...headers };
    if (token) sent.Authorization = `Bearer ${token}`;
    if (cookie) sent.Cookie = cookie;
    if (method !== "GET" && !("Origin" in sent)) sent.Origin = worker.origin;
    if (body !== undefined) sent["Content-Type"] ??= "application/json";
    return fetch(worker.origin + path, { method, redirect: "manual", headers: sent, body: body === undefined ? undefined : JSON.stringify(body) });
  };
  const manage = (cookie, options = {}) => call(options.path ?? "/api/tokens", { cookie, ...options, headers: { Origin: worker.origin, ...options.headers } });
  const issue = async (cookie, body) => {
    const done = await manage(cookie, { method: "POST", body });
    assert.equal(done.status, 201, await done.clone().text());
    assert.equal(done.headers.get("cache-control"), "no-store");
    return done.json();
  };
  const rpc = (token, project, method, params) =>
    call(`/p/${project}/mcp`, { token, method: "POST", body: { jsonrpc: "2.0", id: 1, method, params }, headers: { Accept: "application/json, text/event-stream" } });
  return { call, manage, issue, rpc };
}

async function inspect(state, run) {
  for (const name of await readdir(state, { recursive: true })) {
    if (!name.endsWith(".sqlite")) continue;
    const db = new DatabaseSync(join(state, name));
    try {
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'schema_versions'").get()) {
        return run((query) => db.prepare(query).all().map((row) => ({ ...row })), db);
      }
    } finally {
      db.close();
    }
  }
  throw new Error("登録簿の保存先がありません");
}

const cleanup = cleanups();
let github;
let worker;
let api;
let cookie;
let settings;
before(async () => {
  github = await startGitHub();
  cleanup.add(github.stop);
  settings = { GITHUB_CLIENT_ID: "client-id-for-test", MAAT_GITHUB_CLIENT_SECRET: SECRET, MAAT_LOCAL_GITHUB_URL: github.url };
  worker = await startWorker({ project: null, vars: settings });
  cleanup.add(() => worker.stop());
  api = client(worker);
  cookie = await signIn(worker);
  assert.equal((await api.call("/api/projects", { cookie, method: "POST", body: { id: "library", name: "図書館" } })).status, 201);
  assert.equal((await api.call("/api/projects", { method: "POST", body: { id: "archive", name: "資料室" } })).status, 201);
  const taken = await api.call("/p/library/api/sources", { method: "PUT", body: await librarySources() });
  assert.equal(taken.status, 200, await taken.clone().text());
});
after(cleanup.run);

test("ブラウザのログインで発行・一覧・失効ができ、値は発行の応答にだけ現れる", async () => {
  const issued = await api.issue(cookie, { label: "手元の端末", kind: "person" });
  assert.match(issued.value, VALUE);
  assert.equal(issued.token.expiresAt - issued.token.createdAt, 90 * DAY);

  const listed = await api.manage(cookie, { headers: { "Sec-Fetch-Site": "same-origin" } });
  assert.equal(listed.status, 200);
  assert.equal(listed.headers.get("cache-control"), "no-store");
  const text = await listed.text();
  assert.ok(!text.includes(issued.value) && !text.includes(sha256(issued.value)));
  const found = JSON.parse(text);
  assert.deepEqual([found.limit, found.defaultDays, found.maxDays], [20, 90, 365]);
  assert.deepEqual(found.projects, [{ id: "library", name: "図書館" }]);
  assert.ok(found.tokens.some((token) => token.id === issued.token.id));

  assert.equal((await api.call("/api/session", { token: issued.value })).status, 200);
  const used = await (await api.manage(cookie)).json();
  assert.match(used.tokens.find((token) => token.id === issued.token.id).usedOn, /^\d{4}-\d\d-\d\d$/);

  const revoke = await api.manage(cookie, { path: `/api/tokens/${issued.token.id}`, method: "DELETE" });
  assert.equal(revoke.status, 204);
  assert.equal(revoke.headers.get("cache-control"), "no-store");
  assert.equal((await api.call("/api/session", { token: issued.value })).status, 401);
  for (const path of [issued.token.id, "f".repeat(32), "not-an-id"]) {
    const again = await api.manage(cookie, { path: `/api/tokens/${path}`, method: "DELETE" });
    assert.deepEqual([again.status, (await again.json()).code], [404, "missing"], path);
  }
  assert.ok(!worker.log().includes(issued.value) && !worker.log().includes(sha256(issued.value)));
});

test("他人のトークンの失効は、存在しない ID と同じ応答になる", async () => {
  const mine = await api.issue(cookie, { label: "失効されない", kind: "person" });
  github.user = { id: 2002, login: "hubot" };
  const other = await signIn(worker);
  github.user = { id: 1001, login: "octocat" };
  const answer = async (id) => {
    const found = await api.manage(other, { path: `/api/tokens/${id}`, method: "DELETE" });
    return [found.status, await found.text()];
  };
  assert.deepEqual(await answer(mine.token.id), await answer("f".repeat(32)));
  assert.equal((await api.call("/api/session", { token: mine.value })).status, 200);
  assert.deepEqual((await (await api.manage(other)).json()).tokens, []);
  const foreign = await api.manage(other, { method: "POST", body: { label: "x", kind: "agent", project: "library" } });
  assert.equal(foreign.status, 422);
});

test("未ログイン・Origin なし・形式の誤りを拒否する", async () => {
  const body = { label: "x", kind: "person" };
  const id = "f".repeat(32);
  for (const [path, method] of [["/api/tokens", "GET"], ["/api/tokens", "POST"], [`/api/tokens/${id}`, "DELETE"]]) {
    const unsigned = await api.manage(null, { path, method, body: method === "POST" ? body : undefined });
    assert.equal(unsigned.status, 401, method);
    assert.equal(unsigned.headers.get("cache-control"), "no-store");
    for (const headers of [{}, { Origin: "https://evil.example" }, { Origin: "null" }, { "Sec-Fetch-Site": "cross-site" }]) {
      const foreign = await fetch(worker.origin + path, { method, headers: { Cookie: cookie, "Content-Type": "application/json", ...headers }, body: method === "POST" ? JSON.stringify(body) : undefined });
      assert.equal(foreign.status, 403, `${method} ${JSON.stringify(headers)}`);
      await foreign.body?.cancel();
    }
  }
  const post = (headers, text) => fetch(`${worker.origin}/api/tokens`, { method: "POST", headers: { Cookie: cookie, Origin: worker.origin, "Content-Type": "application/json", ...headers }, body: text });
  assert.equal((await post({ "Content-Type": "text/plain" }, JSON.stringify(body))).status, 415);
  assert.equal((await post({}, "{")).status, 400);
  assert.equal((await post({}, JSON.stringify({ label: "a".repeat(5000), kind: "person" }))).status, 413);
  assert.equal((await post({}, JSON.stringify({ label: "x", kind: "person", days: 366 }))).status, 422);
  assert.equal((await post({}, JSON.stringify({ label: "x", kind: "agent", project: "archive" }))).status, 422);
  assert.equal((await api.manage(cookie, { method: "DELETE" })).status, 405);
});

test("本人用トークンは、トークンを管理できず、作成したプロジェクトの管理者になる", async () => {
  const { value, token } = await api.issue(cookie, { label: "本人用", kind: "person" });
  for (const [path, method, body] of [["/api/tokens", "GET"], ["/api/tokens", "POST", { label: "x", kind: "person" }], [`/api/tokens/${token.id}`, "DELETE"]]) {
    const refused = await api.manage(cookie, { token: value, path, method, body });
    assert.equal(refused.status, 403, method);
    assert.equal((await refused.json()).code, "forbidden");
  }
  assert.deepEqual(await (await api.call("/api/session", { token: value })).json(), { configured: true, status: "signed_in", user: { id: 1001, login: "octocat" }, credential: { kind: "person" } });
  assert.equal((await api.call("/api/projects", { token: value })).status, 200);
  assert.equal((await api.call("/api/projects", { token: value, method: "POST", body: { id: "by-token", name: "n" } })).status, 201);
  const listed = await (await api.manage(cookie)).json();
  assert.ok(listed.projects.some(({ id }) => id === "by-token"));
});

test("エージェント用トークンは、対象のプロジェクトで MCP を使え、決定の確定・対話・取り込みはできない", async () => {
  const { value } = await api.issue(cookie, { label: "agent", kind: "agent", project: "library" });
  const listed = await api.rpc(value, "library", "tools/list", {});
  assert.equal(listed.status, 200, await listed.clone().text());
  const workspace = await (await api.call("/p/library/api/workspace", { token: value })).json();
  const proposed = await api.rpc(value, "library", "tools/call", {
    name: "propose_changes",
    arguments: { version: workspace.version, reason: "追加", operations: [{ op: "add_element", element: { id: "guest-reader", kind: "actor", name: "来館者" } }] },
  });
  assert.equal(proposed.status, 200, await proposed.clone().text());
  assert.match(await (await api.call("/p/library/api/sources", { token: value })).text(), /guest-reader/);
  assert.equal((await api.call("/p/library/api/factory/runs", { token: value })).status, 200);
  assert.equal((await api.call("/p/library/api/charter", { token: value })).status, 200);

  const before = await (await api.call("/p/library/api/sources")).text();
  for (const path of ["/api/decide", "/api/messages", "/api/conversations", "/api/conversations/title", "/api/confirm", "/api/factory/settings", "/api/task/status"]) {
    assert.equal((await api.call(`/p/library${path}`, { token: value, method: "POST", body: {} })).status, 403, path);
  }
  assert.equal((await api.call("/p/library/api/sources", { token: value, method: "PUT", body: { "rdra.maat": "method rdra\n" } })).status, 403);
  assert.equal(await (await api.call("/p/library/api/sources")).text(), before);

  const answer = async (path) => {
    const found = await api.call(path, { token: value });
    return [found.status, await found.text()];
  };
  const unknown = await answer("/p/unknown/api/workspace");
  assert.equal(unknown[0], 404);
  for (const path of ["/p/archive", "/p/archive/", "/p/archive/api/workspace", "/p/archive/api/sources"]) assert.deepEqual(await answer(path), unknown, path);
  for (const path of ["/", "/tokens", "/api/projects", "/auth/github/start"]) assert.equal((await api.call(path, { token: value, cookie })).status, 403, path);
  assert.equal((await api.call("/api/projects", { token: value, method: "POST", body: { id: "by-agent", name: "n" } })).status, 403);
  assert.equal((await api.call("/api/projects/library", { token: value, method: "PATCH", body: { name: "n" } })).status, 403);
  assert.equal((await api.manage(cookie, { token: value })).status, 403);
  assert.equal((await api.rpc("dialogue-token", "library", "tools/list", {})).status, 401);
});

test("期限切れと失効と未知のトークンは、同じ 401 になる", async () => {
  await withCleanup(async (own) => {
    let other = await startWorker({ project: null, vars: settings });
    own.add(() => other.stop());
    let used = client(other);
    const session = await signIn(other);
    const expired = await used.issue(session, { label: "expired", kind: "person", days: 1 });
    const revoked = await used.issue(session, { label: "revoked", kind: "person" });
    assert.equal((await used.manage(session, { path: `/api/tokens/${revoked.token.id}`, method: "DELETE" })).status, 204);
    await other.stop({ keep: true });
    await inspect(other.state, (all, db) => {
      db.prepare("UPDATE tokens SET expires_at = ? WHERE id = ?").run(Date.now() - 1, expired.token.id);
      const stored = JSON.stringify(all("SELECT * FROM tokens"));
      for (const value of [expired.value, revoked.value]) {
        assert.ok(!stored.includes(value) && !stored.includes(value.slice("maat_pat_".length)));
        assert.ok(stored.includes(sha256(value)));
      }
    });
    other = await startWorker({ project: null, state: other.state, vars: settings });
    own.add(() => other.stop());
    used = client(other);
    const answers = [];
    for (const token of [expired.value, revoked.value, `maat_pat_${"u".repeat(43)}`, "maat_pat_short"]) {
      const found = await used.call("/api/projects", { token });
      answers.push([found.status, await found.text()]);
    }
    assert.equal(answers[0][0], 401);
    for (const found of answers) assert.deepEqual(found, answers[0]);
    for (const value of [expired.value, revoked.value]) assert.ok(!other.log().includes(value) && !other.log().includes(sha256(value)));
  });
});

test("ログインの設定がない環境では、トークンを受け付けず、管理の API は設定がないことを返す", async () => {
  await withCleanup(async (own) => {
    const other = await startWorker({ project: null });
    own.add(() => other.stop());
    const used = client(other);
    assert.equal((await used.call("/api/projects", { token: `maat_pat_${"u".repeat(43)}` })).status, 401);
    assert.equal((await used.manage(null)).status, 503);
    assert.equal((await used.call("/api/projects")).status, 200);
  });
});

test("Cloudflare Access の検証は、トークンのある要求でも先に実行する", async () => {
  await withCleanup(async (own) => {
    const closed = await startWorker({ project: null, vars: { ...settings, MAAT_LOCAL_WITHOUT_ACCESS: "" } });
    own.add(() => closed.stop());
    for (const path of ["/tokens", "/api/tokens", "/api/session", "/p/library/mcp"]) {
      const found = await fetch(closed.origin + path, { headers: { Authorization: `Bearer maat_pat_${"u".repeat(43)}`, Origin: closed.origin } });
      assert.equal(found.status, 401, path);
      assert.equal(await found.text(), "Cloudflare Access でのログインが必要です");
    }
  });
});

test("トークンの画面は、既存の画面と同じ CSP で返し、資源を配る", async () => {
  const [home, page] = [await api.call("/"), await api.call("/tokens")];
  assert.equal(page.status, 200);
  for (const name of ["content-security-policy", "x-frame-options", "referrer-policy", "cache-control"]) assert.equal(page.headers.get(name), home.headers.get(name), name);
  const html = await page.text();
  assert.match(html, /このトークンは今だけ表示します。/);
  assert.doesNotMatch(html, /<script(?![^>]*src=)|\son\w+=/);
  assert.equal((await api.call("/assets/tokens.js")).status, 200);
});

async function openPage(answer) {
  const script = await homeReply("GET", "/assets/tokens.js").text();
  const nodes = new Map();
  const document = {};
  const node = (tag) => ({
    tag, children: [], listeners: {}, attributes: {}, value: "", textContent: "", hidden: false, disabled: false,
    append(...added) { this.children.push(...added); },
    replaceChildren(...added) { this.children = added; },
    addEventListener(name, listener) { this.listeners[name] = listener; },
    setAttribute(name, value) { this.attributes[name] = value; },
    focus() { document.activeElement = this; },
    select() { this.selected = true; },
    fire(name, event = {}) { return this.listeners[name]?.({ preventDefault: () => {}, ...event }); },
  });
  const html = await homeReply("GET", "/tokens").text();
  for (const [, tag, id, rest] of html.matchAll(/<(\w+)[^>]*?\sid="([^"]+)"([^>]*)>/g)) {
    nodes.set(id, Object.assign(node(tag), { hidden: /\shidden/.test(rest) }));
  }
  document.createElement = node;
  document.getElementById = (id) => nodes.get(id);
  const page = { asked: [], copied: [], listeners: {}, answer, $: (id) => nodes.get(id), document };
  const request = async (path, options) => { page.asked.push([path, options]); return page.answer(path, options); };
  const navigator = { clipboard: { writeText: async (value) => { page.copied.push(value); } } };
  new Function("document", "fetch", "navigator", "addEventListener", script)(document, request, navigator, (name, listener) => { page.listeners[name] = listener; });
  await new Promise((resolve) => setTimeout(resolve, 20));
  return page;
}

const signedIn = Response.json.bind(Response, { configured: true, status: "signed_in", user: { id: 1, login: "o" } });

test("トークンの画面は、未ログインと設定がない場合の表示を切り替える", async () => {
  for (const [session, shown] of [[{ configured: true, status: "signed_out" }, "signed-out"], [{ configured: false, status: "signed_out" }, "unconfigured"]]) {
    const page = await openPage(() => Response.json(session));
    assert.equal(page.$(shown).hidden, false);
    for (const id of ["signed-out", "unconfigured", "tokens", "issuing", "issued"].filter((id) => id !== shown)) assert.equal(page.$(id).hidden, true, id);
    assert.deepEqual(page.asked.map(([path]) => path), ["/api/session"]);
  }
});

test("トークンの画面は、発行した値を1回だけ表示し、確認の後で失効させる", async () => {
  const value = `maat_pat_${"v".repeat(43)}`;
  let tokens = [];
  const listing = () => Response.json({ tokens, projects: [{ id: "library", name: "<b>図書館</b>" }], limit: 20, defaultDays: 90, maxDays: 365 });
  const page = await openPage((path, options) => {
    if (path === "/api/session") return signedIn();
    if (options?.method === "POST") {
      tokens = [{ id: "a".repeat(32), label: "ci", kind: "agent", project: "library", createdAt: 0, expiresAt: Date.UTC(2027, 3, 3, 1), usedOn: null }];
      return Response.json({ value, token: tokens[0] }, { status: 201 });
    }
    if (options?.method === "DELETE") {
      tokens = [];
      return new Response(null, { status: 204 });
    }
    return listing();
  });
  assert.deepEqual([page.$("tokens").hidden, page.$("issuing").hidden, page.$("empty").hidden, page.$("days").value, page.$("target-field").hidden], [false, false, false, "90", true]);

  page.$("kind").value = "agent";
  page.$("kind").fire("change");
  assert.equal(page.$("target-field").hidden, false);
  page.$("label").value = "ci";
  page.$("target").value = "library";
  await page.$("issue").fire("submit");
  const [path, sent] = page.asked.find(([, options]) => options?.method === "POST");
  assert.deepEqual([path, JSON.parse(sent.body)], ["/api/tokens", { label: "ci", kind: "agent", days: 90, project: "library" }]);
  assert.deepEqual([page.$("issued").hidden, page.$("value").value], [false, value]);
  await page.$("copy").fire("click");
  assert.deepEqual([page.copied, page.$("copied").textContent], [[value], "コピーしました"]);
  page.$("dismiss").fire("click");
  assert.deepEqual([page.$("issued").hidden, page.$("value").value], [true, ""]);

  const [entry, revoke, confirming] = page.$("list").children[0].children;
  assert.match(entry.children[1].textContent, /^エージェント用・対象: <b>図書館<\/b>・期限: 2027\/04\/03・最終使用日: 未使用$/);
  revoke.fire("click");
  assert.deepEqual([entry.hidden, confirming.hidden], [true, false]);
  assert.ok(!page.asked.some(([, options]) => options?.method === "DELETE"));
  const [, confirm, cancel] = confirming.children;
  cancel.fire("click");
  assert.equal(confirming.hidden, true);
  revoke.fire("click");
  await confirm.fire("click");
  await until(() => page.$("empty").hidden === false);
  assert.ok(page.asked.some(([asked, options]) => asked === `/api/tokens/${"a".repeat(32)}` && options?.method === "DELETE"));
});
