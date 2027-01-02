import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { cleanups, librarySources, startWorker } from "./harness.js";

const cli = fileURLToPath(new URL("../../cli/src/main.ts", import.meta.url));
const TASK = "choose-delivery-days";
const HEAD = "0123456789abcdef0123456789abcdef01234567";

const cleanup = cleanups();
let worker;
let home;
before(async () => {
  home = await mkdtemp(join(tmpdir(), "maatctl-home-"));
  cleanup.add(() => rm(home, { recursive: true, force: true }));
  worker = await startWorker();
  cleanup.add(worker.stop);
  const taken = await worker.put("/api/sources", await librarySources());
  assert.equal(taken.status, 200, await taken.clone().text());
});
after(cleanup.run);

async function factory(action, ...args) {
  const given = [cli, "factory", action, "library", ...args, "--url", worker.origin];
  const env = { PATH: process.env.PATH, HOME: home };
  const { stdout } = await promisify(execFile)(process.execPath, given, { env, timeout: 30_000 });
  return stdout;
}

const claim = async (session) => JSON.parse(await factory("claim", "--session", session, "--json")).holding;
const recorded = (action, holding, ...args) => factory(action, TASK, "--occupancy", holding.occupancy.id, ...args);

test("maatctl で、リポジトリの対応の設定から割り当てたタスクの完了まで記録できる", async () => {
  assert.equal(await factory("link", "--epic", "branch-pickup", "--repository", "https://github.com/example/library"), "設定を更新しました\n");

  const execution = await claim("exec-1");
  assert.deepEqual([execution.task, execution.role], [TASK, "execute"]);
  assert.equal(await recorded("extend", execution), "状態: 実行中\n");
  const submitted = await recorded(
    "submit",
    execution,
    "--branch",
    "factory/delivery-days",
    "--pull-request",
    "https://github.com/example/library/pull/1",
    "--verification",
    "曜日の案を確認した",
  );
  assert.equal(submitted, "状態: 検収待ち\n");

  const review = await claim("review-1");
  assert.deepEqual([review.task, review.role, review.verification], [TASK, "review", "曜日の案を確認した"]);
  assert.equal(await recorded("accept", review, "--head", HEAD, "--checks", "passed"), "状態: merge 中\n");
  assert.equal(await recorded("complete", review, "--merged", HEAD), "状態: 完了\n");

  const { runs } = JSON.parse(await factory("runs", "--json"));
  assert.deepEqual(runs.map((run) => [run.task, run.state, run.occupancy]), [[TASK, "done", null]]);
  const plan = await worker.json("/api/plan");
  assert.equal(plan.tasks.find((task) => task.id === TASK).status, "done");
});
