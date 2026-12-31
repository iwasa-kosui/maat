import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL("..", import.meta.url));
const library = new URL("../../examples/library/", import.meta.url);

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(check, limit = 15_000) {
  const end = Date.now() + limit;
  for (;;) {
    const found = await check();
    if (found) return found;
    if (Date.now() > end) throw new Error("時間内に条件を満たしませんでした");
    await wait(50);
  }
}

const freePort = () => new Promise((resolve) => {
  const probe = net.createServer().listen(0, "127.0.0.1", () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

export async function librarySources() {
  const names = ["decisions.maat", "rdra.maat", "plan.maat", "figures.maat"];
  return Object.fromEntries(await Promise.all(names.map(async (name) => [name, await readFile(new URL(name, library), "utf8")])));
}

/** 本番と同じ workerd で動かす */
export async function startWorker({ vars = {}, state } = {}) {
  const own = state ?? (await mkdtemp(join(tmpdir(), "maat-worker-")));
  const port = await freePort();
  const settings = Object.entries({ MAAT_LOCAL_WITHOUT_ACCESS: "1", ...vars }).flatMap(([name, value]) => ["--var", `${name}:${value}`]);
  const child = spawn("node_modules/.bin/wrangler", ["dev", "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", String(await freePort()), "--persist-to", own, "--show-interactive-dev-session=false", ...settings], {
    cwd: here,
    detached: true,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => { log += data; });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const base = `http://127.0.0.1:${port}`;
  try {
    await until(async () => {
      if (child.exitCode !== null) throw new Error("wrangler が終了しました");
      return fetch(base + "/robots.txt").then(() => true, () => false);
    }, 40_000);
  } catch (error) {
    throw new Error(`${error.message}\n${log}`);
  }
  const post = (path, body, headers = {}) =>
    fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: base, ...headers }, body: JSON.stringify(body) });
  return {
    base,
    state: own,
    log: () => log,
    get: (path) => fetch(base + path),
    json: async (path) => (await fetch(base + path)).json(),
    post,
    put: (path, body, headers = {}) => fetch(base + path, { method: "PUT", headers: { Origin: base, ...headers }, body: JSON.stringify(body) }),
    async stop({ keep = false } = {}) {
      process.kill(-child.pid, "SIGTERM");
      await exited;
      if (!keep) await rm(own, { recursive: true, force: true });
    },
  };
}

export async function listen(worker) {
  const abort = new AbortController();
  const response = await fetch(worker.base + "/api/events", { signal: abort.signal });
  const events = [];
  let rest = "";
  (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of response.body) {
      rest += decoder.decode(chunk, { stream: true });
      const frames = rest.split("\n\n");
      rest = frames.pop();
      for (const frame of frames) {
        const event = /^event: (.*)$/m.exec(frame)?.[1];
        if (event) events.push({ event, data: JSON.parse(/^data: (.*)$/m.exec(frame)[1]) });
      }
    }
  })().catch(() => {});
  return { response, events, close: () => abort.abort() };
}

/** OpenAI 互換の応答を台本どおりに返す。台本の関数には、受け取った要求と書き込み先を渡す */
export async function startModel(script) {
  const requests = [];
  const server = http.createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const asked = { url: request.url, headers: request.headers, body: JSON.parse(body) };
    requests.push(asked);
    const act = script[requests.length - 1];
    if (!act) return response.writeHead(500).end("no script");
    const open = () => response.headersSent || response.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = (value) => { open(); response.write(`data: ${JSON.stringify(value)}\n\n`); };
    await act({
      asked,
      response,
      text: (content) => send({ choices: [{ index: 0, delta: { content } }] }),
      call: (index, name, args) => send({ choices: [{ index: 0, delta: { tool_calls: [{ index, id: `c${requests.length}_${index}`, function: { name, arguments: JSON.stringify(args) } }] } }] }),
      finish: (reason) => {
        send({ choices: [{ index: 0, delta: {}, finish_reason: reason }] });
        response.end("data: [DONE]\n\n");
      },
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    stop: () => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); },
  };
}
