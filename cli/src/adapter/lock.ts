import { randomUUID } from "node:crypto";
import { linkSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Fields, Json, Natural } from "../domain/json.ts";
import { startedNear, startOf } from "./process.ts";

const codeOf = (error: unknown) => (error instanceof Error && "code" in error ? String(error.code) : "");

function read(path: string) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined;
    throw error;
  }
}

async function running(held: string) {
  const json = Json.parse(held);
  const fields = json.ok ? Fields.parse(json.value) : json;
  if (!fields.ok) return false;
  const pid = Natural.parse(fields.value["pid"]);
  const startedAt = Natural.parse(fields.value["startedAt"]);
  if (!pid.ok || !startedAt.ok) return false;
  const found = await startOf(pid.value);
  return found !== undefined && startedNear(found, startedAt.value);
}

export async function acquireFileLock(path: string): Promise<(() => void) | undefined> {
  const own = JSON.stringify({ pid: process.pid, startedAt: await startOf(process.pid), nonce: randomUUID() });
  const release = () => {
    if (read(path) === own) rmSync(path, { force: true });
  };
  const staged = `${path}.${randomUUID()}.tmp`;
  writeFileSync(staged, own, { flag: "wx", mode: 0o600 });
  try {
    for (;;) {
      try {
        linkSync(staged, path);
        return release;
      } catch (error) {
        if (codeOf(error) !== "EEXIST") throw error;
      }
      const held = read(path);
      if (held !== undefined && (await running(held))) return undefined;
      // 確認の間に別のプロセスが取り直したロックは消さない
      if (read(path) === held) rmSync(path, { force: true });
    }
  } finally {
    rmSync(staged, { force: true });
  }
}

export const acquireLock = (base: string) => acquireFileLock(join(base, "supervisor.lock"));
