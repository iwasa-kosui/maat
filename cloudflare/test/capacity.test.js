import assert from "node:assert/strict";
import { test } from "node:test";
import { librarySources } from "./harness.js";
import { JSPI, openWorkshop } from "./inprocess.js";

function padded(source, bytes) {
  const line = `# ${"予約と受け取り📚".repeat(10)}a\n`;
  return source + line.repeat(Math.ceil((bytes - Buffer.byteLength(source)) / Buffer.byteLength(line)));
}

async function takenIn(sources) {
  const { request } = await openWorkshop();
  const taken = await request("PUT", "/api/sources", sources);
  assert.equal(taken.status, 200, await taken.clone().text());
  const found = await (await request("GET", "/api/sources")).json();
  for (const [name, body] of Object.entries(sources)) assert.ok(found[name] === body, `${name} の内容が一致しません`);
  assert.equal((await request("GET", "/api/workspace")).status, 200);
}

test("1行の上限を超える 2.5MB の1ファイルを取り込んで読み戻せる", { skip: !JSPI }, async () => {
  const rdra = padded('method rdra\n\nactor member "会員"\n', 2_500_000);
  await takenIn({ "rdra.maat": rdra });
});

test("履歴の1行が上限を超える 700KB の4ファイルを取り込んで読み戻せる", { skip: !JSPI }, async () => {
  const library = await librarySources();
  await takenIn(Object.fromEntries(Object.entries(library).map(([name, body]) => [name, padded(body, 700_000)])));
});

test("保存できる容量を超えた取り込みは、理由を返して何も変えない", { skip: !JSPI }, async () => {
  const { storage, request } = await openWorkshop();
  assert.equal((await request("PUT", "/api/sources", { "rdra.maat": 'method rdra\n\nactor member "会員"\n' })).status, 200);
  const before = await (await request("GET", "/api/sources")).json();
  const { page_count } = storage.db.prepare("PRAGMA page_count").get();
  storage.db.exec(`PRAGMA max_page_count = ${page_count + 20}`);
  const comments = `# ${"あ".repeat(100)}\n`.repeat(1000);

  const refused = await request("PUT", "/api/sources", { "rdra.maat": `method rdra\n\n${comments}actor guest "来館者"\n` });
  assert.equal(refused.status, 507);
  assert.deepEqual(await refused.json(), { error: "保存できる容量の上限を超えたため、保存できません", code: "storage-full" });
  assert.deepEqual(await (await request("GET", "/api/sources")).json(), before);
});
