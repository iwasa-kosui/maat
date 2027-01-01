import { execFile, spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { ClaudePath, SlotId } from "../domain/factory-config.ts";
import type { OccupancyId } from "../domain/factory.ts";
import { Instant } from "../domain/instant.ts";
import { Json, Text } from "../domain/json.ts";
import { Result } from "../domain/result.ts";
import { AgentProcess } from "../domain/supervisor.ts";
import type { Claude, Launch, Trouble } from "../usecase/supervise.ts";
import { signalGroup } from "./process.ts";
import type { Layout } from "./workspace.ts";

export type ClaudeOptions = Readonly<{
  layout: Layout;
  command: ClaudePath;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
}>;

const INHERITED = ["HOME", "USER", "LANG", "TMPDIR"];
const LIMITS = ["--max-turns", "60", "--max-budget-usd", "5"];
// ps の起動時刻は秒の単位なので、記録した時刻とのずれを許容する
const START_TOLERANCE_MS = 5_000;
const STOP_WAIT_MS = 100;
const STOP_ATTEMPTS = 50;

const broken = (detail: string) => Result.err<Trouble>({ cause: "broken", detail });

function startOf(pid: number): Promise<number | undefined> {
  const options = { env: { LC_ALL: "C" } };
  return new Promise((resolve) => {
    execFile("/bin/ps", ["-o", "lstart=", "-p", String(pid)], options, (error, stdout) => {
      resolve(error === null ? Date.parse(stdout.trim()) : undefined);
    });
  });
}

const same = (found: number, agent: AgentProcess) => Math.abs(found - agent.startedAt) <= START_TOLERANCE_MS;

async function stop(agent: AgentProcess) {
  const found = await startOf(agent.pid);
  // 同じ番号の別のプロセスは停止しない
  if (found !== undefined && !same(found, agent)) return;
  if (!signalGroup(agent.pid, "SIGTERM")) return;
  for (let attempt = 0; attempt < STOP_ATTEMPTS; attempt += 1) {
    await sleep(STOP_WAIT_MS);
    if (!signalGroup(agent.pid, 0)) return;
  }
  signalGroup(agent.pid, "SIGKILL");
}

export function createClaude(options: ClaudeOptions): Claude {
  const { layout, command, signal } = options;
  const recordOf = (slot: SlotId) => join(layout.run(slot), "agent.json");
  const streamOf = (slot: SlotId) => join(layout.run(slot), "stream.jsonl");

  function childEnv(launch: Launch) {
    const env: NodeJS.ProcessEnv = {};
    for (const name of INHERITED) if (options.env[name] !== undefined) env[name] = options.env[name];
    env["PATH"] = `${dirname(process.execPath)}:/usr/bin:/bin`;
    env["DISABLE_AUTOUPDATER"] = "1";
    env["NODE_OPTIONS"] = launch.nodeOptions;
    return env;
  }

  const argumentsOf = (launch: Launch) => [
    "-p",
    "--restricted",
    "--safe-mode",
    "--setting-sources",
    "",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--permission-mode",
    "dontAsk",
    "--permission-prompts",
    "none",
    "--tools",
    launch.tools,
    "--settings",
    join(layout.run(launch.slot), "settings.json"),
    "--output-format",
    "stream-json",
    "--verbose",
    "--json-schema",
    JSON.stringify(launch.schema),
    "--model",
    launch.model.model,
    "--effort",
    launch.model.effort,
    ...LIMITS,
    "--no-session-persistence",
    "--session-id",
    crypto.randomUUID(),
  ];

  function recorded(slot: SlotId) {
    if (!existsSync(recordOf(slot))) return undefined;
    const json = Json.parse(readFileSync(recordOf(slot), "utf8"));
    if (!json.ok || typeof json.value !== "object" || json.value === null) return undefined;
    const found = new Map(Object.entries(json.value));
    const agent = AgentProcess.parse({ pid: found.get("pid"), startedAt: found.get("startedAt") });
    return agent.ok ? { agent: agent.value, occupancy: found.get("occupancy") } : undefined;
  }

  async function alive(agent: AgentProcess) {
    const found = await startOf(agent.pid);
    return found !== undefined && same(found, agent);
  }

  function rotate(path: string) {
    if (existsSync(path)) renameSync(path, path.replace(/(\.[a-z]+)$/, `.${Date.now()}$1`));
  }

  async function start(launch: Launch): Promise<Result<AgentProcess, Trouble>> {
    const run = layout.run(launch.slot);
    const prompt = join(run, "prompt.md");
    const errors = join(run, "stderr.log");
    writeFileSync(join(run, "settings.json"), `${JSON.stringify(launch.settings, null, 2)}\n`);
    writeFileSync(prompt, launch.prompt);
    rotate(streamOf(launch.slot));
    rotate(errors);
    if (signal.aborted) return broken("停止の要求を受け取りました");
    const files = [openSync(prompt, "r"), openSync(streamOf(launch.slot), "w"), openSync(errors, "w")] as const;
    const child = spawn(command, argumentsOf(launch), {
      cwd: layout.tree(launch.slot),
      env: childEnv(launch),
      detached: true,
      stdio: [...files],
    });
    const failed = new Promise<string>((resolve) => child.once("error", (error) => resolve(error.message)));
    for (const file of files) closeSync(file);
    if (child.pid === undefined) return broken(await failed);
    const record = { pid: child.pid, startedAt: Date.now(), occupancy: launch.occupancy };
    writeFileSync(recordOf(launch.slot), JSON.stringify(record));
    child.unref();
    const agent = AgentProcess.parse(record);
    return agent.ok ? Result.ok(agent.value) : broken("エージェントのプロセスを記録できません");
  }

  return {
    async find(slot: SlotId, occupancy: OccupancyId) {
      const found = recorded(slot);
      if (found?.occupancy !== occupancy) return undefined;
      return (await alive(found.agent)) ? found.agent : undefined;
    },
    start,
    async observe(slot, agent) {
      const found = await startOf(agent.pid);
      if (found !== undefined && same(found, agent)) {
        const written = await stat(streamOf(slot));
        const outputAt = Instant.parse(Math.floor(written.mtimeMs));
        if (outputAt.ok) return { kind: "alive", outputAt: outputAt.value };
      }
      // エージェントが残した子プロセスを停止する
      if (found === undefined) signalGroup(agent.pid, "SIGKILL");
      const text = Text.parse(existsSync(streamOf(slot)) ? await readFile(streamOf(slot), "utf8") : "");
      if (!text.ok) throw new Error("stream.jsonl を読み取れません");
      return { kind: "exited", stream: text.value };
    },
    stop,
    async sweep(slot) {
      const found = recorded(slot);
      if (found !== undefined) await stop(found.agent);
    },
  };
}
