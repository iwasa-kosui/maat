import { execFile, spawn, type ExecFileException, type StdioOptions } from "node:child_process";

export const TOKEN_VARIABLE = "MAAT_TOKEN";
const DEFAULT_OUTPUT_BYTES = 1024 * 1024;

export type Launching = Readonly<{ cwd?: string; env?: NodeJS.ProcessEnv; detached?: boolean; stdio?: StdioOptions }>;
export type Executing = Readonly<{
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  maxBuffer?: number;
  timeout?: number;
}>;
export type Exited = (error: ExecFileException | null, stdout: string, stderr: string) => void;

export const inherited = (env: NodeJS.ProcessEnv, excluded: (name: string) => boolean) => {
  const copied: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) if (!excluded(name)) copied[name] = value;
  return copied;
};

export const childEnvironment = (env: NodeJS.ProcessEnv = process.env) => inherited(env, (name) => name === TOKEN_VARIABLE);

export function launch(file: string, args: readonly string[], options: Launching) {
  const { cwd, env, detached, stdio } = options;
  return spawn(file, [...args], { cwd, env: childEnvironment(env), detached, stdio });
}

export function run(file: string, args: readonly string[], options: Executing, exited: Exited) {
  const { cwd, env, signal, maxBuffer = DEFAULT_OUTPUT_BYTES, timeout = 0 } = options;
  execFile(file, [...args], { cwd, env: childEnvironment(env), signal, maxBuffer, timeout, encoding: "utf8" }, exited);
}
