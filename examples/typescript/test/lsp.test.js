import assert from "node:assert/strict";
import test from "node:test";
import { positionOf, startServer } from "./lsp-client.js";

const library = "model/library.maat";
const editor = "ok/editor.ts";
const positions = "test/fixtures/positions/model.maat";

/** `file:line:start-end` with 0-based UTF-16 positions, relative to the example root. */
function places(locations) {
  return locations
    .map(({ uri, range }) => `${uri.split("/examples/typescript/")[1]}:${range.start.line}:${range.start.character}-${range.end.character}`)
    .sort();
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
});
