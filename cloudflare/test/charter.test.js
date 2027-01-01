import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { instantiate } from "../src/wasm.js";
import { cleanups, librarySources, startWorker } from "./harness.js";
import { JSPI } from "./inprocess.js";

const cleanup = cleanups();
let sources;
let state;
before(async () => {
  const person = await startWorker();
  cleanup.add(person.stop);
  sources = await librarySources();
  const taken = await person.put("/api/sources", sources);
  assert.equal(taken.status, 200, await taken.clone().text());
  await person.stop({ keep: true });
  state = person.state;
});
after(cleanup.run);

const narrowed = (charter) => ({
  version: charter.version,
  in_scope: { seen: charter.in_scope, next: charter.in_scope.slice(1) },
  reason: "延長は次の段階で扱う",
});

test("サービスはテーマを取得できるが変更できず、人は変更できる", async () => {
  const service = await startWorker({ state, vars: { MAAT_LOCAL_AS_SERVICE: "1" } });
  cleanup.add(service.stop);
  const shown = await service.json("/api/charter");
  assert.ok(shown.in_scope.length > 1);
  assert.equal(shown.editable, false);
  assert.equal((await service.post("/api/charter/edit", narrowed(shown))).status, 403);
  assert.deepEqual(await service.json("/api/charter"), shown);
  await service.stop({ keep: true });

  const person = await startWorker({ state });
  cleanup.add(person.stop);
  const edited = await person.post("/api/charter/edit", narrowed(shown));
  assert.equal(edited.status, 200, await edited.clone().text());
  const found = await person.json("/api/charter");
  assert.equal(found.editable, true);
  assert.deepEqual(found.reason_required, ["in_scope", "out_of_scope"].filter((field) => found[field].length));
  assert.deepEqual(found.in_scope, shown.in_scope.slice(1));
  const stale = await person.post("/api/charter/edit", { version: shown.version, in_scope: { seen: shown.in_scope, next: [] }, reason: "全て外す" });
  assert.equal(stale.status, 409);
  const unexplained = await person.post("/api/charter/edit", { version: found.version, in_scope: { seen: found.in_scope, next: [] } });
  assert.equal(unexplained.status, 422);
  const exported = await person.json("/api/sources");
  assert.deepEqual(Object.keys(exported).sort(), Object.keys(sources).sort());
  assert.ok(exported["decisions.maat"].startsWith("charter {\n"));
  assert.ok(!exported["decisions.maat"].includes(`in-scope "${shown.in_scope[0]}"`));
});

test("入口の判定は、サービスによるテーマの取得だけを許可する", { skip: !JSPI }, () => {
  const module = new WebAssembly.Module(readFileSync(new URL("../build/maat.wasm", import.meta.url)));
  const status = (method, target, claims) => {
    let found;
    instantiate(module, { respond: (answered) => { found = answered; } })
      .admit(JSON.stringify({ method, target, headers: [], claims: JSON.stringify(claims) }));
    return found;
  };
  const service = { common_name: "local" };
  const person = { email: "local@localhost", sub: "local" };
  assert.equal(status("GET", "/api/charter", service), 204);
  assert.equal(status("POST", "/api/charter/edit", service), 403);
  assert.equal(status("POST", "/api/charter/edit", person), 204);
});
