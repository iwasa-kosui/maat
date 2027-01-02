import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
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

export function cleanups() {
  const tasks = [];
  return {
    add: (task) => { tasks.push(task); },
    async run() {
      const failures = [];
      for (const task of tasks.splice(0).reverse()) {
        try {
          await task();
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, "後始末に失敗しました");
    },
  };
}

export async function withCleanup(run) {
  const cleanup = cleanups();
  try {
    await run(cleanup);
  } catch (error) {
    await cleanup.run().catch((failure) => { error.cleanupError = failure; });
    throw error;
  }
  await cleanup.run();
}

const remove = (path) => rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

export async function librarySources() {
  const names = ["decisions.maat", "rdra.maat", "plan.maat", "figures.maat"];
  return Object.fromEntries(await Promise.all(names.map(async (name) => [name, await readFile(new URL(name, library), "utf8")])));
}

async function register(origin, id) {
  const response = await fetch(`${origin}/api/projects`, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify({ id, name: id }) });
  if (![201, 403, 409, 503].includes(response.status)) throw new Error(`プロジェクトを作成できません: ${response.status}`);
  await response.body?.cancel();
}

/** 本番と同じ workerd で動かす */
export async function startWorker({ vars = {}, state, project = "library" } = {}) {
  const own = state ?? (await mkdtemp(join(tmpdir(), "maat-worker-")));
  const settings = Object.entries({ MAAT_LOCAL_WITHOUT_ACCESS: "1", MAAT_LITELLM_URL: "", MAAT_LITELLM_MODEL: "", GITHUB_CLIENT_ID: "", MAAT_OWNER_GITHUB_ID: "", ...vars }).flatMap(([name, value]) => ["--var", `${name}:${value}`]);
  const child = spawn("node_modules/.bin/wrangler", ["dev", "--ip", "127.0.0.1", "--port", "0", "--inspector-port", "0", "--persist-to", own, "--show-interactive-dev-session=false", ...settings], {
    cwd: here,
    detached: true,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let log = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => { log += data; });
  let spawnFailure;
  child.once("error", (error) => { spawnFailure = error; });
  const closed = new Promise((resolve) => child.once("close", () => resolve()));
  let base;
  child.on("message", (message) => {
    const { event, port } = JSON.parse(message);
    if (event === "DEV_SERVER_READY") base = `http://127.0.0.1:${port}`;
  });
  const signal = (name) => {
    try {
      process.kill(-child.pid, name);
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  };
  const terminate = async () => {
    if (child.pid === undefined) return;
    signal("SIGTERM");
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, 5_000, true); });
    const stuck = await Promise.race([closed, late]);
    clearTimeout(timer);
    if (stuck) {
      signal("SIGKILL");
      await closed;
    }
  };
  let terminated;
  const halt = () => (terminated ??= terminate());
  const sensitive = [...Object.values(vars), ...Object.entries(process.env).filter(([name]) => /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i.test(name)).map(([, value]) => value)].map(String).filter((value) => value.length >= 4);
  const secrets = [...new Set(sensitive)].sort((a, b) => b.length - a.length);
  const tail = () => secrets.reduce((text, value) => text.replaceAll(value, "(hidden)"), log).slice(-4_000);
  try {
    await until(async () => {
      if (spawnFailure) throw new Error(`wrangler を起動できませんでした: ${spawnFailure.code}`);
      if (child.exitCode !== null || child.signalCode !== null) throw new Error("wrangler が終了しました");
      return base && fetch(base + "/robots.txt").then(() => true, () => false);
    }, 40_000);
    if (project !== null) await register(base, project);
  } catch (error) {
    error.message = `${error.message}\n${tail()}`;
    const cleanup = cleanups();
    if (state === undefined) cleanup.add(() => remove(own));
    cleanup.add(halt);
    await cleanup.run().catch((failure) => { error.cleanupError = failure; });
    throw error;
  }
  const origin = base;
  const scope = project === null ? origin : `${origin}/p/${project}`;
  const post = (path, body, headers = {}) =>
    fetch(scope + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin, ...headers }, body: JSON.stringify(body) });
  return {
    base: scope,
    origin,
    state: own,
    log: () => log,
    get: (path) => fetch(scope + path),
    json: async (path) => (await fetch(scope + path)).json(),
    post,
    put: (path, body, headers = {}) => fetch(scope + path, { method: "PUT", headers: { Origin: origin, ...headers }, body: JSON.stringify(body) }),
    async stop({ keep = false } = {}) {
      await halt();
      if (!keep) await remove(own);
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
