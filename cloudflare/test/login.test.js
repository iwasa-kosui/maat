import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { authReply, sessionReply, signedInUser } from "../src/auth.js";
import { cookiesFor, SESSION_COOKIE } from "../src/cookies.js";
import { githubFor } from "../src/github.js";
import { homeReply } from "../src/home.js";
import { LoginAttempt } from "../src/login.js";
import { routeOf } from "../src/routes.js";
import { Session } from "../src/session.js";
import { User } from "../src/user.js";
import { until } from "./harness.js";

const ORIGIN = "https://maat.example";
const DAY = 24 * 60 * 60 * 1000;
const ENV = Object.freeze({ GITHUB_CLIENT_ID: "client-id-1", MAAT_GITHUB_CLIENT_SECRET: "client-secret-value", MAAT_OWNER_GITHUB_ID: "" });
const STATE = "s".repeat(43);
const VERIFIER = "v".repeat(43);
const CODE = "code-value-0001";
const TOKEN = "access-token-value";

const digest = (value) => createHash("sha256").update(value).digest();

function fakeRegistry() {
  const calls = [];
  return {
    calls,
    async signIn(given) { calls.push(["signIn", given]); },
    async signedIn(hash, now) { calls.push(["signedIn", hash, now]); return { id: 7, login: "octocat" }; },
    async signOut(hash) { calls.push(["signOut", hash]); },
  };
}

const replies = Object.freeze({
  token: () => Response.json({ access_token: TOKEN, token_type: "bearer", refresh_token: "refresh-value", expires_in: 28800 }),
  user: () => Response.json({ id: 7, login: "octocat", name: "extra" }),
  revoke: () => new Response(null, { status: 204 }),
});

async function withGitHub(given, run) {
  const answers = { ...replies, ...given };
  const asked = [];
  const logged = [];
  const original = { fetch: globalThis.fetch, error: console.error };
  globalThis.fetch = async (url, options) => {
    asked.push({ url: String(url), ...options });
    const path = new URL(url).pathname;
    if (path === "/login/oauth/access_token") return answers.token();
    if (path === "/user") return answers.user();
    return answers.revoke();
  };
  console.error = (...parts) => { logged.push(parts.join(" ")); };
  try {
    return await run({ asked, logged });
  } finally {
    globalThis.fetch = original.fetch;
    console.error = original.error;
  }
}

const attemptCookie = (returnTo = "/p/library/", name = "__Host-maat-login") =>
  `${name}=${LoginAttempt.encode(LoginAttempt.start(STATE, VERIFIER, returnTo))}`;

const ask = (path, { method = "GET", cookie, headers = {}, origin = ORIGIN } = {}) =>
  new Request(origin + path, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers } });

const callback = (query, options = {}, env = ENV, registry = fakeRegistry()) =>
  authReply(ask(`/auth/github/callback?${query}`, { cookie: attemptCookie(), ...options }), env, "callback", registry);

const start = (query = "", options, env = ENV) => authReply(ask(`/auth/github/start${query}`, options), env, "start", null);

test("戻り先は、同一オリジンの既知の経路だけを受け付ける", () => {
  for (const given of ["/", "/p/library/", "/p/library", "/p/library/api/workspace", "/p/library/?tab=plan#charter", "/api/projects"]) {
    assert.equal(LoginAttempt.returnTarget(given), given, given);
  }
  const refused = [
    null, undefined, "", "p/library/", "https://evil.example/", "http://evil.example", "javascript:alert(1)", "//evil.example", "///evil.example",
    "/\\evil.example", "\\\\evil.example", "/p/library/\\..\\x", "%2F%2Fevil.example", "/%2F%2Fevil.example", "/%2Fevil.example", "/%5Cevil.example",
    "/p/library/%2F%2Fevil.example", "/p/library/%5cx", "/\t/evil.example", "/\n/evil.example", "/.//evil.example", "/p/library/..//evil.example",
    "/p/a/../..//evil.example", "/%2e%2e//evil.example", "/auth/github/start", "/auth/github/callback?code=x", "/auth/logout", "/p/a/../../auth/logout",
    "/api/session", "/nothing", `/p/library/?q=${"a".repeat(1100)}`,
  ];
  for (const given of refused) assert.equal(LoginAttempt.returnTarget(given), "/", String(given));
});

test("クエリで符号化した戻り先も、復号した後に検査する", async () => {
  for (const encoded of ["https%3A%2F%2Fevil.example", "%2F%2Fevil.example", "%2F%5Cevil.example", "%252F%252Fevil.example", "%2Fauth%2Flogout"]) {
    const [cookie] = (await start(`?return_to=${encoded}`)).headers.getSetCookie();
    assert.equal(LoginAttempt.restore(/=([^;]*)/.exec(cookie)[1]).returnTo, "/", encoded);
  }
});

test("ログインの試みは、保存した値から復元し、改変した値を受け付けない", () => {
  const attempt = LoginAttempt.start(STATE, VERIFIER, "/p/library/");
  assert.ok(Object.isFrozen(attempt));
  assert.deepEqual(LoginAttempt.restore(LoginAttempt.encode(attempt)), attempt);
  for (const broken of [null, "", "a.b.c", `${STATE}.${VERIFIER}`, `${STATE}.${VERIFIER}.a`]) assert.equal(LoginAttempt.restore(broken), null, String(broken));
  assert.equal(LoginAttempt.restore(`${STATE}.${VERIFIER}.${btoa("//evil.example")}`).returnTo, "/");
  assert.ok(LoginAttempt.answeredBy(attempt, STATE));
  for (const other of [null, undefined, "", STATE.slice(1), `${STATE}s`, `${STATE.slice(1)}t`]) assert.equal(LoginAttempt.answeredBy(attempt, other), false);
});

test("セッションの期限は作成から14日で、利用者は正の整数の ID で識別する", () => {
  const session = Session.open("hash", 7, 1000);
  assert.ok(Object.isFrozen(session));
  assert.deepEqual(session, { hash: "hash", userId: 7, createdAt: 1000, expiresAt: 1000 + 14 * DAY });
  assert.equal(Session.live(session, session.expiresAt - 1), true);
  assert.equal(Session.live(session, session.expiresAt), false);
  assert.deepEqual(User.identified({ id: 7, login: "octocat" }, 5), { id: 7, login: "octocat", updatedAt: 5 });
  for (const profile of [null, {}, { id: 0, login: "a" }, { id: "7", login: "a" }, { id: 1.5, login: "a" }, { id: 2 ** 53, login: "a" }, { id: 7 }, { id: 7, login: "" }, { id: 7, login: "a b" }]) {
    assert.equal(User.identified(profile, 5), null, JSON.stringify(profile));
  }
  assert.equal(User.parseId("583231"), 583231);
  assert.equal(User.parseId(583231), 583231);
  for (const value of ["", undefined, null, "0", "-1", "1.5", "1e3", " 7", "octocat", "99999999999999999999"]) assert.equal(User.parseId(value), null, String(value));
});

test("本番のホスト名では __Host- と Secure の Cookie だけを使う", () => {
  for (const host of ["maat.example", "maat.example.workers.dev", "localhost.evil.example", "127.0.0.1.evil.example", "evil-localhost", "[::1]"]) {
    const cookies = cookiesFor(new URL(`https://${host}/`));
    assert.equal(cookies.set(SESSION_COOKIE, "v", 60), "__Host-maat-session=v; Max-Age=60; Path=/; HttpOnly; Secure; SameSite=Lax", host);
    assert.equal(cookies.read(ask("/", { cookie: "maat-session=planted" }), SESSION_COOKIE), null, host);
    assert.equal(cookies.read(ask("/", { cookie: "maat-session=planted; __Host-maat-session=real" }), SESSION_COOKIE), "real", host);
  }
  for (const host of ["localhost:8787", "127.0.0.1:8787"]) {
    const cookies = cookiesFor(new URL(`http://${host}/`));
    assert.equal(cookies.set(SESSION_COOKIE, "v", 60), "maat-session=v; Max-Age=60; Path=/; HttpOnly; SameSite=Lax", host);
    assert.equal(cookies.clear(SESSION_COOKIE), "maat-session=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax", host);
  }
});

test("開始は、scope を指定せず、verifier に対応する challenge を付けて GitHub に移動する", async () => {
  const found = await start("?return_to=%2Fp%2Flibrary%2F", { headers: { Host: "evil.example", "X-Forwarded-Host": "evil.example" } });
  assert.equal(found.status, 302);
  assert.equal(found.headers.get("cache-control"), "no-store");
  const location = new URL(found.headers.get("location"));
  assert.equal(location.origin + location.pathname, "https://github.com/login/oauth/authorize");
  assert.deepEqual([...location.searchParams.keys()].sort(), ["client_id", "code_challenge", "code_challenge_method", "redirect_uri", "state"]);
  assert.equal(location.searchParams.get("client_id"), "client-id-1");
  assert.equal(location.searchParams.get("redirect_uri"), `${ORIGIN}/auth/github/callback`);
  assert.equal(location.searchParams.get("code_challenge_method"), "S256");
  const [cookie, ...others] = found.headers.getSetCookie();
  assert.equal(others.length, 0);
  assert.match(cookie, /^__Host-maat-login=[^;]+; Max-Age=600; Path=\/; HttpOnly; Secure; SameSite=Lax$/);
  const attempt = LoginAttempt.restore(/=([^;]*)/.exec(cookie)[1]);
  assert.equal(attempt.state, location.searchParams.get("state"));
  assert.equal(attempt.returnTo, "/p/library/");
  assert.equal(location.searchParams.get("code_challenge"), digest(attempt.verifier).toString("base64url"));
  for (const value of [attempt.state, attempt.verifier]) assert.equal(Buffer.from(value, "base64url").length, 32);
  assert.doesNotMatch(found.headers.get("location"), /client-secret-value/);
  const again = LoginAttempt.restore(/=([^;]*)/.exec((await start()).headers.getSetCookie()[0])[1]);
  assert.notEqual(again.state, attempt.state);
  assert.notEqual(again.verifier, attempt.verifier);
});

test("接続先を差し替える変数は、手元のホスト名でだけ有効になる", () => {
  const env = { ...ENV, MAAT_LOCAL_GITHUB_URL: "http://127.0.0.1:9" };
  const asked = { redirectUri: "r", state: "s", challenge: "c" };
  assert.match(githubFor(env, new URL("https://maat.example/")).authorizeUrl(asked), /^https:\/\/github\.com\/login\/oauth\/authorize\?/);
  assert.match(githubFor(env, new URL("http://localhost:8787/")).authorizeUrl(asked), /^http:\/\/127\.0\.0\.1:9\/login\/oauth\/authorize\?/);
});

test("成功すると、識別の後でトークンを失効させ、ハッシュだけを保存する", async () => {
  await withGitHub({}, async ({ asked, logged }) => {
    const registry = fakeRegistry();
    const found = await callback(`code=${CODE}&state=${STATE}`, {}, ENV, registry);
    assert.equal(found.status, 303);
    assert.equal(found.headers.get("location"), "/p/library/");
    assert.equal(found.headers.get("cache-control"), "no-store");
    const [session, spent] = found.headers.getSetCookie();
    assert.match(session, /^__Host-maat-session=[A-Za-z0-9_-]{43}; Max-Age=1209600; Path=\/; HttpOnly; Secure; SameSite=Lax$/);
    assert.equal(spent, "__Host-maat-login=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax");

    assert.deepEqual(asked.map(({ method = "GET", url }) => [method, url]), [
      ["POST", "https://github.com/login/oauth/access_token"],
      ["GET", "https://api.github.com/user"],
      ["DELETE", "https://api.github.com/applications/client-id-1/token"],
    ]);
    const [exchange, user, revoke] = asked;
    assert.equal(exchange.headers.Accept, "application/json");
    assert.deepEqual(Object.fromEntries(exchange.body), { client_id: "client-id-1", client_secret: "client-secret-value", code: CODE, redirect_uri: `${ORIGIN}/auth/github/callback`, code_verifier: VERIFIER });
    assert.deepEqual(user.headers, { Accept: "application/vnd.github+json", Authorization: `Bearer ${TOKEN}`, "User-Agent": "maat", "X-GitHub-Api-Version": "2026-03-10" });
    assert.equal(revoke.headers.Authorization, `Basic ${Buffer.from("client-id-1:client-secret-value").toString("base64")}`);
    assert.deepEqual(JSON.parse(revoke.body), { access_token: TOKEN });

    const value = /=([^;]*)/.exec(session)[1];
    const [[name, stored]] = registry.calls;
    assert.equal(name, "signIn");
    assert.equal(stored.session.hash, digest(value).toString("hex"));
    assert.equal(stored.session.expiresAt - stored.session.createdAt, 14 * DAY);
    assert.deepEqual([stored.user.id, stored.user.login, stored.replaced, stored.owner], [7, "octocat", null, null]);
    for (const secret of [value, CODE, STATE, VERIFIER, TOKEN, "refresh-value", "client-secret-value"]) {
      assert.ok(!JSON.stringify(registry.calls).includes(secret), secret);
      assert.ok(!logged.join("\n").includes(secret), secret);
    }
  });
});

test("ログインのたびに値が変わり、提示された古いセッションを置き換える", async () => {
  await withGitHub({}, async () => {
    const registry = fakeRegistry();
    const old = "o".repeat(43);
    const cookie = `${attemptCookie()}; __Host-maat-session=${old}`;
    const values = [];
    for (let turn = 0; turn < 2; turn++) {
      const found = await callback(`code=${CODE}&state=${STATE}`, { cookie }, { ...ENV, MAAT_OWNER_GITHUB_ID: "99" }, registry);
      values.push(/=([^;]*)/.exec(found.headers.getSetCookie()[0])[1]);
    }
    assert.notEqual(values[0], values[1]);
    assert.deepEqual(registry.calls.map(([, given]) => [given.replaced, given.owner]), [[digest(old).toString("hex"), 99], [digest(old).toString("hex"), 99]]);
  });
});

test("state が一致しないか欠落した要求は、GitHub に接続せず、試みの Cookie も消さない", async () => {
  await withGitHub({}, async ({ asked }) => {
    const registry = fakeRegistry();
    for (const [query, cookie] of [
      [`code=${CODE}&state=${"x".repeat(43)}`, attemptCookie()],
      [`code=${CODE}`, attemptCookie()],
      [`code=${CODE}&state=`, attemptCookie()],
      [`code=${CODE}&state=${STATE}`, undefined],
      [`error=access_denied&state=other`, attemptCookie()],
      [`code=${CODE}&state=${STATE}`, `maat-login=${LoginAttempt.encode(LoginAttempt.start(STATE, VERIFIER, "/"))}`],
    ]) {
      const found = await callback(query, { cookie }, ENV, registry);
      assert.equal(found.status, 400, query);
      assert.deepEqual(found.headers.getSetCookie(), []);
      assert.match(await found.text(), /ログインできませんでした/);
    }
    assert.deepEqual([asked.length, registry.calls.length], [0, 0]);
  });
});

test("取り消しと失敗は、内部の詳細を出さずに、ログインをやり直せるページを返す", async () => {
  const cases = [
    ["取り消し", `error=access_denied&error_description=detail-value&state=${STATE}`, {}, 200, /ログインをキャンセルしました/],
    ["ほかの拒否", `error=application_suspended&state=${STATE}`, {}, 400, /ログインできませんでした/],
    ["code の欠落", `state=${STATE}`, {}, 400, /ログインできませんでした/],
    ["200 の error", null, { token: () => Response.json({ error: "bad_verification_code", error_description: "detail-value" }) }, 502],
    ["400 の error", null, { token: () => Response.json({ error: "incorrect_client_credentials", error_description: "detail-value" }, { status: 400 }) }, 502],
    ["error と access_token の両方", null, { token: () => Response.json({ error: "bad_verification_code", access_token: TOKEN }) }, 502],
    ["access_token の欠落", null, { token: () => Response.json({}) }, 502],
    ["JSON でない応答", null, { token: () => new Response("<html>detail-value", { status: 500 }) }, 502],
    ["接続できない", null, { token: () => { throw new TypeError("detail-value"); } }, 502],
    ["利用者の情報の拒否", null, { user: () => new Response("detail-value", { status: 401 }) }, 502],
    ["利用者の情報の形式", null, { user: () => Response.json({ login: "octocat" }) }, 502],
  ];
  for (const [name, query, answers, status, message = /ログインできませんでした/] of cases) {
    await withGitHub(answers, async ({ logged }) => {
      const registry = fakeRegistry();
      const found = await callback(query ?? `code=${CODE}&state=${STATE}`, {}, ENV, registry);
      assert.equal(found.status, status, name);
      assert.equal(found.headers.get("cache-control"), "no-store", name);
      assert.deepEqual(found.headers.getSetCookie(), ["__Host-maat-login=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax"], name);
      const page = await found.text();
      assert.match(page, message, name);
      assert.match(page, /href="\/auth\/github\/start\?return_to=%2Fp%2Flibrary%2F"/, name);
      for (const secret of ["detail-value", "bad_verification_code", CODE, STATE, VERIFIER, TOKEN, "client-secret-value"]) {
        assert.ok(!page.includes(secret), `${name}: ${secret}`);
      }
      for (const secret of ["detail-value", CODE, STATE, VERIFIER, TOKEN, "client-secret-value"]) {
        assert.ok(!logged.join("\n").includes(secret), `${name}: ${secret}`);
      }
      assert.deepEqual(registry.calls, [], name);
    });
  }
});

test("利用者の情報の取得に失敗しても、取得したトークンを失効させる", async () => {
  await withGitHub({ user: () => new Response("", { status: 500 }) }, async ({ asked }) => {
    await callback(`code=${CODE}&state=${STATE}`);
    assert.equal(asked.at(-1).method, "DELETE");
  });
});

test("トークンの失効に失敗しても、ログインは続ける", async () => {
  for (const revoke of [() => new Response("", { status: 422 }), () => { throw new TypeError("offline"); }]) {
    await withGitHub({ revoke }, async ({ logged }) => {
      const registry = fakeRegistry();
      const found = await callback(`code=${CODE}&state=${STATE}`, {}, ENV, registry);
      assert.equal(found.status, 303);
      assert.equal(registry.calls[0][0], "signIn");
      assert.equal(logged.length, 1);
      assert.ok(!logged[0].includes(TOKEN));
    });
  }
});

test("ログアウトは、Origin が一致する POST だけを受け付ける", async () => {
  const value = "o".repeat(43);
  const registry = fakeRegistry();
  const logout = (options) => authReply(ask("/auth/logout", { method: "POST", cookie: `__Host-maat-session=${value}`, ...options }), ENV, "logout", registry);
  for (const headers of [{}, { Origin: "https://evil.example" }, { Origin: "null" }]) assert.equal((await logout({ headers })).status, 403);
  assert.equal((await logout({ method: "GET", headers: { Origin: ORIGIN } })).status, 405);
  assert.deepEqual(registry.calls, []);
  const done = await logout({ headers: { Origin: ORIGIN } });
  assert.equal(done.status, 204);
  assert.equal(done.headers.get("cache-control"), "no-store");
  assert.deepEqual(done.headers.getSetCookie(), ["__Host-maat-session=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax"]);
  assert.deepEqual(registry.calls, [["signOut", digest(value).toString("hex")]]);
});

test("設定がなければ、ログインの経路は設定がないことを返し、登録簿を使わない", async () => {
  const registry = fakeRegistry();
  const cookie = `__Host-maat-session=${"o".repeat(43)}`;
  for (const env of [{}, { GITHUB_CLIENT_ID: "client-id-1" }, { MAAT_GITHUB_CLIENT_SECRET: "x" }, { GITHUB_CLIENT_ID: "", MAAT_GITHUB_CLIENT_SECRET: "x" }]) {
    for (const action of ["start", "callback", "logout"]) {
      const found = await authReply(ask("/auth/", { method: action === "logout" ? "POST" : "GET", cookie, headers: { Origin: ORIGIN } }), env, action, registry);
      assert.equal(found.status, 503, action);
      assert.equal(found.headers.get("cache-control"), "no-store");
      assert.equal(await found.text(), "GitHub でのログインは設定されていません");
    }
    const session = await sessionReply(ask("/api/session", { cookie }), env, registry);
    assert.deepEqual(await session.json(), { configured: false, status: "signed_out" });
    assert.equal(await signedInUser(ask("/", { cookie }), env, registry), null);
  }
  assert.deepEqual(registry.calls, []);
});

test("現在の利用者は、ID とログイン名だけを返し、Cookie がなければ登録簿を使わない", async () => {
  const registry = fakeRegistry();
  const signedOut = await sessionReply(ask("/api/session"), ENV, registry);
  assert.deepEqual([signedOut.status, await signedOut.json()], [200, { configured: true, status: "signed_out" }]);
  assert.deepEqual(registry.calls, []);
  const signedIn = await sessionReply(ask("/api/session", { cookie: "__Host-maat-session=value" }), ENV, registry);
  assert.equal(signedIn.headers.get("cache-control"), "no-store");
  assert.deepEqual(await signedIn.json(), { configured: true, status: "signed_in", user: { id: 7, login: "octocat" } });
  assert.equal(registry.calls[0][1], digest("value").toString("hex"));
  assert.equal((await sessionReply(ask("/api/session", { method: "POST" }), ENV, registry)).status, 405);
});

test("ログインの経路を判定する", () => {
  assert.deepEqual(routeOf("/auth/github/start"), { kind: "auth", action: "start" });
  assert.deepEqual(routeOf("/auth/github/callback"), { kind: "auth", action: "callback" });
  assert.deepEqual(routeOf("/auth/logout"), { kind: "auth", action: "logout" });
  assert.deepEqual(routeOf("/api/session"), { kind: "session" });
  for (const path of ["/auth", "/auth/github/start/", "/auth/constructor", "//auth/logout", "/api/session/", "toString"]) {
    assert.equal(routeOf(path).kind, "missing", path);
  }
});

async function openAccount(session) {
  const script = await homeReply("GET", "/assets/account.js").text();
  const nodes = new Map();
  const node = (tag) => ({
    tag, children: [], listeners: {}, textContent: "", hidden: true, disabled: false,
    append(...added) { this.children.push(...added); },
    addEventListener(name, listener) { this.listeners[name] = listener; },
  });
  const document = { createElement: node, getElementById: (id) => nodes.get(id) ?? nodes.set(id, node("div")).get(id) };
  const page = { asked: [], reloads: 0, account: document.getElementById("account"), alert: document.getElementById("alert"), logout: () => new Response(null, { status: 204 }) };
  const request = async (path, options) => {
    page.asked.push([path, options]);
    return path === "/api/session" ? session() : page.logout();
  };
  new Function("document", "fetch", "location", script)(document, request, { reload: () => { page.reloads += 1; } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  return page;
}

test("画面は、未ログインならログインのリンクを表示し、設定がなければ何も表示しない", async () => {
  const signedOut = await openAccount(() => Response.json({ configured: true, status: "signed_out" }));
  assert.equal(signedOut.account.hidden, false);
  assert.deepEqual(signedOut.account.children.map((child) => [child.tag, child.textContent, child.href]), [["a", "GitHub でログイン", "/auth/github/start?return_to=%2F"]]);
  for (const session of [
    () => Response.json({ configured: false, status: "signed_out" }),
    () => new Response("down", { status: 500 }),
    () => Promise.reject(new TypeError("offline")),
  ]) {
    const page = await openAccount(session);
    assert.deepEqual([page.account.hidden, page.account.children.length], [true, 0]);
  }
});

test("画面は、ログイン中の利用者名とログアウトを表示する", async () => {
  const page = await openAccount(() => Response.json({ configured: true, status: "signed_in", user: { id: 7, login: "<b>octocat</b>" } }));
  const [name, button] = page.account.children;
  assert.deepEqual([page.account.hidden, name.textContent, button.textContent], [false, "@<b>octocat</b> でログインしています", "ログアウト"]);

  page.logout = () => new Response("", { status: 500 });
  await button.listeners.click();
  assert.deepEqual([page.alert.textContent, page.alert.hidden, button.disabled, page.reloads], ["ログアウトできませんでした", false, false, 0]);

  page.logout = () => new Response(null, { status: 204 });
  await button.listeners.click();
  await until(() => page.reloads === 1);
  assert.deepEqual(page.asked.at(-1), ["/auth/logout", { method: "POST" }]);
});
