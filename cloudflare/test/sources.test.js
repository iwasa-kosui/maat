import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { cleanups, librarySources, startWorker } from "./harness.js";

const cleanup = cleanups();
let worker;
before(async () => {
  worker = await startWorker();
  cleanup.add(worker.stop);
});
after(cleanup.run);

function padded(source, bytes) {
  const line = `# ${"予約と受け取り📚".repeat(10)}a\n`;
  const count = Math.ceil((bytes - Buffer.byteLength(source)) / Buffer.byteLength(line));
  return source + line.repeat(count);
}

async function takenIn(sources) {
  const taken = await worker.put("/api/sources", sources);
  assert.equal(taken.status, 200, await taken.clone().text());
  const found = await worker.json("/api/sources");
  for (const [name, body] of Object.entries(sources)) assert.ok(found[name] === body, `${name} の内容が一致しません`);
  assert.equal((await worker.get("/api/workspace")).status, 200);
}

test("2.5MB の1ファイルを取り込んで読み戻せる", async () => {
  const rdra = padded('method rdra\n\nactor member "会員"\n', 2_500_000);
  assert.ok(Buffer.byteLength(rdra) >= 2_500_000);
  await takenIn({ "rdra.maat": rdra });
});

test("700KB の4ファイルを取り込んで読み戻せ、再起動しても残る", async () => {
  const library = await librarySources();
  const sources = Object.fromEntries(Object.entries(library).map(([name, body]) => [name, padded(body, 700_000)]));
  await takenIn(sources);
  const saved = await worker.json("/api/sources");
  await worker.stop({ keep: true });
  worker = await startWorker({ state: worker.state });
  cleanup.add(worker.stop);
  assert.deepEqual(await worker.json("/api/sources"), saved);
  assert.equal((await worker.get("/api/workspace")).status, 200);
});
