import assert from "node:assert/strict";
import test from "node:test";
import { positionOf, startServer } from "./lsp-client.js";

const library = "model/library.maat";
const editor = "ok/editor.ts";
const positions = "test/fixtures/positions/model.maat";
const causes = "test/fixtures/causes/model.maat";
const documented = "test/fixtures/doc/model.maat";
const prerequisites = "test/fixtures/references/model.maat";
const plan = "model/plan.maat";

/** `file:line:start-end` with 0-based UTF-16 positions, relative to the example root. */
function places(locations) {
  return locations
    .map(({ uri, range }) => `${uri.split("/examples/typescript/")[1]}:${range.start.line}:${range.start.character}-${range.end.character}`)
    .sort();
}

function rendered(markdown) {
  return markdown
    .split(/(`[^`\n]*`)/)
    .map((part, index) => (index % 2 === 1 ? part : part.replace(/\\([!-/:-@[-`{-~])/g, "$1")))
    .join("");
}

function edits(workspaceEdit) {
  return places(Object.entries(workspaceEdit.changes).flatMap(([uri, list]) => list.map(({ range }) => ({ uri, range }))));
}

test("language server", { timeout: 60000 }, async (t) => {
  const server = await startServer();
  t.after(() => server.stop());
  server.open(editor, "typescript");
  server.open(library, "maat");
  server.open(positions, "maat");
  server.open(causes, "maat");
  server.open(documented, "maat");
  server.open(plan, "maat");
  server.open(prerequisites, "maat");

  await t.test("definition from TypeScript", async () => {
    const found = await server.at("textDocument/definition", editor, positionOf(editor, "type Extend", '"extend-online'));
    assert.deepEqual(places(found), [`${library}:1:12-25`]);
  });

  await t.test("definition inside .maat", async () => {
    const found = await server.at("textDocument/definition", library, positionOf(library, "adopt reject", "reject"));
    assert.deepEqual(places(found), [`${library}:8:9-15`]);
  });

  await t.test("definition after Japanese text and an emoji on the same line", async () => {
    const found = await server.at("textDocument/definition", positions, positionOf(positions, "supports o-one", "o-one"));
    assert.deepEqual(places(found), [`${positions}:1:49-54`]);
    assert.equal(positionOf(positions, "option o-one", "o-one", 0).character, 49);
  });

  await t.test("hover shows the display name", async () => {
    const hover = await server.at("textDocument/hover", editor, positionOf(editor, "type Reject", '"reject'));
    assert.match(hover.contents.value, /認めない/);
  });

  await t.test("completion lists identifiers", async () => {
    const found = await server.at("textDocument/completion", editor, positionOf(editor, "const completed", '"extend-online'));
    assert.deepEqual(found.items.map((item) => item.label), ["extend-online"]);
  });

  await t.test("references and rename cover definition and uses", async () => {
    const position = positionOf(library, 'requirement extend-online "', "extend-online");
    const expected = [`${editor}:8:32-45`, `${library}:1:12-25`, `${library}:6:14-27`];
    const references = await server.at("textDocument/references", library, position, { context: { includeDeclaration: true } });
    const renamed = await server.at("textDocument/rename", library, position, { newName: "extend-web" });
    for (const found of [places(references), edits(renamed)]) {
      assert.deepEqual(found.filter((place) => place.startsWith(library) || place.startsWith(`${editor}:8:`)), expected.toSorted());
    }
  });

  for (const [kind, id, definition] of [
    ["requirement", "r-one", 'requirement r-one "'],
    ["assumption", "a-one", "assumption a-one"],
    ["evidence", "e-one", "evidence e-one"],
    ["question", "q-source", "question q-source"],
    ["option", "o-seven", "option o-seven"],
  ]) {
    await t.test(`a changed ${kind} in a cause follows its definition`, async () => {
      const cause = positionOf(causes, `cause changed ${kind} ${id}`, id);
      const defined = positionOf(causes, definition, id, 0);
      const found = await server.at("textDocument/definition", causes, cause);
      assert.deepEqual(places(found), [`${causes}:${defined.line}:${defined.character}-${defined.character + id.length}`]);

      const position = positionOf(causes, definition, id);
      const references = await server.at("textDocument/references", causes, position, { context: { includeDeclaration: true } });
      const renamed = await server.at("textDocument/rename", causes, position, { newName: `${id}-next` });
      const used = `${causes}:${cause.line}:${cause.character - 1}-${cause.character - 1 + id.length}`;
      for (const list of [places(references), edits(renamed)]) assert.ok(list.includes(used), `${used} is not in ${list}`);
    });
  }

  await t.test("a predecessor in the plan follows its definition", async () => {
    const definition = positionOf(plan, 'task define-limit "', "define-limit", 0);
    const use = positionOf(plan, "after define-limit", "define-limit", 0);
    const found = await server.at("textDocument/definition", plan, positionOf(plan, "after define-limit", "define-limit"));
    assert.deepEqual(places(found), [`${plan}:${definition.line}:${definition.character}-${definition.character + 12}`]);

    const position = positionOf(plan, 'task define-limit "', "define-limit");
    const renamed = await server.at("textDocument/rename", plan, position, { newName: "set-limit" });
    const used = `${plan}:${use.line}:${use.character}-${use.character + 12}`;
    assert.ok(edits(renamed).includes(used), `${used} is not in ${edits(renamed)}`);
  });

  await t.test("a prerequisite question follows its definition", async () => {
    const use = positionOf(prerequisites, "depends-on q-assessed", "q-assessed", 0);
    const position = positionOf(prerequisites, "question q-assessed", "q-assessed");
    const renamed = await server.at("textDocument/rename", prerequisites, position, { newName: "q-rated" });
    const used = `${prerequisites}:${use.line}:${use.character}-${use.character + "q-assessed".length}`;
    assert.ok(edits(renamed).includes(used), `${used} is not in ${edits(renamed)}`);
  });

  await t.test("an assessed criterion follows its definition", async () => {
    const definition = 'criterion fairness "';
    const uses = ['assess fairness "予約者の待ち時間は', 'assess fairness "予約者の待ち時間が'].map((line) => {
      const { line: row, character } = positionOf(library, line, "fairness", 0);
      return `${library}:${row}:${character}-${character + "fairness".length}`;
    });
    const defined = positionOf(library, definition, "fairness", 0);
    const found = await server.at("textDocument/definition", library, positionOf(library, 'assess fairness "', "fairness"));
    assert.deepEqual(places(found), [`${library}:${defined.line}:${defined.character}-${defined.character + "fairness".length}`]);

    const position = positionOf(library, definition, "fairness");
    const references = await server.at("textDocument/references", library, position, { context: { includeDeclaration: true } });
    const renamed = await server.at("textDocument/rename", library, position, { newName: "waiting" });
    for (const list of [places(references), edits(renamed)]) {
      for (const used of uses) assert.ok(list.includes(used), `${used} is not in ${list}`);
    }
  });

  await t.test("a removed requirement in a cause is not renamed", async () => {
    const found = await server.at("textDocument/definition", causes, positionOf(causes, "cause removed", "r-gone"));
    assert.deepEqual(places(found ?? []), []);
  });

  for (const [id, table, text] of [
    ["r-middle", "requirement r-middle", "旧仕様 @deprecated を廃止したい"],
    ["r-inline", "requirement r-inline", "{@link r-middle} と a@example.com と \\@x を書く"],
    ["r-code", "requirement r-code", "`@types/node` と `a @see b` を使い @param を避ける"],
    ["r-margin", "requirement r-margin", "* @internal ` @public"],
    ["q-one", "question q-one", "問い　@remarks の扱い"],
    ["o-one", "option o-one", "案 @default"],
    ["q-one", "decision q-one", "@todo は後日 @author が対応"],
  ]) {
    await t.test(`hover keeps every @ as text: ${table}`, async () => {
      const hover = await server.at("textDocument/hover", documented, positionOf(documented, table, id));
      const shown = rendered(hover.contents.value);
      assert.ok(shown.includes(text), JSON.stringify(hover.contents.value));
      assert.doesNotMatch(shown, /\*@\w+\*/);
    });
  }
});
