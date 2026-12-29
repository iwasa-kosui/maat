import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { root } from "./lsp-client.js";

const launch = path.join(root, "node_modules/@iwasa-kosui/maat-content-mapper/launch.js");
const frame = (body) => `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;

test("broken input is answered with JSON-RPC errors", () => {
  const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: { positionEncodings: ["utf-16"] } };
  const input = [
    "garbage\r\n\r\n",
    frame("{"),
    frame(`[${"[".repeat(100000)}`),
    frame(JSON.stringify(initialize)),
    "Content-Length: 99999999999999999999\r\n\r\n{}",
  ].join("");
  const result = spawnSync(process.execPath, [launch], { input, encoding: "utf8", timeout: 10000 });
  const replies = result.stdout
    .split(/Content-Length: \d+\r\n\r\n/)
    .filter(Boolean)
    .map((body) => JSON.parse(body));

  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(
    replies.map((reply) => reply.error?.code ?? reply.result.positionEncoding),
    [-32700, -32700, -32700, "utf-16", -32600],
  );
});

test("a message cut off by the end of input is answered", () => {
  const result = spawnSync(process.execPath, [launch], { input: "Content-Length: 10\r\n\r\n{", encoding: "utf8", timeout: 10000 });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /-32700/);
});
