import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { root, tsc } from "./lsp-client.js";

function check(project) {
  const result = spawnSync(process.execPath, [tsc, "-p", project, "--runExternalCode", "--pretty", "false"], {
    cwd: root,
    encoding: "utf8",
    timeout: 30000,
  });
  const errors = [...result.stdout.matchAll(/^(\S+)\((\d+),(\d+)\): error (\w+):/gm)]
    .map(([, file, line, column, code]) => `${file}:${line}:${column} ${code}`)
    .sort();
  return { status: result.status, errors, output: result.stdout };
}

function marked(file, code) {
  return readFileSync(path.join(root, file), "utf8")
    .split("\n")
    .flatMap((text, line) => {
      const found = /^(.+)# dup: (\S+)$/.exec(text);
      return found ? [`${file}:${line + 1}:${found[1].lastIndexOf(found[2]) + 1} ${code}`] : [];
    });
}

const cases = [
  ["ok", []],
  ["unknown-identifier", ["unknown-identifier/index.ts:3:45 TS2339"]],
  ["mixed-kinds", ["mixed-kinds/index.ts:3:14 TS2322", "mixed-kinds/index.ts:6:14 TS2741"]],
  ["syntax-error", ["syntax-error/broken.maat:1:47 maat1004"]],
  [
    "test/fixtures/references",
    [
      "test/fixtures/references/model.maat:11:10 TS2339",
      "test/fixtures/references/model.maat:16:29 TS2339",
      "test/fixtures/references/model.maat:21:14 TS2339",
      "test/fixtures/references/model.maat:3:15 TS2339",
      "test/fixtures/references/model.maat:7:9 TS2339",
    ],
  ],
  ["test/fixtures/positions", ["test/fixtures/positions/model.maat:5:36 TS2339"]],
  ["test/fixtures/causes", []],
  ["test/fixtures/undefined-causes", []],
  ["test/fixtures/removed-adopted", []],
  ["test/fixtures/assessed-order", []],
  [
    "test/fixtures/duplicates",
    ["model.maat", "plan.maat", "rdra.maat"].flatMap((name) => marked(`test/fixtures/duplicates/${name}`, "TS2344")).sort(),
  ],
  [
    "test/fixtures/plan-references",
    [
      "test/fixtures/plan-references/plan.maat:11:8 TS2339",
      "test/fixtures/plan-references/plan.maat:12:13 TS2339",
      "test/fixtures/plan-references/plan.maat:13:9 TS2339",
      "test/fixtures/plan-references/plan.maat:4:9 TS2339",
      "test/fixtures/plan-references/plan.maat:6:13 TS2339",
    ],
  ],
  ["test/fixtures/constraints", ["test/fixtures/constraints/index.ts:9:14 TS2322", "test/fixtures/constraints/model.maat:23:15 TS2339"]],
  [
    "test/fixtures/undefined-constraints",
    [
      "test/fixtures/undefined-constraints/model.maat:6:14 TS2339",
      "test/fixtures/undefined-constraints/model.maat:7:10 TS2339",
      "test/fixtures/undefined-constraints/model.maat:9:15 TS2339",
    ],
  ],
  ["test/fixtures/unused", ["test/fixtures/unused/index.ts:6:7 TS6133"]],
];

for (const [project, expected] of cases) {
  test(`tsc: ${project}`, () => {
    const { status, errors } = check(project);
    assert.deepEqual(errors, expected);
    assert.equal(status === 0, expected.length === 0);
  });
}

test("tsc names the repeated text", () => {
  const { output } = check("test/fixtures/duplicates");
  for (const text of ['"r-one"', '"返却期限"', '"create"']) {
    assert.ok(output.includes(`Type '${text}' does not satisfy the constraint '重複しています'.`), output);
  }
});
