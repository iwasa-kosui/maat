import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Journal } from "../usecase/supervise.ts";

export function createJournal(base: string): Journal {
  const path = join(base, "state.json");
  const temporary = join(base, "state.json.tmp");
  return {
    load() {
      try {
        return readFileSync(path, "utf8");
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
        throw error;
      }
    },
    save(snapshot) {
      mkdirSync(base, { recursive: true });
      writeFileSync(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600 });
      renameSync(temporary, path);
    },
  };
}
