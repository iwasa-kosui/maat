import { launch } from "./child.ts";

export function preventSleep(log: (message: string) => void) {
  const child = launch("/usr/bin/caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore" });
  child.on("error", (error) => log(`caffeinate を起動できません: ${error.message}`));
  child.unref();
  return () => child.kill("SIGTERM");
}
