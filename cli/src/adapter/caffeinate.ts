import { spawn } from "node:child_process";

export function preventSleep(log: (message: string) => void) {
  const child = spawn("/usr/bin/caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore" });
  child.on("error", (error) => log(`caffeinate を起動できません: ${error.message}`));
  child.unref();
  return () => child.kill("SIGTERM");
}
