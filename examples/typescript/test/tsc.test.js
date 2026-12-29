import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
  return { status: result.status, errors };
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
      "test/fixtures/references/model.maat:3:15 TS2339",
      "test/fixtures/references/model.maat:7:9 TS2339",
    ],
  ],
  ["test/fixtures/positions", ["test/fixtures/positions/model.maat:5:36 TS2339"]],
];

for (const [project, expected] of cases) {
  test(`tsc: ${project}`, () => {
    const { status, errors } = check(project);
    assert.deepEqual(errors, expected);
    assert.equal(status === 0, expected.length === 0);
  });
}
