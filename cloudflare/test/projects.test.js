import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import { Project } from "../src/project.js";
import { routeOf } from "../src/routes.js";
import { cleanups, librarySources, listen, startModel, startWorker, until, withCleanup } from "./harness.js";

test("IDと名称を検証して、不変の値を返す", () => {
  const made = Project.create(null, { id: "paytiv", name: "  Paytiv  " }, 5);
  assert.deepEqual(made, { ok: true, project: { id: "paytiv", name: "Paytiv", createdAt: 5 } });
  assert.ok(Object.isFrozen(made) && Object.isFrozen(made.project));
  for (const id of ["a", "a1-b", `a${"b".repeat(39)}`]) assert.equal(Project.create(null, { id, name: "n" }, 1).ok, true, id);
  for (const id of ["", "1a", "-a", "A", "a_b", "a/b", "a.b", "あ", "a\n", `a${"b".repeat(40)}`, 1, null, undefined]) {
    assert.equal(Project.create(null, { id, name: "n" }, 1).reason, "invalid", String(id));
  }
  assert.equal(Project.create(null, { id: "a", name: "📚".repeat(80) }, 1).ok, true);
  for (const name of ["", "   ", "あ".repeat(81), "a\nb", "a\u0000", "\ud800", 1, null, undefined]) {
    assert.equal(Project.create(null, { id: "a", name }, 1).reason, "invalid", String(name));
  }
  assert.equal(Project.create(made.project, { id: "paytiv", name: "n" }, 9).reason, "duplicate");
  assert.deepEqual(Project.rename(made.project, { name: "新しい名称", id: "other" }).project, { id: "paytiv", name: "新しい名称", createdAt: 5 });
  assert.equal(made.project.name, "Paytiv");
  assert.equal(Project.rename(null, { name: "n" }).reason, "missing");
  assert.equal(Project.rename(made.project, { name: "" }).reason, "invalid");
});

test("接頭辞を外す対象は、区切りが曖昧でない経路に限る", () => {
  const path = (given) => new URL(`https://maat.example${given}`).pathname;
  assert.deepEqual(routeOf("/p/a/api/workspace"), { kind: "project", id: "a", path: "/api/workspace" });
  assert.deepEqual(routeOf("/p/a/"), { kind: "project", id: "a", path: "/" });
  assert.deepEqual(routeOf("/p/a"), { kind: "bare", id: "a" });
  for (const given of ["/p/a//api/sources", "/p/a/%2F%2Fapi", "/p/a/api%2fsources", "/p/a/..%2fb/api/sources", "/p/a/%5C..%5Cb", "/p/a%2fapi/x", "//p/a/", "//api/projects", "/p//a/", "/p/A/", "/api/projects/", "/api/projects/a%2fb", "/api/workspace", "/mcp"]) {
    assert.equal(routeOf(path(given)).kind, "missing", given);
  }
  for (const [given, id] of [["/p/a/../b/api/sources", "b"], ["/p/a/%2e%2e/b/api/sources", "b"], ["/p/a\\..\\b\\api/sources", "b"]]) {
    assert.equal(routeOf(path(given)).id, id, given);
  }
});

const cleanup = cleanups();
let worker;
before(async () => {
  worker = await startWorker({ project: null });
  cleanup.add(worker.stop);
});
after(cleanup.run);

const create = (id, name, headers) => worker.post("/api/projects", { id, name }, headers);
const rename = (id, body, headers = {}) =>
  fetch(`${worker.origin}/api/projects/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json", Origin: worker.origin, ...headers }, body: JSON.stringify(body) });
const listed = async () => (await worker.json("/api/projects")).projects;
const inside = (id, path) => worker.json(`/p/${id}${path}`);

const raw = (path, method = "GET") => new Promise((resolve, reject) => {
  const { hostname, port } = new URL(worker.origin);
  const request = http.request({ hostname, port, path, method }, (response) => {
    let body = "";
    response.on("data", (chunk) => { body += chunk; });
    response.on("end", () => resolve({ status: response.statusCode, body }));
  });
  request.on("error", reject);
  request.end();
});

test("プロジェクトを作成して、一覧を取得する", async () => {
  assert.deepEqual(await listed(), []);
  const made = await create("paytiv", "Paytiv");
  assert.equal(made.status, 201, await made.clone().text());
  const { project } = await made.json();
  assert.deepEqual([project.id, project.name, typeof project.createdAt], ["paytiv", "Paytiv", "number"]);
  assert.equal((await create("saniwa", "Saniwa")).status, 201);
  assert.deepEqual((await listed()).map(({ id, name }) => [id, name]), [["paytiv", "Paytiv"], ["saniwa", "Saniwa"]]);
});

test("重複するIDと不正なIDと名称を断る", async () => {
  const before = await listed();
  const duplicate = await create("paytiv", "別の名称");
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).code, "duplicate");
  for (const [id, name] of [["Bad", "n"], ["a/b", "n"], ["ok", ""], ["ok", "a".repeat(81)], [undefined, "n"], [{}, "n"], ["ok", {}]]) {
    const refused = await create(id, name);
    assert.equal(refused.status, 422, `${id} ${name}`);
    assert.equal((await refused.json()).code, "invalid");
  }
  assert.deepEqual(await listed(), before);
});

test("他のサイトからの作成と、形式が正しくない作成を断る", async () => {
  const before = await listed();
  const send = (headers, body) => fetch(`${worker.origin}/api/projects`, { method: "POST", headers, body });
  const json = { "Content-Type": "application/json", Origin: worker.origin };
  const body = JSON.stringify({ id: "forged", name: "n" });
  assert.equal((await send({ ...json, Origin: "https://evil.example" }, body)).status, 403);
  assert.equal((await send({ "Content-Type": "application/json" }, body)).status, 403);
  assert.equal((await send({ ...json, "Content-Type": "text/plain" }, body)).status, 415);
  assert.equal((await send(json, "{")).status, 400);
  assert.equal((await send(json, JSON.stringify({ id: "big", name: "a".repeat(5000) }))).status, 413);
  assert.equal((await fetch(`${worker.origin}/api/projects`, { method: "DELETE", headers: json })).status, 405);
  assert.deepEqual(await listed(), before);
});

test("登録していないIDは404にし、モデルを作らない", async () => {
  for (const path of ["/p/unknown", "/p/unknown/", "/p/unknown/api/workspace", "/p/unknown/mcp", "/api/workspace", "/mcp", "/api/sources"]) {
    assert.equal((await worker.get(path)).status, 404, path);
  }
  assert.equal((await worker.put("/p/unknown/api/sources", { "rdra.maat": 'method rdra\n\nactor guest "来館者"\n' })).status, 404);
  assert.equal((await create("unknown", "後から作成")).status, 201);
  assert.deepEqual(await inside("unknown", "/api/sources"), {});
});

test("名称を変更すると、画面に表示する名称も変わる。IDは変わらない", async () => {
  assert.equal((await inside("saniwa", "/api/workspace")).project, "Saniwa");
  const renamed = await rename("saniwa", { id: "other", name: "審神者" });
  assert.equal(renamed.status, 200, await renamed.clone().text());
  assert.equal((await renamed.json()).project.id, "saniwa");
  assert.equal((await inside("saniwa", "/api/workspace")).project, "審神者");
  assert.equal((await rename("saniwa", { name: " " })).status, 422);
  assert.equal((await rename("absent", { name: "n" })).status, 404);
  assert.equal((await rename("saniwa", { name: "n" }, { Origin: "https://evil.example" })).status, 403);
  assert.deepEqual((await listed()).map(({ id }) => id).filter((id) => id === "other" || id === "absent"), []);
});

test("プロジェクトの画面と資源は、接頭辞の下で返す", async () => {
  const bare = await fetch(`${worker.origin}/p/paytiv`, { redirect: "manual" });
  assert.equal(bare.status, 308);
  assert.equal(bare.headers.get("location"), "/p/paytiv/");
  const page = await worker.get("/p/paytiv/");
  assert.equal(page.status, 200);
  const html = await page.text();
  for (const [, asset] of html.matchAll(/(?:href|src)="(assets\/[^"]+)"/g)) {
    assert.equal((await worker.get(`/p/paytiv/${asset}`)).status, 200, asset);
  }
  assert.equal(html.match(/(?:href|src)="assets\//g).length, 4);
  assert.doesNotMatch(html, /(?:href|src)="\/assets/);
});

test("2つのプロジェクトのモデルと履歴とチャットは混ざらない", async () => {
  await withCleanup(async (cleanup) => {
    const model = await startModel([async ({ text, finish }) => { text("Paytivの応答です"); finish("stop"); }]);
    cleanup.add(model.stop);
    const own = await startWorker({ project: null, vars: { MAAT_LITELLM_URL: model.url, MAAT_LITELLM_MODEL: "test-model" } });
    cleanup.add(own.stop);
    for (const id of ["paytiv", "saniwa"]) assert.equal((await own.post("/api/projects", { id, name: id })).status, 201);
    const state = (id) => own.json(`/p/${id}/api/workspace`);
    const untouched = await state("saniwa");
    const chats = await own.json("/p/saniwa/api/conversations");
    const feeds = {};
    for (const id of ["paytiv", "saniwa"]) {
      feeds[id] = await listen({ base: `${own.origin}/p/${id}` });
      cleanup.add(feeds[id].close);
    }

    const sources = await librarySources();
    assert.equal((await own.put("/p/paytiv/api/sources", sources)).status, 200);
    const proposed = await own.post("/p/paytiv/mcp", {
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "propose_changes", arguments: { version: (await state("paytiv")).version, reason: "追加", operations: [{ op: "add_element", element: { id: "guest-reader", kind: "actor", name: "来館者" } }] } },
    }, { Accept: "application/json, text/event-stream" });
    assert.equal(proposed.status, 200, await proposed.clone().text());
    assert.equal((await own.post("/p/paytiv/api/messages", { text: "督促を見直したい" })).status, 202);
    await until(() => feeds.paytiv.events.some(({ event }) => event === "done"));

    const changed = await state("paytiv");
    assert.ok(changed.version > 0);
    assert.equal(changed.conversation.length, 2);
    const other = await state("saniwa");
    assert.equal(other.version, untouched.version);
    assert.deepEqual(other.conversation, []);
    assert.deepEqual(other.elements, []);
    assert.deepEqual(other.agent.unrecorded, []);
    assert.notEqual(other.project_id, changed.project_id);
    assert.deepEqual(await own.json("/p/saniwa/api/sources"), {});
    assert.deepEqual(await own.json("/p/saniwa/api/conversations"), chats);
    assert.deepEqual(feeds.saniwa.events, []);
  });
});

test("内部で使うヘッダーを外部から指定しても無視する", async () => {
  const spoofed = { "X-Maat-Project": encodeURIComponent("偽の名称"), "X-Maat-Claims": encodeURIComponent("{}") };
  const found = await fetch(`${worker.origin}/p/paytiv/api/workspace`, { headers: spoofed });
  assert.equal(found.status, 200, await found.clone().text());
  assert.equal((await found.json()).project, "Paytiv");
});

test("曖昧な経路は、他の経路に届かない", async () => {
  assert.equal((await worker.put("/p/saniwa/api/sources", { "rdra.maat": 'method rdra\n\nactor secret "非公開"\n' })).status, 200);
  for (const path of ["/p/paytiv//api/sources", "/p/paytiv/..%2fsaniwa/api/sources", "/p/paytiv%2f..%2fsaniwa/api/sources", "/p/paytiv/api%2fsources", "//p/saniwa/api/sources", "//api/projects", "/p/paytiv/%2F%2Fsaniwa/api/sources"]) {
    const found = await raw(path);
    assert.equal(found.status, 404, path);
    assert.doesNotMatch(found.body, /非公開|Saniwa/);
  }
  for (const path of ["/p/paytiv/../unregistered/api/sources", "/p/paytiv/%2e%2e/%2e%2e/api/sources", "/p/paytiv/../../mcp"]) {
    assert.equal((await raw(path)).status, 404, path);
  }
  assert.doesNotMatch((await raw("/p/paytiv/api/sources")).body, /非公開/);
});

test("一覧と作成の画面は、既存の画面と同じ強さの CSP で返す", async () => {
  const [home, scoped] = [await worker.get("/"), await worker.get("/p/paytiv/")];
  assert.equal(home.status, 200);
  for (const name of ["content-security-policy", "x-content-type-options", "x-frame-options", "referrer-policy", "cross-origin-resource-policy", "cache-control"]) {
    assert.equal(home.headers.get(name), scoped.headers.get(name), name);
  }
  const html = await home.text();
  assert.match(html, /<form/);
  assert.doesNotMatch(html, /<script(?![^>]*src=)|\son\w+=/);
  for (const path of ["/assets/home.js", "/assets/home.css"]) assert.equal((await worker.get(path)).status, 200, path);
  assert.equal((await worker.post("/", {})).status, 405);
});

async function openHome(answer) {
  const script = await (await worker.get("/assets/home.js")).text();
  const asked = [];
  const nodes = new Map();
  const document = { activeElement: null, body: null };
  const node = (tag) => ({
    tag, children: [], listeners: {}, attributes: {}, id: "", value: "", textContent: "", hidden: false, disabled: false, readOnly: false,
    append(...added) { this.children.push(...added); },
    addEventListener(name, listener) { this.listeners[name] = listener; },
    setAttribute(name, value) { this.attributes[name] = value; },
    contains(other) { return other === this || this.children.some((child) => child.contains(other)); },
    focus() { document.activeElement = this; },
    select() { this.selected = true; },
    fire(name, event = {}) {
      let prevented = false;
      this.listeners[name]?.({ preventDefault: () => { prevented = true; }, ...event });
      return prevented;
    },
  });
  document.body = node("body");
  document.activeElement = document.body;
  document.createElement = node;
  document.getElementById = (id) => nodes.get(id) ?? nodes.set(id, node("div")).get(id);
  const moved = [];
  const page = { asked, moved, document, answer };
  const request = async (path, options) => { asked.push([path, options]); return page.answer(path, options); };
  new Function("document", "fetch", "location", script)(document, request, { assign: (url) => moved.push(url) });
  return page;
}

const projects = (...names) => () => Response.json({ projects: names.map((name, at) => ({ id: `p${at}`, name, createdAt: 0 })) });
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("一覧の画面は、一覧を表示して、作成を要求する", async () => {
  const page = await openHome(projects("<b>Paytiv</b>"));
  const $ = page.document.getElementById;
  await until(() => $("list").children.length === 1);
  const [link] = $("list").children[0].children;
  assert.equal(link.href, "/p/p0/");
  assert.equal(link.children[0].textContent, "<b>Paytiv</b>");

  page.answer = () => Response.json({ error: "同じIDのプロジェクトがあります" }, { status: 409 });
  $("project-id").value = "paytiv";
  $("name").value = "Paytiv";
  $("create").fire("submit");
  await settle();
  assert.deepEqual(page.asked.at(-1), ["/api/projects", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "paytiv", name: "Paytiv" }) }]);
  assert.equal($("alert").textContent, "同じIDのプロジェクトがあります");
  assert.equal($("submit").disabled, false);
  assert.equal($("name").value, "Paytiv");
  assert.deepEqual(page.moved, []);
});

async function renaming(...names) {
  const page = await openHome(projects(...names));
  await until(() => page.document.getElementById("list").children.length === names.length);
  const [link, rename, form] = page.document.getElementById("list").children[0].children;
  const [field, save, cancel, fault] = form.children;
  const patches = () => page.asked.filter(([, options]) => options?.method === "PATCH");
  return { page, link, rename, form, field, save, cancel, fault, patches, focused: () => page.document.activeElement };
}

test("名称の入力欄は、行のボタンで開き、Escape とキャンセルで閉じてボタンに戻る", async () => {
  const { link, rename, form, field, cancel, patches, focused } = await renaming("Paytiv");
  assert.equal(form.hidden, true);
  assert.equal(rename.attributes["aria-label"], "「Paytiv」の名称を変更");
  rename.fire("click");
  assert.deepEqual([link.hidden, rename.hidden, form.hidden, field.value, field.selected, focused() === field], [true, true, false, "Paytiv", true, true]);

  field.value = "書きかけ";
  assert.equal(form.fire("keydown", { key: "Escape", isComposing: true }), false);
  assert.equal(form.hidden, false);
  assert.equal(form.fire("keydown", { key: "Escape" }), true);
  assert.deepEqual([link.hidden, rename.hidden, form.hidden, focused() === rename], [false, false, true, true]);

  rename.fire("click");
  assert.equal(field.value, "Paytiv");
  cancel.fire("click");
  assert.deepEqual([form.hidden, focused() === rename, patches().length], [true, true, 0]);
});

test("変換中の Enter では保存せず、保存中は二重に送信しない", async () => {
  const { page, link, rename, form, field, save, cancel, patches, focused } = await renaming("Paytiv", "Saniwa");
  let respond;
  page.answer = () => new Promise((resolve) => { respond = resolve; });
  rename.fire("click");
  field.value = "  新しい名称  ";
  for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
    assert.equal(field.fire("keydown", { key: "Enter", ...composition }), true);
  }
  assert.equal(patches().length, 0);

  assert.equal(field.fire("keydown", { key: "Enter" }), true);
  field.fire("keydown", { key: "Enter" });
  form.fire("submit");
  form.fire("keydown", { key: "Escape" });
  assert.deepEqual(patches(), [["/api/projects/p0", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "  新しい名称  " }) }]]);
  assert.deepEqual([field.readOnly, save.disabled, cancel.disabled, form.hidden, form.attributes["aria-busy"]], [true, true, true, false, "true"]);

  respond(Response.json({ project: { id: "p0", name: "新しい名称", createdAt: 0 } }));
  await settle();
  assert.deepEqual([field.readOnly, save.disabled, form.hidden, link.hidden, focused() === rename], [false, false, true, false, true]);
  assert.equal(link.children[0].textContent, "新しい名称");
  assert.equal(rename.attributes["aria-label"], "「新しい名称」の名称を変更");
});

test("保存に失敗した理由を入力欄の下に表示し、入力を残して直せる", async () => {
  const { page, link, rename, form, field, fault, focused } = await renaming("Paytiv");
  page.answer = () => Response.json({ error: "名称は1〜80文字で入力してください" }, { status: 422 });
  rename.fire("click");
  field.value = "";
  form.fire("submit");
  await settle();
  assert.deepEqual([form.hidden, fault.hidden, fault.textContent, fault.attributes.role, field.attributes["aria-invalid"], field.attributes["aria-describedby"] === fault.id], [false, false, "名称は1〜80文字で入力してください", "alert", "true", true]);
  assert.deepEqual([field.value, field.readOnly, focused() === field, link.children[0].textContent], ["", false, true, "Paytiv"]);

  page.answer = () => Promise.reject(new TypeError("offline"));
  field.fire("keydown", { key: "Enter" });
  await settle();
  assert.equal(fault.textContent, "サーバーに接続できません");

  form.fire("keydown", { key: "Escape" });
  rename.fire("click");
  assert.deepEqual([fault.hidden, fault.textContent, field.value], [true, "", "Paytiv"]);
});

test("保存中に別の場所へ移動した場合は、フォーカスを戻さない", async () => {
  const { page, rename, field } = await renaming("Paytiv");
  let respond;
  page.answer = () => new Promise((resolve) => { respond = resolve; });
  rename.fire("click");
  field.fire("keydown", { key: "Enter" });
  const elsewhere = page.document.getElementById("project-id");
  page.document.activeElement = elsewhere;
  respond(Response.json({ project: { id: "p0", name: "Paytiv", createdAt: 0 } }));
  await settle();
  assert.equal(page.document.activeElement, elsewhere);
});

function held() {
  const pending = [];
  const answer = () => {
    const { promise, resolve } = Promise.withResolvers();
    pending.push(resolve);
    return promise;
  };
  return { answer, pending };
}

const listOf = (...ids) => Response.json({ projects: ids.map((id) => ({ id, name: id, createdAt: 0 })) });
const created = (id) => Response.json({ project: { id, name: id, createdAt: 0 } }, { status: 201 });
const unavailable = () => Response.json({ error: "一覧を取得できません" }, { status: 500 });
const shown = ($) => ({ rows: $("list").children.map((item) => item.children[0].href), list: !$("list").hidden, empty: !$("empty").hidden });
const only = (...ids) => ({ rows: ids.map((id) => `/p/${id}/`), list: true, empty: false });

async function creating(initial) {
  const server = held();
  const page = await openHome(server.answer);
  const $ = page.document.getElementById;
  const respond = async (at, response) => {
    server.pending[at](response);
    await settle();
  };
  if (initial) await respond(0, initial);
  $("create").fire("submit");
  await respond(1, created("paytiv"));
  return { page, $, respond };
}

test("初回の一覧が作成後の取得より遅れて届いても、作成したプロジェクトを表示し続ける", async () => {
  for (const late of [listOf(), unavailable()]) {
    const { $, respond } = await creating();
    await respond(2, listOf("paytiv"));
    assert.deepEqual(shown($), only("paytiv"));
    await respond(0, late);
    assert.deepEqual(shown($), only("paytiv"));
    assert.equal($("alert").textContent, "");
    assert.equal($("submit").disabled, false);
  }
});

test("作成後に、作成したプロジェクトのテーマの画面へ移動する", async () => {
  const { page } = await creating(listOf());
  assert.deepEqual(page.moved, ["/p/paytiv/#charter"]);
});

test("作成後の取得だけが失敗しても、作成したプロジェクトを表示して理由を示す", async () => {
  const loaded = await creating(listOf());
  await loaded.respond(2, unavailable());
  assert.deepEqual(shown(loaded.$), only("paytiv"));
  assert.equal(loaded.$("alert").textContent, "一覧を取得できません");
  assert.deepEqual([loaded.$("submit").disabled, loaded.$("name").value], [false, ""]);

  const waiting = await creating();
  await waiting.respond(2, unavailable());
  assert.deepEqual(shown(waiting.$), only("paytiv"));
  await waiting.respond(0, listOf("saniwa"));
  assert.deepEqual(shown(waiting.$), only("paytiv", "saniwa"));
});

test("名称の保存中に一覧の取得が届いても、入力とフォーカスを保つ", async () => {
  const { page, $, respond } = await creating(listOf("saniwa"));
  const [link, rename, form] = $("list").children[0].children;
  const [field, save] = form.children;
  rename.fire("click");
  field.value = "書きかけ";
  field.fire("keydown", { key: "Enter" });
  await respond(2, listOf("saniwa", "paytiv"));
  assert.deepEqual(shown($), only("saniwa", "paytiv"));
  assert.deepEqual([form.hidden, link.hidden, field.value, field.readOnly, save.disabled, page.document.activeElement === field], [false, true, "書きかけ", true, true, true]);
  await respond(3, Response.json({ project: { id: "saniwa", name: "書きかけ", createdAt: 0 } }));
  assert.deepEqual([form.hidden, link.children[0].textContent, page.document.activeElement === rename], [true, "書きかけ", true]);
});

test("再起動しても登録簿が残り、サービスは一覧の取得だけができる", async () => {
  const before = await listed();
  await worker.stop({ keep: true });
  worker = await startWorker({ project: null, state: worker.state, vars: { MAAT_LOCAL_AS_SERVICE: "1" } });
  cleanup.add(worker.stop);
  assert.deepEqual(await listed(), before);
  const claimed = { "X-Maat-Claims": encodeURIComponent(JSON.stringify({ email: "local@localhost", sub: "local" })) };
  for (const headers of [{}, claimed]) {
    assert.equal((await create("by-service", "n", headers)).status, 403);
    assert.equal((await rename("paytiv", { name: "n" }, headers)).status, 403);
  }
  assert.deepEqual(await listed(), before);
  assert.equal((await worker.get("/p/paytiv/api/sources")).status, 200);
});

test("ログインしていない要求は、一覧にも登録簿にもプロジェクトにも届かない", async () => {
  const closed = await startWorker({ project: null, state: undefined, vars: { MAAT_LOCAL_WITHOUT_ACCESS: "" } });
  try {
    for (const path of ["/", "/assets/home.js", "/api/projects", "/api/projects/paytiv", "/p/paytiv", "/p/paytiv/", "/p/paytiv/mcp", "/p/unknown/api/workspace", "/nothing"]) {
      for (const method of ["GET", "POST"]) {
        const found = await fetch(closed.origin + path, { method, redirect: "manual" });
        assert.equal(found.status, 401, `${method} ${path}`);
        await found.body?.cancel();
      }
    }
  } finally {
    await closed.stop();
  }
});
