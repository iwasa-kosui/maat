import { plain, SECURITY } from "./reply.js";
import { TOKENS_PAGE, TOKENS_SCRIPT } from "./tokens-page.js";

const PAGE_SECURITY = Object.freeze({
  ...SECURITY,
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Resource-Policy": "same-origin",
});

const PAGE = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>プロジェクト一覧 - maat</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="/assets/home.css">
<script type="module" src="/assets/home.js"></script>
<script type="module" src="/assets/account.js"></script>
</head>
<body>
<header class="top">maat<div class="account" id="account" hidden></div></header>
<main>
  <h1>プロジェクト一覧</h1>
  <p class="alert" id="alert" role="alert" hidden></p>
  <section class="tray" aria-label="プロジェクト">
    <p class="sheet empty" id="empty" hidden>プロジェクトはありません</p>
    <ul class="sheet list" id="list" hidden></ul>
  </section>
  <section class="tray" aria-labelledby="create-title">
    <h2 id="create-title">プロジェクトを作成</h2>
    <form class="sheet" id="create">
      <label>名称<input id="name" autocomplete="off"></label>
      <label>ID<input id="project-id" maxlength="40" autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="id-note"></label>
      <p class="note" id="id-note">英小文字・数字・ハイフンの1〜40文字で、先頭は英字です。IDは作成後に変更できません。</p>
      <div><button type="submit" class="button" id="submit">作成</button></div>
    </form>
  </section>
</main>
</body>
</html>
`;

const STYLE = `:root {
  color-scheme: light dark;
  --bg: light-dark(#fcfcfc, #0f0f11); --tray: light-dark(#f0f0f0, #1a1a1d); --card: light-dark(#fff, #232326);
  --line: light-dark(#f0f0f0, rgba(255,255,255,.08)); --edge: light-dark(#e5e5e5, rgba(255,255,255,.1));
  --ink: light-dark(#171717, #ededed); --muted: light-dark(#6b6b6b, #9b9b9b); --wash: light-dark(#f5f5f5, #2c2c30);
  --alert: light-dark(#a85000, #f28a2e); --alert-soft: light-dark(#fff1e0, #38240f);
  --focus: light-dark(rgba(0,96,226,.7), rgba(77,141,255,.8));
  --main: light-dark(#26242b, #ececef); --on-main: light-dark(#fff, #121213);
  --shadow: 0 1px 2px light-dark(rgba(0,0,0,.06), rgba(0,0,0,.4));
}
* { box-sizing: border-box; }
body {
  margin: 0; background: var(--bg); color: var(--ink); font-size: 14px; line-height: 1.5; -webkit-font-smoothing: antialiased;
  font-family: "Inter", "Hiragino Sans", "Noto Sans JP", system-ui, sans-serif;
}
h1, h2, p, ul { margin: 0; padding: 0; }
ul { list-style: none; }
[hidden] { display: none !important; }
:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
.top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 14px 16px; font-size: 15px; font-weight: 600; }
.account { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 13px; font-weight: 400; color: var(--muted); overflow-wrap: anywhere; }
a.button, a.quiet { display: inline-flex; align-items: center; text-decoration: none; }
main { max-width: 640px; margin: 0 auto; padding: 8px 16px 32px; display: flex; flex-direction: column; gap: 16px; }
h1 { font-size: 20px; font-weight: 600; }
h2 { padding: 6px 12px 8px; font-size: 14px; font-weight: 500; }
.tray { background: var(--tray); border-radius: 22px; padding: 6px; }
.sheet { background: var(--card); border: 1px solid var(--edge); border-radius: 16px; box-shadow: var(--shadow); }
.list li + li { border-top: 1px solid var(--line); }
.list li { display: flex; align-items: center; }
.list li:first-child { border-radius: 15px 15px 0 0; }
.list li:last-child { border-radius: 0 0 15px 15px; }
.list li:only-child { border-radius: 15px; }
.list li:has(> a:hover) { background: var(--wash); }
.list a { flex: 1; min-width: 0; display: flex; flex-direction: column; padding: 12px 16px; border-radius: 12px; color: inherit; text-decoration: none; overflow-wrap: anywhere; }
.list a:focus-visible { outline-offset: -2px; }
.list b { font-weight: 500; }
.list li > .quiet { flex: none; margin-right: 8px; }
.list form { flex: 1; min-width: 0; flex-direction: row; flex-wrap: wrap; align-items: center; gap: 8px; padding: 12px 16px; }
.entry, .confirm { flex: 1; min-width: 0; padding: 12px 16px; overflow-wrap: anywhere; }
.entry { display: flex; flex-direction: column; }
.confirm, .secret { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.confirm p, .secret p { flex-basis: 100%; }
.secret { padding: 14px 16px; }
.secret input { flex: 1 1 240px; min-width: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.list input { flex: 1 1 220px; min-width: 0; }
.fault { flex-basis: 100%; font-size: 13px; color: var(--alert); overflow-wrap: anywhere; }
small, .note { font-size: 12px; color: var(--muted); }
.empty { padding: 16px; color: var(--muted); }
form { padding: 14px 16px; display: flex; flex-direction: column; gap: 12px; }
label { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--muted); }
input, select { font: inherit; min-height: 36px; padding: 6px 10px; color: var(--ink); background: var(--card); border: 0; border-radius: 9px; box-shadow: 0 0 0 1px var(--edge), var(--shadow); }
.button { font: inherit; font-size: 13px; font-weight: 500; min-height: 36px; padding: 5px 18px; border: 0; border-radius: 9px; cursor: pointer; background: var(--main); color: var(--on-main); }
.quiet { font: inherit; font-size: 13px; min-height: 36px; padding: 5px 10px; border: 0; border-radius: 9px; cursor: pointer; background: none; color: var(--muted); }
.quiet:hover:not(:disabled) { background: var(--wash); color: var(--ink); }
.button:disabled, .quiet:disabled { cursor: default; opacity: .45; }
.alert { background: var(--alert-soft); color: var(--alert); border-radius: 12px; padding: 10px 14px; overflow-wrap: anywhere; }
@media (max-width: 560px) {
  .list input { flex-basis: 100%; }
  input, select, .button, .quiet { min-height: 40px; }
}
`;

const SCRIPT = `const $ = (id) => document.getElementById(id);
const dated = new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium" });
const listed = new Set();
let loads = 0;
let applied = 0;
const composing = (event) => event.isComposing || event.keyCode === 229;

function show(message) {
  $("alert").textContent = message;
  $("alert").hidden = !message;
}

async function request(path, options) {
  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new Error("サーバーに接続できません");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "要求を処理できませんでした");
  return data;
}

const send = (method, path, body) => request(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

function element(tag, properties, ...children) {
  const made = Object.assign(document.createElement(tag), properties);
  made.append(...children);
  return made;
}

function row(project) {
  let current = project.name;
  let saving = false;
  const name = element("b", { textContent: current });
  const about = element("small", { textContent: project.id + "・作成日 " + dated.format(project.createdAt) });
  const link = element("a", { href: "/p/" + project.id + "/" }, name, about);
  const rename = element("button", { type: "button", className: "quiet", textContent: "名称を変更" });
  const field = element("input", { autocomplete: "off" });
  const save = element("button", { type: "submit", className: "button", textContent: "保存" });
  const cancel = element("button", { type: "button", className: "quiet", textContent: "キャンセル" });
  const fault = element("p", { className: "fault", id: "fault-" + project.id, hidden: true });
  const form = element("form", { hidden: true }, field, save, cancel, fault);
  field.setAttribute("aria-label", "名称");
  field.setAttribute("aria-describedby", fault.id);
  fault.setAttribute("role", "alert");

  const describe = () => rename.setAttribute("aria-label", "「" + current + "」の名称を変更");

  function complain(message) {
    fault.textContent = message;
    fault.hidden = !message;
    field.setAttribute("aria-invalid", String(Boolean(message)));
  }

  function busy(on) {
    saving = on;
    field.readOnly = on;
    save.disabled = on;
    cancel.disabled = on;
    form.setAttribute("aria-busy", String(on));
  }

  function edit(on) {
    link.hidden = on;
    rename.hidden = on;
    form.hidden = !on;
  }

  function close() {
    edit(false);
    rename.focus();
  }

  async function submit() {
    if (saving) return;
    busy(true);
    complain("");
    let failure = "";
    try {
      const done = await send("PATCH", "/api/projects/" + project.id, { name: field.value });
      current = done.project.name;
      name.textContent = current;
      describe();
    } catch (error) {
      failure = error.message;
    }
    const stayed = form.contains(document.activeElement) || document.activeElement === document.body;
    busy(false);
    if (failure) {
      complain(failure);
      if (stayed) field.focus();
    } else {
      edit(false);
      if (stayed) rename.focus();
    }
  }

  rename.addEventListener("click", () => {
    field.value = current;
    complain("");
    edit(true);
    field.focus();
    field.select();
  });
  cancel.addEventListener("click", close);
  field.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (!composing(event)) submit();
  });
  form.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || composing(event) || saving) return;
    event.preventDefault();
    close();
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submit();
  });

  describe();
  return element("li", {}, link, rename, form);
}

function add(project) {
  if (listed.has(project.id)) return;
  listed.add(project.id);
  $("list").append(row(project));
}

function reveal() {
  $("list").hidden = !listed.size;
  $("empty").hidden = listed.size > 0;
}

async function load() {
  const ticket = ++loads;
  try {
    const { projects } = await request("/api/projects");
    if (ticket < applied) return;
    applied = ticket;
    projects.forEach(add);
    reveal();
  } catch (error) {
    if (ticket > applied) show(error.message);
  }
}

$("create").addEventListener("submit", async (event) => {
  event.preventDefault();
  if ($("submit").disabled) return;
  $("submit").disabled = true;
  show("");
  try {
    const { project } = await send("POST", "/api/projects", { id: $("project-id").value, name: $("name").value });
    $("name").value = "";
    $("project-id").value = "";
    location.assign("/p/" + project.id + "/#charter");
    await load();
    add(project);
    reveal();
  } catch (error) {
    show(error.message);
  }
  $("submit").disabled = false;
});

load();
`;

const START = "/auth/github/start?return_to=";

const ACCOUNT_SCRIPT = `const account = document.getElementById("account");

function element(tag, properties) {
  return Object.assign(document.createElement(tag), properties);
}

function signedIn(login) {
  const name = element("span", { textContent: "@" + login + " でログインしています" });
  const logout = element("button", { type: "button", className: "quiet", textContent: "ログアウト" });
  logout.addEventListener("click", async () => {
    logout.disabled = true;
    const response = await fetch("/auth/logout", { method: "POST" }).catch(() => null);
    if (response?.ok) return location.reload();
    logout.disabled = false;
    const alert = document.getElementById("alert");
    alert.textContent = "ログアウトできませんでした";
    alert.hidden = false;
  });
  const tokens = element("a", { className: "quiet", href: "/tokens", textContent: "アクセストークン" });
  return location.pathname === "/tokens" ? [name, logout] : [name, logout, tokens];
}

async function load() {
  const response = await fetch("/api/session");
  if (!response.ok) return;
  const session = await response.json();
  if (!session.configured) return;
  const back = location.pathname === "/tokens" ? "%2Ftokens" : "%2F";
  const signIn = () => [element("a", { className: "quiet", href: "${START}" + back, textContent: "GitHub でログイン" })];
  account.append(...(session.status === "signed_in" ? signedIn(session.user.login) : signIn()));
  account.hidden = false;
}

load().catch(() => {});
`;

const retryPage = (message, returnTo) => `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>ログイン - maat</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="/assets/home.css">
</head>
<body>
<header class="top">maat</header>
<main>
  <h1>ログイン</h1>
  <p class="alert" role="alert">${message}</p>
  <div><a class="button" href="${START}${encodeURIComponent(returnTo)}">GitHub でログイン</a></div>
  <div><a class="quiet" href="/">プロジェクト一覧に戻る</a></div>
</main>
</body>
</html>
`;

export function signInAgainReply({ message, returnTo, status, cookie }) {
  const headers = { ...PAGE_SECURITY, "Content-Type": "text/html; charset=utf-8" };
  if (cookie) headers["Set-Cookie"] = cookie;
  return new Response(retryPage(message, returnTo), { status, headers });
}

const SERVED = Object.freeze({
  "/": ["text/html; charset=utf-8", PAGE],
  "/assets/home.js": ["text/javascript; charset=utf-8", SCRIPT],
  "/assets/home.css": ["text/css; charset=utf-8", STYLE],
  "/assets/account.js": ["text/javascript; charset=utf-8", ACCOUNT_SCRIPT],
  "/tokens": ["text/html; charset=utf-8", TOKENS_PAGE],
  "/assets/tokens.js": ["text/javascript; charset=utf-8", TOKENS_SCRIPT],
});

export function homeReply(method, path) {
  if (method !== "GET") return plain("この方法では要求できません", 405);
  const [type, body] = SERVED[path];
  return new Response(body, { headers: { ...PAGE_SECURITY, "Content-Type": type } });
}
