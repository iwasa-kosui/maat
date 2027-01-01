import { existsSync } from "node:fs";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { SlotId } from "../domain/factory-config.ts";
import { Workspace } from "../domain/permission.ts";
import type { Workspaces } from "../usecase/supervise.ts";

export type Layout = Readonly<{
  run: (slot: SlotId) => string;
  tree: (slot: SlotId) => string;
  git: (slot: SlotId) => string;
}>;

const LOGS = /^(?:prompt\.md|stream(?:\.\d+)?\.jsonl|stderr(?:\.\d+)?\.log)$/;

export function layoutOf(base: string): Layout {
  const run = (slot: SlotId) => join(base, "runs", String(slot));
  return { run, tree: (slot) => join(run(slot), "tree"), git: (slot) => join(run(slot), "git") };
}

export function createWorkspaces(base: string, runtime: string): Workspaces {
  const layout = layoutOf(base);
  const archive = async (kind: string, slot: SlotId) => {
    await mkdir(join(base, kind), { recursive: true });
    return join(base, kind, `${new Date().toISOString().replace(/[:.]/g, "-")}-${slot}`);
  };

  async function move(kind: string, slot: SlotId) {
    await rename(layout.run(slot), await archive(kind, slot));
  }

  async function remove(path: string) {
    if (dirname(path) !== join(base, "runs") || !/^[12]$/.test(basename(path))) {
      throw new Error(`削除の対象ではありません: ${path}`);
    }
    await rm(path, { recursive: true, force: true });
  }

  return {
    at: (slot) => Workspace.parse({ tree: layout.tree(slot), run: layout.run(slot), runtime }),
    async fresh(slot) {
      if (existsSync(layout.run(slot))) await move("kept-week", slot);
      await mkdir(layout.tree(slot), { recursive: true });
    },
    async close(slot, keep) {
      const run = layout.run(slot);
      if (!existsSync(run)) return;
      if (keep !== "remove") return move(keep === "keep" ? "kept" : "kept-week", slot);
      const logs = await archive("logs", slot);
      await mkdir(logs);
      for (const name of await readdir(run)) if (LOGS.test(name)) await rename(join(run, name), join(logs, name));
      await remove(run);
    },
  };
}
