import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";

export const JSPI = typeof WebAssembly.Suspending === "function";

export const ROW_BYTES = 2_000_000;

let hooks;

const RUNTIME = "data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }";

export function openStorage(db = new DatabaseSync(":memory:")) {
  let depth = 0;
  const sql = {
    exec(query, ...params) {
      const size = params.reduce((total, value) => total + (typeof value === "string" ? Buffer.byteLength(value) : 8), 0);
      if (size > ROW_BYTES) throw new Error("string or blob too big: SQLITE_TOOBIG");
      const rows = db.prepare(query).all(...params);
      return { toArray: () => rows };
    },
  };
  const transactionSync = (run) => {
    const point = `p${depth++}`;
    db.exec(`SAVEPOINT ${point}`);
    try {
      const result = run();
      db.exec(`RELEASE ${point}`);
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec(`ROLLBACK TO ${point}; RELEASE ${point}`);
      throw error;
    } finally {
      depth -= 1;
    }
  };
  return { db, sql, transactionSync, setAlarm: async () => {}, deleteAlarm: async () => {} };
}

export function registerRuntime() {
  hooks ??= registerHooks({
    resolve: (specifier, context, next) =>
      specifier === "cloudflare:workers" ? { url: RUNTIME, shortCircuit: true } : next(specifier, context),
    load: (url, context, next) =>
      url.endsWith("/build/maat.wasm")
        ? { format: "module", shortCircuit: true, source: `import { readFileSync } from "node:fs"; export default new WebAssembly.Module(readFileSync(new URL(${JSON.stringify(url)})));` }
        : next(url, context),
  });
}

export async function openWorkshop(storage = openStorage(), env = {}) {
  registerRuntime();
  const { Workshop } = await import("../src/workshop.js");
  const workshop = new Workshop({ storage, waitUntil: () => {} }, env);
  const claims = encodeURIComponent(JSON.stringify({ email: "local@localhost", sub: "local" }));
  const request = (method, path, body, headers = {}) =>
    workshop.fetch(new Request(`https://maat.example${path}`, {
      method,
      headers: { "X-Maat-Claims": claims, Origin: "https://maat.example", "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
  return { storage, request };
}
