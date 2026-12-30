import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMaat } from "../src/maat.js";

const read = (path) => readFileSync(new URL(path, import.meta.url));
const module = new WebAssembly.Module(read("../build/maat.wasm"));
const example = (name) => read(`../../examples/library/${name}.maat`).toString();
const sources = {
  decisions: example("decisions"),
  rdra: example("rdra"),
  plan: example("plan"),
  figures: example("figures"),
};
const today = "2026-12-30";

test("wasm は外部の関数を必要としない", () => {
  assert.deepEqual(WebAssembly.Module.imports(module), []);
});

test("図書館の例から SVG を生成する", () => {
  const { outcome, body } = createMaat(module).view({ sources, kind: "system-context", today });
  assert.equal(outcome, "drawing");
  assert.match(body, /^<svg [\s\S]*窓口担当[\s\S]*<\/svg>$/);
});

test("誤った指定と読み取れない内容を区別する", () => {
  const maat = createMaat(module);
  assert.equal(maat.view({ sources, kind: "nothing", today }).outcome, "bad-request");
  assert.equal(maat.view({ sources, kind: "decision-tree", id: "missing", today }).outcome, "empty");
  assert.equal(maat.view({ sources: { ...sources, rdra: "}" }, kind: "roadmap", today }).outcome, "bad-source");
});

test("最初の領域に収まらない図も、同じ内容で返す", () => {
  const asked = { sources, kind: "roadmap", today };
  const expected = createMaat(module).view(asked);
  assert.equal(expected.outcome, "drawing");
  assert.deepEqual(createMaat(module, { capacity: 16 }).view(asked), expected);
});

test("同じインスタンスで繰り返してもメモリが増え続けない", () => {
  let memory;
  const Original = WebAssembly.Instance;
  WebAssembly.Instance = function (...args) {
    const made = new Original(...args);
    memory = made.exports.memory;
    return made;
  };
  try {
    const maat = createMaat(module);
    const draw = (times) => { for (let i = 0; i < times; i++) maat.view({ sources, kind: "roadmap", today }); };
    draw(20);
    const before = memory.buffer.byteLength;
    draw(200);
    assert.equal(memory.buffer.byteLength, before);
  } finally {
    WebAssembly.Instance = Original;
  }
});
