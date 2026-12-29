import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const root = path.resolve(import.meta.dirname, "..");
export const tsc = path.join(root, "node_modules/typescript/bin/tsc");

export async function startServer() {
  const server = spawn(process.execPath, [tsc, "--lsp", "--stdio"], { cwd: root, stdio: ["pipe", "pipe", "ignore"] });
  const pending = new Map();
  let buffer = Buffer.alloc(0);
  let nextId = 0;

  const send = (message) => {
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
    server.stdin.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
  };

  const receive = (message) => {
    if (message.method !== undefined && message.id !== undefined) {
      const result = message.method === "workspace/configuration" ? message.params.items.map(() => null) : null;
      send({ id: message.id, result });
    } else if (pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    }
  };

  server.stdout.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const end = buffer.indexOf("\r\n\r\n");
      if (end < 0) return;
      const length = Number(/Content-Length: (\d+)/.exec(buffer.subarray(0, end).toString())[1]);
      if (buffer.length < end + 4 + length) return;
      const body = buffer.subarray(end + 4, end + 4 + length).toString();
      buffer = buffer.subarray(end + 4 + length);
      receive(JSON.parse(body));
    }
  });

  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      send({ id, method, params });
    });
  const notify = (method, params) => send({ method, params });

  await request("initialize", {
    processId: process.pid,
    rootUri: pathToFileURL(root).href,
    workspaceFolders: [{ uri: pathToFileURL(root).href, name: "example" }],
    capabilities: {
      textDocument: {
        hover: { contentFormat: ["markdown", "plaintext"] },
        synchronization: { dynamicRegistration: true },
      },
      workspace: { configuration: true },
    },
    initializationOptions: { runExternalCode: true },
  });
  notify("initialized", {});

  return {
    open(file, languageId) {
      const uri = pathToFileURL(path.join(root, file)).href;
      notify("textDocument/didOpen", {
        textDocument: { uri, languageId, version: 1, text: readFileSync(path.join(root, file), "utf8") },
      });
    },
    at(method, file, position, extra = {}) {
      const uri = pathToFileURL(path.join(root, file)).href;
      return request(method, { textDocument: { uri }, position, ...extra });
    },
    async stop() {
      await request("shutdown");
      notify("exit");
      server.stdin.end();
      const timer = setTimeout(() => server.kill(), 2000);
      await new Promise((resolve) => (server.exitCode === null ? server.once("exit", resolve) : resolve()));
      clearTimeout(timer);
    },
  };
}

/** The position of `needle` inside the first line containing `lineText`, in UTF-16 units. */
export function positionOf(file, lineText, needle, shift = 1) {
  const lines = readFileSync(path.join(root, file), "utf8").split("\n");
  const line = lines.findIndex((text) => text.includes(lineText));
  if (line < 0) throw new Error(`${file} has no line with ${lineText}`);
  return { line, character: lines[line].indexOf(needle, lines[line].indexOf(lineText)) + shift };
}
