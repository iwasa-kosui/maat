import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Origin } from "../domain/target.ts";
import type { Server } from "../usecase/supervise.ts";
import { signalGroup } from "./process.ts";

export type ServerOptions = Readonly<{
  origin: Origin;
  root: string;
  persistTo: string;
  env: NodeJS.ProcessEnv;
  log: (message: string) => void;
}>;

const PROBE_TIMEOUT_MS = 2_000;
const STOP_TIMEOUT_MS = 10_000;

export function createMaatServer(options: ServerOptions): Server {
  const { origin, root, persistTo, log } = options;
  const directory = join(root, "cloudflare");
  let child: ChildProcess | undefined;

  const running = () => child?.pid !== undefined && child.exitCode === null && child.signalCode === null;

  async function responds() {
    try {
      const response = await fetch(`${origin}/api/projects`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
      await response.body?.cancel();
      return true;
    } catch {
      return false;
    }
  }

  function start() {
    const args = [join(directory, "node_modules", "wrangler", "bin", "wrangler.js"), "dev"];
    args.push("--ip", "127.0.0.1", "--port", new URL(origin).port || "80", "--persist-to", persistTo);
    args.push("--var", "MAAT_LOCAL_WITHOUT_ACCESS:1", "--var", "MAAT_LITELLM_URL:", "--var", "MAAT_LITELLM_MODEL:");
    log("wrangler dev を起動します");
    child = spawn(process.execPath, args, {
      cwd: directory,
      env: options.env,
      detached: true,
      stdio: ["ignore", "inherit", "inherit"],
    });
    child.on("error", (error) => log(`wrangler dev を起動できません: ${error.message}`));
  }

  return {
    async ensure() {
      if (!running() && !(await responds())) start();
    },
    async stop() {
      const pid = child?.pid;
      if (child === undefined || pid === undefined || !running()) return;
      const exited = new Promise((resolve) => child?.once("exit", resolve));
      signalGroup(pid, "SIGTERM");
      await Promise.race([exited, sleep(STOP_TIMEOUT_MS, undefined, { ref: false })]);
      signalGroup(pid, "SIGKILL");
    },
  };
}
