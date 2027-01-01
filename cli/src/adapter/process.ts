import { execFile } from "node:child_process";

export type Finished = Readonly<{ code: number | undefined; stdout: string; stderr: string }>;
export type Spawning = Readonly<{ cwd: string; env: NodeJS.ProcessEnv; signal: AbortSignal }>;

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
// ps の起動時刻は秒の単位なので、記録した時刻とのずれを許容する
const START_TOLERANCE_MS = 5_000;
const TIMEOUT_MS = 120_000;

export function execute(file: string, args: readonly string[], spawning: Spawning): Promise<Finished> {
  const { cwd, env, signal } = spawning;
  const options = { cwd, env, signal, maxBuffer: MAX_OUTPUT_BYTES, timeout: TIMEOUT_MS };
  return new Promise((resolve) => {
    execFile(file, [...args], options, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === "number" ? error.code : undefined;
      resolve({ code, stdout, stderr: error !== null && stderr === "" ? error.message : stderr });
    });
  });
}

export const firstLines = (text: string) => text.trim().split("\n").slice(0, 5).join(" ");

export const inherited = (env: NodeJS.ProcessEnv, excluded: (name: string) => boolean) => {
  const copied: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) if (!excluded(name)) copied[name] = value;
  return copied;
};

export function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

export function startOf(pid: number): Promise<number | undefined> {
  // 親の TZ が端末と違っても記録した時刻と比べられるように、UTC で出力して UTC として解釈する
  const options = { env: { LC_ALL: "C", TZ: "UTC" } };
  return new Promise((resolve) => {
    execFile("/bin/ps", ["-o", "lstart=", "-p", String(pid)], options, (error, stdout) => {
      resolve(error === null ? Date.parse(`${stdout.trim()} UTC`) : undefined);
    });
  });
}

export const startedNear = (found: number, startedAt: number) => Math.abs(found - startedAt) <= START_TOLERANCE_MS;
