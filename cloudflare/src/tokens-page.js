export const TOKENS_PAGE = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>アクセストークン - maat</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="/assets/home.css">
<script type="module" src="/assets/tokens.js"></script>
<script type="module" src="/assets/account.js"></script>
</head>
<body>
<header class="top">maat<div class="account" id="account" hidden></div></header>
<main>
  <div><a class="quiet" href="/">プロジェクト一覧に戻る</a></div>
  <h1>アクセストークン</h1>
  <p class="note">maatctl と MCP クライアントが maat に接続するときに使います。</p>
  <p class="alert" id="alert" role="alert" hidden></p>
  <p class="sheet empty" id="signed-out" hidden>アクセストークンを管理するには、ログインしてください。</p>
  <p class="sheet empty" id="unconfigured" hidden>GitHub でのログインが設定されていないため、アクセストークンは利用できません。</p>
  <section class="tray" id="issued" aria-labelledby="issued-title" hidden>
    <h2 id="issued-title">発行したトークン</h2>
    <div class="sheet secret">
      <p>このトークンは今だけ表示します。</p>
      <input id="value" readonly autocomplete="off" spellcheck="false" aria-label="アクセストークン">
      <button type="button" class="button" id="copy">コピー</button>
      <button type="button" class="quiet" id="dismiss">閉じる</button>
      <p class="note" id="copied" role="status"></p>
    </div>
  </section>
  <section class="tray" id="tokens" aria-labelledby="list-title" hidden>
    <h2 id="list-title" tabindex="-1">有効なトークン</h2>
    <p class="sheet empty" id="empty" hidden>有効なトークンはありません</p>
    <ul class="sheet list" id="list" hidden></ul>
  </section>
  <section class="tray" id="issuing" aria-labelledby="issue-title" hidden>
    <h2 id="issue-title">トークンを発行</h2>
    <form class="sheet" id="issue">
      <label>名称<input id="label" autocomplete="off"></label>
      <label>種類<select id="kind" aria-describedby="kind-note"><option value="person">本人用</option><option value="agent">エージェント用</option></select></label>
      <p class="note" id="kind-note"></p>
      <label id="target-field" hidden>対象のプロジェクト<select id="target"></select></label>
      <p class="note" id="no-target" hidden>所属しているプロジェクトがないため、エージェント用のトークンは発行できません。</p>
      <label>期限（日数）<input id="days" type="number" inputmode="numeric" min="1"></label>
      <div><button type="submit" class="button" id="submit">発行</button></div>
    </form>
  </section>
</main>
</body>
</html>
`;

export const TOKENS_SCRIPT = `const $ = (id) => document.getElementById(id);
const dated = new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium" });
const KINDS = { person: "本人用", agent: "エージェント用" };
const NOTES = {
  person: "利用者本人として操作します。",
  agent: "対象の1つのプロジェクトで、閲覧と MCP の接続と Software Factory の作業を実行します。決定の確定と対話と取り込みは実行できません。",
};
let targets = [];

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

function element(tag, properties, ...children) {
  const made = Object.assign(document.createElement(tag), properties);
  made.append(...children);
  return made;
}

function choose() {
  const agent = $("kind").value === "agent";
  $("kind-note").textContent = NOTES[agent ? "agent" : "person"];
  $("target-field").hidden = !agent || !targets.length;
  $("no-target").hidden = !agent || targets.length > 0;
}

function row(token) {
  const target = targets.find((project) => project.id === token.project);
  const about = [
    KINDS[token.kind],
    token.kind === "agent" ? "対象: " + (target ? target.name : token.project) : "",
    "期限: " + dated.format(token.expiresAt),
    "最終使用日: " + (token.usedOn ? token.usedOn.replaceAll("-", "/") : "未使用"),
  ].filter(Boolean).join("・");
  const entry = element("div", { className: "entry" }, element("b", { textContent: token.label }), element("small", { textContent: about }));
  const revoke = element("button", { type: "button", className: "quiet", textContent: "失効" });
  const question = element("p", { textContent: "「" + token.label + "」を失効させますか。このトークンを使う接続は、次の要求から拒否されます。" });
  const confirm = element("button", { type: "button", className: "button", textContent: "失効させる" });
  const cancel = element("button", { type: "button", className: "quiet", textContent: "キャンセル" });
  const asking = element("div", { className: "confirm", hidden: true }, question, confirm, cancel);
  revoke.setAttribute("aria-label", "「" + token.label + "」を失効");

  function ask(on) {
    entry.hidden = on;
    revoke.hidden = on;
    asking.hidden = !on;
    (on ? cancel : revoke).focus();
  }

  revoke.addEventListener("click", () => ask(true));
  cancel.addEventListener("click", () => ask(false));
  asking.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || confirm.disabled) return;
    event.preventDefault();
    ask(false);
  });
  confirm.addEventListener("click", async () => {
    if (confirm.disabled) return;
    confirm.disabled = true;
    cancel.disabled = true;
    show("");
    try {
      await request("/api/tokens/" + token.id, { method: "DELETE" });
      await load();
      $("list-title").focus();
    } catch (error) {
      show(error.message);
      confirm.disabled = false;
      cancel.disabled = false;
    }
  });
  return element("li", {}, entry, revoke, asking);
}

async function load() {
  const found = await request("/api/tokens");
  const selected = $("target").value;
  targets = found.projects;
  $("target").replaceChildren(...targets.map((project) => element("option", { value: project.id, textContent: project.name + "（" + project.id + "）" })));
  if (targets.some((project) => project.id === selected)) $("target").value = selected;
  $("days").max = String(found.maxDays);
  if (!$("days").value) $("days").value = String(found.defaultDays);
  $("list").replaceChildren(...found.tokens.map(row));
  $("list").hidden = !found.tokens.length;
  $("empty").hidden = found.tokens.length > 0;
  choose();
}

function dismiss() {
  $("value").value = "";
  $("copied").textContent = "";
  $("issued").hidden = true;
}

function reveal(value) {
  $("value").value = value;
  $("copied").textContent = "";
  $("issued").hidden = false;
  $("value").focus();
  $("value").select();
}

$("kind").addEventListener("change", choose);
$("dismiss").addEventListener("click", dismiss);
$("copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("value").value);
    $("copied").textContent = "コピーしました";
  } catch {
    $("copied").textContent = "コピーできませんでした。値を選択してコピーしてください。";
  }
});
addEventListener("pagehide", dismiss);

$("issue").addEventListener("submit", async (event) => {
  event.preventDefault();
  if ($("submit").disabled) return;
  $("submit").disabled = true;
  show("");
  const kind = $("kind").value;
  const body = { label: $("label").value, kind, days: Number($("days").value) };
  if (kind === "agent") body.project = $("target").value;
  try {
    const issued = await request("/api/tokens", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    $("label").value = "";
    reveal(issued.value);
    await load();
  } catch (error) {
    show(error.message);
  }
  $("submit").disabled = false;
});

async function start() {
  const session = await request("/api/session");
  if (!session.configured) {
    $("unconfigured").hidden = false;
    return;
  }
  if (session.status !== "signed_in") {
    $("signed-out").hidden = false;
    return;
  }
  await load();
  $("tokens").hidden = false;
  $("issuing").hidden = false;
}

start().catch((error) => show(error.message));
`;
