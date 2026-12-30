import module from "../build/maat.wasm";
import decisions from "../../examples/library/decisions.maat";
import figures from "../../examples/library/figures.maat";
import plan from "../../examples/library/plan.maat";
import rdra from "../../examples/library/rdra.maat";
import { createMaat } from "./maat.js";

const maat = createMaat(module);
const sources = { decisions, rdra, plan, figures };

const STATUS = { drawing: 200, listing: 200, empty: 404, "bad-request": 400, "bad-source": 500 };

const SAMPLES = [
  ["システムコンテキスト", "view=system-context"],
  ["ロードマップ", "view=roadmap"],
  ["情報モデル", "view=information-model"],
  ["業務フロー: 貸出を延長する", "view=business-flow&id=extension-flow"],
  ["決定の木: 予約が入っている本の延長", "view=decision-tree&id=reservation-extension"],
  ["比較表: 予約が入っている本の延長", "view=option-comparison&id=reservation-extension"],
  ["影響範囲: 貸出を延長する", "view=impact&id=extend-loan"],
];

const HEADERS = {
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

const reply = (body, status, type) =>
  new Response(body, { status, headers: { ...HEADERS, "Content-Type": `${type}; charset=utf-8` } });

const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date());

const page = () => `<!doctype html>
<html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>maat</title>
<h1>maat（wasm の検証）</h1>
<ul>${SAMPLES.map(([title, query]) => `<li><a href="/api/view?${query.replaceAll("&", "&amp;")}">${title}</a></li>`).join("")}</ul>
</html>`;

export default {
  fetch(request) {
    const url = new URL(request.url);
    if (request.method !== "GET") return reply("GET だけを受け付けます", 405, "text/plain");
    if (url.pathname === "/") return reply(page(), 200, "text/html");
    if (url.pathname !== "/api/view") return reply("ページがありません", 404, "text/plain");
    const { outcome, body } = maat.view({
      sources,
      kind: url.searchParams.get("view") ?? "",
      id: url.searchParams.get("id") ?? "",
      today: today(),
    });
    return reply(body, STATUS[outcome], outcome === "drawing" ? "image/svg+xml" : "text/plain");
  },
};
