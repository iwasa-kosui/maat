import type { AgentRole } from "./agent-report.ts";
import type { Brand } from "./brand.ts";
import type { CheckCommand } from "./factory-config.ts";
import type { Malformed } from "./json.ts";
import { Result } from "./result.ts";

export type Directory = Brand<string, "Directory">;
export type Rule = Brand<string, "Rule">;
export type ToolList = Brand<string, "ToolList">;
export type NodeOptions = Brand<string, "NodeOptions">;
export type Workspace = Brand<Readonly<{ tree: Directory; run: Directory; runtime: Directory }>, "Workspace">;
export type Settings = Brand<
  Readonly<{
    permissions: Readonly<{
      defaultMode: "dontAsk";
      disableBypassPermissionsMode: "disable";
      blockReadsOutsideWorkingDirectories: true;
      allow: readonly Rule[];
      deny: readonly Rule[];
    }>;
    sandbox: Readonly<{
      enabled: true;
      failIfUnavailable: true;
      autoAllowBashIfSandboxed: false;
      allowUnsandboxedCommands: false;
      excludedCommands: readonly never[];
      filesystem: Readonly<{ denyRead: readonly Rule[]; allowRead: readonly Rule[]; denyWrite: readonly Rule[] }>;
      network: Readonly<{ allowedDomains: readonly never[]; strictAllowlist: true; allowLocalBinding: false }>;
    }>;
  }>,
  "Settings"
>;

// NODE_OPTIONS は空白で分割されるので、作業場所のパスに空白を含めない
const DIRECTORY = /^(?:\/[^/*?()[\]{}\\\s]+)+$/;

const DENIED = [
  "Agent",
  "WebFetch",
  "WebSearch",
  "Bash(git *)",
  "Bash(gh *)",
  "Bash(curl *)",
  "Bash(maatctl *)",
  "Bash(security *)",
  "Bash(launchctl *)",
  "Read(**/.env)",
  "Read(**/.env.*)",
  "Read(**/*.pem)",
];
const PROTECTED = [".github/**", ".claude/**", "CLAUDE.md", ".mcp.json", ".factory/**"];
const DENIED_READS = ["~/Library/Keychains", "~/.config", "~/.netrc", "~/.claude.json", "~/.ssh", "~/.aws", "~/.gnupg"];

const rule = (text: unknown) => String(text) as Rule;

const directory = (input: unknown): Result<Directory, Malformed> =>
  typeof input === "string" && DIRECTORY.test(input) && !input.split("/").some((part) => part === "." || part === "..")
    ? Result.ok(input as Directory)
    : Result.err("malformed");

export const Workspace = {
  parse(input: Readonly<{ tree: unknown; run: unknown; runtime: unknown }>): Result<Workspace, Malformed> {
    const tree = directory(input.tree);
    const run = directory(input.run);
    const runtime = directory(input.runtime);
    if (!tree.ok || !run.ok || !runtime.ok) return Result.err("malformed");
    if ([tree.value, run.value].some((inner) => `${inner}/`.startsWith(`${runtime.value}/`))) return Result.err("malformed");
    return Result.ok({ tree: tree.value, run: run.value, runtime: runtime.value } as Workspace);
  },
};

export const Permission = {
  tools(role: AgentRole): ToolList {
    return (role === "reviewer" ? "Read,Glob,Grep,Bash" : "Read,Edit,Write,Glob,Grep,Bash") as ToolList;
  },

  // sandbox はテストから keychain の操作を止めないので、node の権限モデルで子プロセスの起動を止める
  nodeOptions(role: AgentRole, workspace: Workspace): NodeOptions {
    const { tree } = workspace;
    const write = role === "reviewer" ? [] : [`--allow-fs-write=${tree}`];
    return ["--permission", `--allow-fs-read=${tree}`, ...write, "--test-isolation=none"].join(" ") as NodeOptions;
  },

  settings(role: AgentRole, workspace: Workspace, checks: readonly CheckCommand[]): Settings {
    const { tree, run, runtime } = workspace;
    const reviewing = role === "reviewer";
    const allow = [
      `Read(/${tree}/**)`,
      ...(reviewing ? [] : [`Edit(/${tree}/**)`]),
      ...checks.map((check) => `Bash(${check})`),
    ];
    const deny = [...DENIED, ...PROTECTED.map((path) => `Edit(/${tree}/${path})`), ...(reviewing ? ["Edit", "Write"] : [])];
    const denyWrite = [`${run}/git`, `${run}/settings.json`, ...(reviewing ? [tree] : [])];
    return {
      permissions: {
        defaultMode: "dontAsk",
        disableBypassPermissionsMode: "disable",
        blockReadsOutsideWorkingDirectories: true,
        allow: allow.map(rule),
        deny: deny.map(rule),
      },
      sandbox: {
        enabled: true,
        failIfUnavailable: true,
        autoAllowBashIfSandboxed: false,
        allowUnsandboxedCommands: false,
        excludedCommands: [],
        filesystem: {
          denyRead: DENIED_READS.map(rule),
          allowRead: [rule(runtime)],
          denyWrite: denyWrite.map(rule),
        },
        network: { allowedDomains: [], strictAllowlist: true, allowLocalBinding: false },
      },
    } as unknown as Settings;
  },
};
