import { randomUUID } from "node:crypto";
import { appendFile, lstat, mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { devNull } from "node:os";
import { join } from "node:path";
import { Change, Repository, type CommitSha, type FactoryBranch, type PullTitle, type Push } from "../domain/delivery.ts";
import type { SlotId } from "../domain/factory-config.ts";
import type { AssignmentKind } from "../domain/factory.ts";
import { Result } from "../domain/result.ts";
import type { Git, Trouble } from "../usecase/supervise.ts";
import { inherited } from "./child.ts";
import { execute, firstLines } from "./process.ts";
import type { Layout } from "./workspace.ts";

export type GitOptions = Readonly<{
  layout: Layout;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  globalConfig?: string;
}>;

const CONFIG = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "user.name=maat-factory",
  "-c",
  "user.email=maat-factory@invalid",
  "-c",
  "credential.helper=",
  "-c",
  "credential.helper=!gh auth git-credential",
];
const MAIN = "refs/remotes/origin/main";
const PLAIN_DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-color"];
const SYMLINK = "120000";

class Failed extends Error {
  readonly cause: Trouble["cause"];
  constructor(cause: Trouble["cause"], detail: string) {
    super(detail);
    this.cause = cause;
  }
}

async function guarded<T>(cause: Trouble["cause"], action: () => Promise<T>): Promise<Result<T, Trouble>> {
  try {
    return Result.ok(await action());
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown";
    return Result.err({ cause: error instanceof Failed ? error.cause : cause, detail });
  }
}

const added = (patch: string) => {
  const lines = patch.split("\n");
  const start = lines.findIndex((line) => line.startsWith("@@"));
  if (start < 0) return "";
  return lines
    .slice(start)
    .filter((line) => line.startsWith("+"))
    .map((line) => line.slice(1))
    .join("\n");
};

export function createGit(options: GitOptions): Git {
  const { layout, signal, globalConfig = devNull } = options;
  const env = inherited(options.env, (name) => name.startsWith("GIT_"));
  env["GIT_CONFIG_NOSYSTEM"] = "1";
  env["GIT_CONFIG_GLOBAL"] = globalConfig;
  env["GIT_TERMINAL_PROMPT"] = "0";

  const raw = (slot: SlotId, args: readonly string[]) =>
    execute("git", [...CONFIG, ...args], { cwd: layout.run(slot), env, signal });

  const inTree = (slot: SlotId, args: readonly string[]) =>
    raw(slot, [`--git-dir=${layout.git(slot)}`, `--work-tree=${layout.tree(slot)}`, ...args]);

  async function git(slot: SlotId, args: readonly string[], cause?: Trouble["cause"]) {
    const done = await inTree(slot, args);
    if (done.code === 0) return done.stdout;
    const detail = firstLines(done.stderr);
    if (cause === undefined) throw new Error(detail);
    throw new Failed(cause, detail);
  }

  async function succeeds(slot: SlotId, args: readonly string[]) {
    const done = await inTree(slot, args);
    if (done.code === 0 || done.code === 1) return done.code === 0;
    throw new Error(firstLines(done.stderr));
  }

  const mergingHead = (slot: SlotId) => succeeds(slot, ["rev-parse", "--quiet", "--verify", "MERGE_HEAD"]);

  async function clone(slot: SlotId, repository: Repository) {
    const tree = layout.tree(slot);
    const args = ["clone", "--no-checkout", `--separate-git-dir=${layout.git(slot)}`, "--", Repository.remote(repository), tree];
    const cloned = await raw(slot, args);
    if (cloned.code !== 0) throw new Failed("unreachable", firstLines(cloned.stderr));
    await unlink(join(tree, ".git"));
    await mkdir(join(layout.git(slot), "info"), { recursive: true });
    await appendFile(join(layout.git(slot), "info", "exclude"), "\n.factory/\n");
  }

  async function checkout(slot: SlotId, branch: FactoryBranch, role: AssignmentKind) {
    const remote = `refs/remotes/origin/${branch}`;
    const exists = await succeeds(slot, ["rev-parse", "--quiet", "--verify", remote]);
    if (role === "review") {
      await git(slot, ["checkout", "--force", "--detach", remote]);
      return;
    }
    await git(slot, ["checkout", "--force", "-B", branch, exists ? remote : MAIN]);
    if (!exists) return;
    const merged = await inTree(slot, ["merge", "--no-commit", "--no-ff", MAIN]);
    if (merged.code === 0 || (merged.code === 1 && (await mergingHead(slot)))) return;
    throw new Error(firstLines(merged.stderr));
  }

  async function writeDiff(slot: SlotId) {
    const patch = await git(slot, [...PLAIN_DIFF, `${MAIN}...HEAD`, "--"]);
    const directory = join(layout.tree(slot), ".factory");
    await mkdir(directory, { recursive: true });
    if (!(await lstat(directory)).isDirectory()) throw new Error(".factory がディレクトリではありません");
    // 取得したブランチが symlink を置いていても、作業場所の外に書かないように置き換える
    const temporary = join(directory, `diff-${randomUUID()}.tmp`);
    await writeFile(temporary, patch, { flag: "wx" });
    await rename(temporary, join(directory, "diff.patch"));
  }

  async function changeOf(slot: SlotId, base: string, header: string, path: string) {
    const [, mode, , object, status] = header.split(" ");
    let link: string | undefined;
    let text = "";
    if (status !== "D" && mode === SYMLINK) {
      link = await git(slot, ["cat-file", "blob", object ?? ""]);
      text = link;
    } else if (status !== "D") {
      text = added(await git(slot, ["--literal-pathspecs", ...PLAIN_DIFF, "--cached", "--text", "--no-renames", "-U0", base, "--", path]));
    }
    const change = Change.parse({ path, link, added: text });
    if (!change.ok) throw new Error(`差分を解釈できません: ${path}`);
    return change.value;
  }

  async function inspect(slot: SlotId) {
    await git(slot, ["add", "--all"]);
    // main を取り込んでいる途中は、取り込む main との差分を PR の変更とする
    const base = (await mergingHead(slot)) ? "MERGE_HEAD" : (await git(slot, ["merge-base", MAIN, "HEAD"])).trim();
    const listed = await git(slot, ["diff", "--cached", "--raw", "-z", "--no-renames", "--no-abbrev", base, "--"]);
    const parts = listed.split("\0");
    const changes: Change[] = [];
    for (let index = 0; index + 1 < parts.length; index += 2) {
      changes.push(await changeOf(slot, base, parts[index] ?? "", parts[index + 1] ?? ""));
    }
    return changes;
  }

  async function publish(slot: SlotId, push: Push, title: PullTitle) {
    const unchanged = await succeeds(slot, ["diff", "--cached", "--quiet", "HEAD", "--"]);
    if (!unchanged || (await mergingHead(slot))) await git(slot, ["commit", "--no-verify", "--message", title]);
    await git(slot, ["push", "--no-verify", "--", push.remote, push.refspec], "unreachable");
  }

  return {
    prepare: (slot, repository, branch, role) =>
      guarded("broken", async () => {
        await clone(slot, repository);
        await checkout(slot, branch, role);
      }),
    review: (slot, head: CommitSha) =>
      guarded("broken", async () => {
        await git(slot, ["fetch", "--no-tags", "origin"], "unreachable");
        await git(slot, ["checkout", "--force", "--detach", head]);
        await writeDiff(slot);
      }),
    changes: (slot) => guarded("unreachable", () => inspect(slot)),
    push: (slot, push, title) => guarded("unreachable", () => publish(slot, push, title)),
  };
}
