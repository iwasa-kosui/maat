import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const project = fileURLToPath(new URL("..", import.meta.url));

const FIXTURES = {
  "src/domain/primitive.ts": "export type A = Readonly<{ name: string; list: readonly number[] }>;\nexport const f = (): boolean => true;\nexport type W = Brand<{ n: string }, 'W'>;\nexport const g = (x: String) => x;\n",
  "src/domain/allowed.ts": "import type { Brand } from './brand.ts';\nexport type Id = Brand<string, 'Id'>;\nexport const names = ['a'] as const;\nexport type Name = (typeof names)[number];\n",
  "src/domain/imports.ts": "import { readFile } from 'node:fs';\nimport x from '../adapter/http.ts';\nexport const load = () => import('node:path');\nexport const now = () => Date.now();\nexport { readFile, x };\n",
  "src/adapter/spawning.ts": "import { spawn } from 'node:child_process';\nimport { fork } from 'child_process';\nexport { spawn, fork };\n",
  "src/adapter/child.ts": "import { spawn } from 'node:child_process';\nexport { spawn };\n",
  "src/usecase/forge.ts": "const a: any = {};\nexport const b = a as Manifest;\nexport const c = (s: object) => ({ ...s, version: 1 });\nexport const d = (s: object) => Object.assign({}, s);\nexport const e = (s: unknown): s is Manifest => true;\n",
};

let root: string;
let found: string[];

before(async () => {
  root = await mkdtemp(join(tmpdir(), "maatctl-lint-"));
  await cp(join(project, ".oxlintrc.json"), join(root, ".oxlintrc.json"));
  await cp(join(project, "lint"), join(root, "lint"), { recursive: true });
  await writeFile(join(root, "package.json"), '{"type":"module"}');
  for (const [path, text] of Object.entries(FIXTURES)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  const output = await new Promise<string>((resolve) => {
    const oxlint = join(project, "node_modules", "oxlint", "bin", "oxlint");
    execFile(process.execPath, [oxlint, "--format=json", "src"], { cwd: root }, (_error, stdout) => resolve(stdout));
  });
  const report: { diagnostics: { code: string; filename: string; severity: string }[] } = JSON.parse(output);
  found = report.diagnostics.map((item) => `${item.filename} ${item.code} ${item.severity}`);
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

const count = (file: string, rule: string) => found.filter((item) => item === `${file} ${rule} error`).length;

describe("lint の規則", () => {
  it("domain のプリミティブ型注釈を検出する", () => {
    assert.equal(count("src/domain/primitive.ts", "maat(no-primitive-type)"), 5);
  });

  it("Branded Type の定義と添字型は検出しない", () => {
    assert.deepEqual(found.filter((item) => item.startsWith("src/domain/allowed.ts")), []);
  });

  it("domain の外への依存と時刻の取得を検出する", () => {
    assert.equal(count("src/domain/imports.ts", "eslint(no-restricted-imports)"), 3);
    assert.equal(count("src/domain/imports.ts", "maat(no-dynamic-import)"), 1);
    assert.equal(count("src/domain/imports.ts", "eslint(no-restricted-globals)"), 1);
  });

  it("adapter/child.ts の外での子プロセスの直接の起動を検出する", () => {
    assert.equal(count("src/adapter/spawning.ts", "eslint(no-restricted-imports)"), 2);
    assert.deepEqual(found.filter((item) => item.startsWith("src/adapter/child.ts")), []);
  });

  it("domain の外の any と型アサーションと状態の複製を検出する", () => {
    assert.equal(count("src/usecase/forge.ts", "typescript(no-explicit-any)"), 1);
    assert.equal(count("src/usecase/forge.ts", "maat(no-type-assertion)"), 2);
    assert.equal(count("src/usecase/forge.ts", "maat(no-object-spread)"), 2);
  });
});
