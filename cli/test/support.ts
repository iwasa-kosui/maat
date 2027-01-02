import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

export const TOKEN = "eyJmYWtl.eyJmYWtl.c2lnbmF0dXJl";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));

export type Outcome = Readonly<{ code: number; stdout: string; stderr: string }>;
export type Seen = Readonly<{ method: string; path: string; headers: IncomingMessage["headers"]; body: string }>;
export type Handler = (seen: Seen, response: ServerResponse) => boolean | Promise<boolean>;

const json = (response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  response.setHeader("Content-Type", "application/json");
  for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
  response.writeHead(status).end(JSON.stringify(body));
};

export class FakeMaat {
  sources: Record<string, string> = { "decisions.maat": "decision a\n", "plan.maat": "plan a\n" };
  version = 3;
  versioned = true;
  rewrite: (sources: Record<string, string>) => void = () => {};
  intercept: Handler = () => false;
  readonly requests: Seen[] = [];
  readonly #server = createServer((request, response) => void this.#serve(request, response));
  url = "";

  async start() {
    await new Promise<void>((resolve) => this.#server.listen(0, "127.0.0.1", resolve));
    const address = this.#server.address();
    if (address === null || typeof address === "string") throw new Error("no address");
    this.url = `http://127.0.0.1:${address.port}`;
  }

  async stop() {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  sent(method: string) {
    return this.requests.filter((seen) => seen.method === method);
  }

  async #serve(request: IncomingMessage, response: ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const seen = {
      method: request.method ?? "",
      path: request.url ?? "",
      headers: request.headers,
      body: Buffer.concat(chunks).toString(),
    };
    this.requests.push(seen);
    if (await this.intercept(seen, response)) return;
    if (seen.path === "/api/projects" && seen.method === "GET") {
      return json(response, 200, { projects: [{ id: "demo", name: "見本\u001b[31m", createdAt: 0 }] });
    }
    if (seen.path === "/api/projects" && seen.method === "POST") {
      const given = JSON.parse(seen.body);
      return json(response, 201, { project: { id: given.id, name: given.name, createdAt: 0 } });
    }
    if (seen.path === "/p/demo/api/sources" && seen.method === "GET") {
      const headers: Record<string, string> = this.versioned ? { "Maat-Version": String(this.version) } : {};
      return json(response, 200, this.sources, headers);
    }
    if (seen.path === "/p/demo/api/sources" && seen.method === "PUT") {
      if (seen.headers["maat-expected-version"] !== String(this.version)) {
        return json(response, 409, { error: "版が違います", code: "conflict" });
      }
      const given: Record<string, string> = JSON.parse(seen.body);
      for (const [name, text] of Object.entries(given)) this.sources[name] = text;
      this.rewrite(this.sources);
      this.version += 1;
      return json(response, 200, {});
    }
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("該当する内容がありません");
  }
}

export type Sandbox = Readonly<{
  root: string;
  run: (args: readonly string[], env?: Record<string, string>, input?: string) => Promise<Outcome>;
  redirected: (redirection: string, args: readonly string[]) => Promise<Outcome>;
  read: (path: string) => Promise<string>;
  write: (path: string, text: string) => Promise<void>;
  contents: () => Promise<string>;
  remove: () => Promise<void>;
}>;

const FAKE_CLOUDFLARED = `#!/bin/sh
echo "$@" >> "$FAKE_LOG"
if [ "$2" = "token" ]; then printf '%s' "$FAKE_JWT"; exit 0; fi
echo "Successfully fetched: $FAKE_JWT"
echo "https://login.invalid/cdn-cgi/access/cli?aud=1" >&2
echo "token: $FAKE_JWT" >&2
echo "https://login.invalid/?jwt=$FAKE_JWT" >&2
exit 0
`;

export async function sandbox(): Promise<Sandbox> {
  const root = await mkdtemp(join(tmpdir(), "maatctl-test-"));
  const work = join(root, "work");
  const bin = join(root, "bin");
  await mkdir(work);
  await mkdir(bin);
  await writeFile(join(bin, "cloudflared"), FAKE_CLOUDFLARED);
  await chmod(join(bin, "cloudflared"), 0o755);

  const run = (args: readonly string[], env: Record<string, string> = {}, input?: string) =>
    new Promise<Outcome>((resolve) => {
      const base: Record<string, string> = {
        PATH: `${bin}${delimiter}${process.env.PATH}`,
        HOME: root,
        FAKE_LOG: join(root, "cloudflared.log"),
        FAKE_JWT: "",
      };
      for (const [name, value] of Object.entries(env)) base[name] = value;
      const child = execFile(process.execPath, [MAIN, ...args], { cwd: work, env: base }, (error, stdout, stderr) => {
        resolve({ code: error ? Number(error.code) : 0, stdout, stderr });
      });
      if (input !== undefined) child.stdin?.end(input);
    });

  const redirected = async (redirection: string, args: readonly string[]) => {
    const status = join(root, "status");
    const script = `{ "$@"; echo $? >"$STATUS"; } ${redirection}`;
    const env = { PATH: process.env.PATH, HOME: root, STATUS: status };
    const outcome = await new Promise<Readonly<{ stdout: string; stderr: string }>>((resolve) => {
      execFile("/bin/sh", ["-c", script, "sh", process.execPath, MAIN, ...args], { cwd: work, env }, (_error, stdout, stderr) => {
        resolve({ stdout, stderr });
      });
    });
    return { code: Number(await readFile(status, "utf8")), stdout: outcome.stdout, stderr: outcome.stderr };
  };

  const contents = async () => {
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    const files = entries.filter((entry) => entry.isFile());
    const texts = await Promise.all(files.map((entry) => readFile(join(entry.parentPath, entry.name), "utf8")));
    return texts.join("\n");
  };

  return {
    root: work,
    run,
    redirected,
    read: (path) => readFile(join(work, path), "utf8"),
    write: async (path, text) => writeFile(join(work, path), text),
    contents,
    remove: () => rm(root, { recursive: true, force: true }),
  };
}
