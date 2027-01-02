import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import http from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { cleanups, startWorker, withCleanup } from "./harness.js";

const SECRET = "client-secret-for-test";
const CODE = "one-time-code-for-test";

async function startGitHub() {
  const github = { asked: [], tokens: [], user: { id: 1001, login: "octocat" }, answers: {} };
  const server = http.createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    github.asked.push({ method: request.method, url: request.url, headers: request.headers, body });
    const reply = (status, value) => response.writeHead(status, { "Content-Type": "application/json" }).end(value === undefined ? "" : JSON.stringify(value));
    if (request.url === "/login/oauth/access_token") {
      if (github.answers.token) return reply(...github.answers.token);
      github.tokens.push(`access-token-for-test-${github.tokens.length}`);
      return reply(200, { access_token: github.tokens.at(-1), token_type: "bearer" });
    }
    if (request.url === "/user") return reply(...(github.answers.user ?? [200, github.user]));
    return reply(...(github.answers.revoke ?? [204]));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  github.url = `http://127.0.0.1:${server.address().port}`;
  github.stop = () => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); };
  return github;
}

const settings = (github, owner = "") => ({ GITHUB_CLIENT_ID: "client-id-for-test", MAAT_GITHUB_CLIENT_SECRET: SECRET, MAAT_LOCAL_GITHUB_URL: github.url, MAAT_OWNER_GITHUB_ID: owner });

const pairOf = (cookie) => cookie.split(";")[0];
const valueOf = (cookie) => pairOf(cookie).slice(pairOf(cookie).indexOf("=") + 1);

async function begin(worker, returnTo = "/", cookie) {
  const started = await fetch(`${worker.origin}/auth/github/start?return_to=${encodeURIComponent(returnTo)}`, { redirect: "manual", headers: cookie ? { Cookie: cookie } : {} });
  assert.equal(started.status, 302, await started.clone().text());
  const authorize = new URL(started.headers.get("location"));
  return { authorize, cookie: started.headers.getSetCookie()[0], state: authorize.searchParams.get("state") };
}

const back = (worker, query, cookie) => fetch(`${worker.origin}/auth/github/callback?${query}`, { redirect: "manual", headers: cookie ? { Cookie: cookie } : {} });

async function signIn(worker, returnTo = "/", previous) {
  const attempt = await begin(worker, returnTo);
  const done = await back(worker, `code=${CODE}&state=${attempt.state}`, [pairOf(attempt.cookie), previous].filter(Boolean).join("; "));
  assert.equal(done.status, 303, await done.clone().text());
  const [session, spent] = done.headers.getSetCookie();
  return { attempt, done, session: pairOf(session), setCookie: session, spent };
}

const sessionOf = async (worker, cookie) => (await fetch(`${worker.origin}/api/session`, { headers: cookie ? { Cookie: cookie } : {} })).json();

const create = (worker, id, cookie) => worker.post("/api/projects", { id, name: id }, cookie ? { Cookie: cookie } : {});

async function openRegistryFile(state) {
  for (const name of await readdir(state, { recursive: true })) {
    if (!name.endsWith(".sqlite")) continue;
    const db = new DatabaseSync(join(state, name));
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'schema_versions'").get()) return db;
    db.close();
  }
  throw new Error("登録簿の保存先がありません");
}

async function inspect(state, run) {
  const db = await openRegistryFile(state);
  try {
    return run((query) => db.prepare(query).all().map((row) => ({ ...row })), db);
  } finally {
    db.close();
  }
}

const memberships = (state) => inspect(state, (all) => all("SELECT project_id, user_id, role FROM memberships ORDER BY project_id, user_id"));

const cleanup = cleanups();
let github;
let worker;
before(async () => {
  github = await startGitHub();
  cleanup.add(github.stop);
  worker = await startWorker({ project: null, vars: settings(github) });
  cleanup.add(worker.stop);
});
after(cleanup.run);

test("ログインすると戻り先に移動し、利用者の ID とログイン名を返す", async () => {
  assert.deepEqual(await sessionOf(worker), { configured: true, status: "signed_out" });
  const from = github.asked.length;
  const { attempt, done, session, setCookie, spent } = await signIn(worker, "/p/library/");
  assert.equal(done.headers.get("location"), "/p/library/");
  assert.equal(done.headers.get("cache-control"), "no-store");
  assert.equal(attempt.authorize.origin, github.url);
  assert.equal(attempt.authorize.searchParams.has("scope"), false);
  assert.equal(attempt.authorize.searchParams.get("redirect_uri"), `${worker.origin}/auth/github/callback`);
  assert.match(attempt.cookie, /^maat-login=[^;]+; Max-Age=600; Path=\/; HttpOnly; SameSite=Lax$/);
  assert.match(setCookie, /^maat-session=[A-Za-z0-9_-]{43}; Max-Age=1209600; Path=\/; HttpOnly; SameSite=Lax$/);
  assert.equal(spent, "maat-login=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax");

  const [exchange, user, revoke] = github.asked.slice(from);
  const form = new URLSearchParams(exchange.body);
  assert.equal(createHash("sha256").update(form.get("code_verifier")).digest("base64url"), attempt.authorize.searchParams.get("code_challenge"));
  assert.deepEqual([form.get("code"), form.get("client_secret"), form.get("redirect_uri")], [CODE, SECRET, `${worker.origin}/auth/github/callback`]);
  assert.equal(exchange.headers.accept, "application/json");
  assert.deepEqual([user.headers.authorization, user.headers["user-agent"], user.headers["x-github-api-version"]], [`Bearer ${github.tokens.at(-1)}`, "maat", "2026-03-10"]);
  assert.deepEqual([revoke.method, revoke.url, JSON.parse(revoke.body)], ["DELETE", "/applications/client-id-for-test/token", { access_token: github.tokens.at(-1) }]);

  assert.deepEqual(await sessionOf(worker, session), { configured: true, status: "signed_in", user: { id: 1001, login: "octocat" } });
});

test("失効に失敗してもログインでき、ログインのたびに値が変わり、古いセッションは使えない", async () => {
  github.answers.revoke = [422, { message: "no" }];
  const first = await signIn(worker);
  github.answers.revoke = undefined;
  const second = await signIn(worker, "/", first.session);
  assert.notEqual(second.session, first.session);
  assert.equal((await sessionOf(worker, first.session)).status, "signed_out");
  assert.equal((await sessionOf(worker, second.session)).status, "signed_in");
});

test("ログアウトは Origin の一致を必須とし、セッションを削除する", async () => {
  const { session } = await signIn(worker);
  const logout = (headers) => fetch(`${worker.origin}/auth/logout`, { method: "POST", headers: { Cookie: session, ...headers } });
  assert.equal((await logout({})).status, 403);
  assert.equal((await logout({ Origin: "https://evil.example" })).status, 403);
  assert.equal((await sessionOf(worker, session)).status, "signed_in");
  const done = await logout({ Origin: worker.origin });
  assert.equal(done.status, 204);
  assert.equal(done.headers.getSetCookie()[0], "maat-session=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax");
  assert.equal((await sessionOf(worker, session)).status, "signed_out");
});

test("失敗したログインは、セッションを発行せず、やり直せるページを返す", async () => {
  const cases = [
    [{ token: [200, { error: "bad_verification_code" }] }, 502],
    [{ token: [400, { error: "bad_verification_code" }] }, 502],
    [{ user: [500, { message: "no" }] }, 502],
  ];
  for (const [answers, status] of cases) {
    github.answers = answers;
    const attempt = await begin(worker);
    const done = await back(worker, `code=${CODE}&state=${attempt.state}`, pairOf(attempt.cookie));
    assert.equal(done.status, status, JSON.stringify(answers));
    assert.deepEqual(done.headers.getSetCookie().map(pairOf), ["maat-login="]);
    const page = await done.text();
    assert.match(page, /ログインできませんでした/);
    assert.doesNotMatch(page, /bad_verification_code|one-time-code|client-secret/);
  }
  github.answers = {};
  const attempt = await begin(worker);
  const cancelled = await back(worker, `error=access_denied&state=${attempt.state}`, pairOf(attempt.cookie));
  assert.equal(cancelled.status, 200);
  assert.match(await cancelled.text(), /ログインをキャンセルしました/);
  const from = github.asked.length;
  for (const query of [`code=${CODE}&state=other`, `code=${CODE}`]) {
    const done = await back(worker, query, pairOf(attempt.cookie));
    assert.equal(done.status, 400);
    assert.deepEqual(done.headers.getSetCookie(), []);
    await done.body.cancel();
  }
  assert.equal(github.asked.length, from);
});

test("Host ヘッダーを偽装した要求は認証の省略の対象外にし、転送のヘッダーで戻り先を変えない", async () => {
  const asked = (headers) => new Promise((resolve, reject) => {
    const { hostname, port } = new URL(worker.origin);
    const request = http.request({ hostname, port, path: "/auth/github/start?return_to=%2F%2Fevil.example", headers }, (response) => {
      response.resume();
      resolve({ status: response.statusCode, location: response.headers.location, cookie: response.headers["set-cookie"]?.[0] });
    });
    request.on("error", reject);
    request.end();
  });
  const forwarded = await asked({ "X-Forwarded-Host": "evil.example", "X-Forwarded-Proto": "https" });
  assert.equal(new URL(forwarded.location).searchParams.get("redirect_uri"), `${worker.origin}/auth/github/callback`);
  const spoofed = await asked({ Host: "evil.example" });
  assert.deepEqual([spoofed.status, spoofed.location, spoofed.cookie], [401, undefined, undefined]);
});

test("戻り先を置き換え、秘密の値を応答・ログ・保存に残さない", async () => {
  const replaced = await signIn(worker, "//evil.example");
  assert.equal(replaced.done.headers.get("location"), "/");
  const { session, attempt } = await signIn(worker);
  const body = await (await fetch(`${worker.origin}/api/session`, { headers: { Cookie: session } })).text();
  const secrets = [SECRET, CODE, attempt.state, valueOf(attempt.cookie), valueOf(session), ...github.tokens];
  assert.match(worker.log(), /GET \/auth\/github\/callback 303/);
  for (const secret of secrets) {
    assert.ok(!body.includes(secret), "応答に秘密の値があります");
    assert.ok(!worker.log().includes(secret), "ログに秘密の値があります");
  }
  await withCleanup(async (own) => {
    const other = await startWorker({ project: null, vars: settings(github) });
    own.add(() => other.stop());
    const signed = await signIn(other);
    await other.stop({ keep: true });
    const stored = await inspect(other.state, (all) =>
      JSON.stringify(["projects", "users", "memberships", "sessions", "schema_versions"].map((table) => all(`SELECT * FROM ${table}`))));
    for (const secret of [SECRET, CODE, signed.attempt.state, valueOf(signed.session), ...github.tokens]) {
      assert.ok(!stored.includes(secret), "保存に秘密の値があります");
    }
    assert.ok(stored.includes(createHash("sha256").update(valueOf(signed.session)).digest("hex")));
  });
});

test("ログイン中に作成した人は管理者になり、未ログインの作成は所属を登録しない", async () => {
  await withCleanup(async (own) => {
    let other = await startWorker({ project: null, vars: settings(github) });
    own.add(() => other.stop());
    const { session } = await signIn(other);
    const made = await create(other, "signed", session);
    assert.equal(made.status, 201, await made.clone().text());
    assert.deepEqual(Object.keys((await made.json()).project).sort(), ["createdAt", "id", "name"]);
    assert.equal((await create(other, "anonymous")).status, 201);
    assert.equal((await create(other, "forged", "maat-session=forged")).status, 201);
    assert.equal((await create(other, "signed", session)).status, 409);
    await other.stop({ keep: true });
    assert.deepEqual(await memberships(other.state), [{ project_id: "signed", user_id: 1001, role: "admin" }]);
    assert.deepEqual(await inspect(other.state, (all) => all("SELECT id, visibility, rostered FROM projects ORDER BY id")), [
      { id: "anonymous", visibility: "private", rostered: 0 },
      { id: "forged", visibility: "private", rostered: 0 },
      { id: "signed", visibility: "private", rostered: 1 },
    ]);
  });
});

test("最初の管理者は、所属の記録がないプロジェクトにだけ登録する", async () => {
  await withCleanup(async (own) => {
    const restart = async (state, owner) => {
      const next = await startWorker({ project: null, state, vars: settings(github, owner) });
      own.add(() => next.stop());
      return next;
    };
    let other = await restart(undefined, "");
    for (const id of ["emptied", "plain"]) assert.equal((await create(other, id)).status, 201);
    const { session } = await signIn(other);
    assert.equal((await create(other, "founded", session)).status, 201);
    await other.stop({ keep: true });
    const founded = { project_id: "founded", user_id: 1001, role: "admin" };
    assert.deepEqual(await memberships(other.state), [founded]);
    await inspect(other.state, (all, db) => db.exec("UPDATE projects SET rostered = 1 WHERE id = 'emptied'"));

    other = await restart(other.state, "2002");
    await signIn(other);
    await signIn(other);
    await other.stop({ keep: true });
    assert.deepEqual(await memberships(other.state), [founded, { project_id: "plain", user_id: 2002, role: "admin" }]);
  });
});

test("設定がない環境では、ログインの経路だけが設定がないことを返す", async () => {
  await withCleanup(async (own) => {
    const other = await startWorker({ project: null });
    own.add(() => other.stop());
    for (const [method, path] of [["GET", "/auth/github/start"], ["GET", "/auth/github/callback?code=x&state=y"], ["POST", "/auth/logout"]]) {
      const found = await fetch(other.origin + path, { method, redirect: "manual", headers: { Origin: other.origin } });
      assert.equal(found.status, 503, path);
      assert.equal(await found.text(), "GitHub でのログインは設定されていません");
    }
    assert.deepEqual(await sessionOf(other, "maat-session=forged"), { configured: false, status: "signed_out" });
    const made = await create(other, "archive", "maat-session=forged");
    assert.equal(made.status, 201, await made.clone().text());
    assert.deepEqual((await other.json("/api/projects")).projects.map(({ id }) => id), ["archive"]);
    assert.equal((await other.get("/p/archive/api/workspace")).status, 200);
  });
});

test("Cloudflare Access の検証は、ログインの経路でも先に実行する", async () => {
  await withCleanup(async (own) => {
    const closed = await startWorker({ project: null, vars: { ...settings(github), MAAT_LOCAL_WITHOUT_ACCESS: "" } });
    own.add(() => closed.stop());
    for (const path of ["/auth/github/start", "/auth/github/callback", "/auth/logout", "/api/session", "/assets/account.js"]) {
      for (const method of ["GET", "POST"]) {
        const found = await fetch(closed.origin + path, { method, redirect: "manual" });
        assert.equal(found.status, 401, `${method} ${path}`);
        await found.body?.cancel();
      }
    }
  });
});
