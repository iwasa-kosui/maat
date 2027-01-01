import { readFileSync, rmSync, writeFileSync } from "node:fs";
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

export async function acquireLock(base: string): Promise<(() => void) | undefined> {
  const path = join(base, "supervisor.lock");
  const own = JSON.stringify({ pid: process.pid, startedAt: await startOf(process.pid) });
  const release = () => {
    if (read(path) === own) rmSync(path, { force: true });
  };
  for (;;) {
    try {
      writeFileSync(path, own, { flag: "wx" });
      return release;
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error;
    }
    const held = read(path);
    if (held !== undefined && (await running(held))) return undefined;
    // 確認の間に別のプロセスが取り直したロックは消さない
    if (read(path) === held) rmSync(path, { force: true });
  }
}
