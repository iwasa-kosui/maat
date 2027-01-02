import { parseArgs } from "node:util";
import type { Purpose } from "./domain/credentials.ts";
import type { Input } from "./domain/entry.ts";
import { Failure, Message } from "./domain/failure.ts";
import { ProjectId } from "./domain/project-id.ts";
import type { PullMode } from "./domain/pull.ts";
import type { Consent } from "./domain/push.ts";
import { Result } from "./domain/result.ts";
import { FACTORY_HELP, parseFactory, type FactoryCommand } from "./factory-args.ts";

export type Command =
  | Readonly<{ name: "help" }>
  | Readonly<{ name: "version" }>
  | Readonly<{ name: "login"; url: string | undefined; input: Input; purpose: Purpose }>
  | Readonly<{ name: "logout"; url: string | undefined; purpose: Purpose }>
  | Readonly<{ name: "projects"; url: string | undefined; json: boolean }>
  | Readonly<{ name: "projects-create"; url: string | undefined; json: boolean; id: ProjectId; title: string }>
  | Readonly<{ name: "pull"; url: string | undefined; project: ProjectId; directory: string; mode: PullMode }>
  | Readonly<{ name: "diff"; url: string | undefined; directory: string }>
  | Readonly<{ name: "push"; url: string | undefined; directory: string; consent: Consent }>
  | Readonly<{ name: "questions"; url: string | undefined; json: boolean; project: ProjectId; question: string | undefined }>
  | Readonly<{ name: "tasks"; url: string | undefined; json: boolean; project: ProjectId; ready: boolean }>
  | FactoryCommand;

export const HELP = `maatctl は maat をコマンドラインから操作するツールです。

使い方:
  maatctl login [--supervisor] [--token-stdin]
  maatctl logout [--supervisor]
  maatctl projects [--json]
  maatctl projects create <id> <名称> [--json]
  maatctl pull <プロジェクト> [ディレクトリ] [--force]
  maatctl diff [ディレクトリ]
  maatctl push [ディレクトリ] [--yes]
  maatctl questions <プロジェクト> [論点ID] [--json]
  maatctl tasks <プロジェクト> [--ready] [--json]
${FACTORY_HELP}

共通のオプション:
  --url <URL>   接続先。指定がなければディレクトリの記録か環境変数 MAAT_URL を使います
  --help        使い方を表示します
  --version     版を表示します

認証:
  login         アクセストークンを入力し、接続先で確認できた場合だけ保存します
  --token-stdin アクセストークンをパイプの標準入力から読みます
  logout        接続先に保存したアクセストークンを削除します
  --supervisor  監督プロセス用の値を保存または削除します。利用者のコマンドはこの値を使いません
  MAAT_TOKEN    保存したトークンより優先します。--url か MAAT_URL で指定した接続先にだけ送ります。監督プロセスは使いません

tasks のオプション:
  --ready       着手できるタスクだけを着手の順に表示します

終了コード:
  0 成功  1 失敗  2 使い方の誤り  3 ログインが必要  4 競合
`;

const OPTIONS = {
  url: { type: "string" },
  json: { type: "boolean" },
  force: { type: "boolean" },
  yes: { type: "boolean" },
  ready: { type: "boolean" },
  "token-stdin": { type: "boolean" },
  supervisor: { type: "boolean" },
  session: { type: "string" },
  occupancy: { type: "string" },
  keep: { type: "boolean" },
  branch: { type: "string" },
  "pull-request": { type: "string" },
  verification: { type: "string" },
  reason: { type: "string" },
  head: { type: "string" },
  checks: { type: "string" },
  merged: { type: "string" },
  epic: { type: "string" },
  task: { type: "string" },
  repository: { type: "string" },
  config: { type: "string" },
  help: { type: "boolean" },
  version: { type: "boolean" },
} as const;

const PARSE_ERRORS: Readonly<Record<string, string>> = {
  ERR_PARSE_ARGS_UNKNOWN_OPTION: "指定できないオプションがあります",
  ERR_PARSE_ARGS_INVALID_OPTION_VALUE: "オプションの値の指定が正しくありません",
};

const usage = (text: string) => Result.err(Failure.of("usage", Message.of(`${text}。maatctl --help で使い方を確認してください`)));

function tokenize(argv: readonly string[]) {
  return parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true, strict: true });
}

export function parseCommand(argv: readonly string[]): Result<Command, Failure> {
  let parsed: ReturnType<typeof tokenize>;
  try {
    parsed = tokenize(argv);
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "";
    return usage(PARSE_ERRORS[code] ?? "引数を解釈できません");
  }
  const { values, positionals } = parsed;
  if (values.help) return Result.ok({ name: "help" });
  if (values.version) return Result.ok({ name: "version" });

  const [first, ...rest] = positionals;
  const { url } = values;
  const json = values.json === true;
  const allows = (...names: readonly string[]) =>
    Object.keys(values).every((key) => key === "url" || names.includes(key));
  const between = (min: number, max: number) => rest.length >= min && rest.length <= max;
  const wrong = () => usage(`${first} の引数かオプションが正しくありません`);
  const withProject = (build: (project: ProjectId) => Command): Result<Command, Failure> => {
    const project = ProjectId.parse(rest[0]);
    return project.ok
      ? Result.ok(build(project.value))
      : usage("プロジェクトの ID は英小文字で始まる40文字以内の英小文字・数字・ハイフンで指定してください");
  };

  switch (first) {
    case undefined:
      return usage("コマンドを指定してください");
    case "login": {
      if (!allows("token-stdin", "supervisor") || !between(0, 0)) return wrong();
      const input = values["token-stdin"] ? "stdin" : "terminal";
      return Result.ok({ name: "login", url, input, purpose: values.supervisor ? "supervisor" : "user" });
    }
    case "logout": {
      if (!allows("supervisor") || !between(0, 0)) return wrong();
      return Result.ok({ name: "logout", url, purpose: values.supervisor ? "supervisor" : "user" });
    }
    case "projects": {
      if (!allows("json")) return wrong();
      if (between(0, 0)) return Result.ok({ name: "projects", url, json });
      const [action, id, title] = rest;
      if (action !== "create" || title === undefined || !between(3, 3)) return wrong();
      const parsedId = ProjectId.parse(id);
      if (!parsedId.ok) return usage("プロジェクトの ID は英小文字で始まる40文字以内の英小文字・数字・ハイフンで指定してください");
      return Result.ok({ name: "projects-create", url, json, id: parsedId.value, title });
    }
    case "pull": {
      if (!allows("force") || !between(1, 2) || rest[1] === "") return wrong();
      const mode = values.force ? "force" : "protect";
      return withProject((project) => ({ name: "pull", url, project, directory: rest[1] ?? `./${project}`, mode }));
    }
    case "diff":
      return allows() && between(0, 1) && rest[0] !== "" ? Result.ok({ name: "diff", url, directory: rest[0] ?? "." }) : wrong();
    case "push": {
      if (!allows("yes") || !between(0, 1) || rest[0] === "") return wrong();
      const consent = values.yes ? "confirmed" : "preview";
      return Result.ok({ name: "push", url, directory: rest[0] ?? ".", consent });
    }
    case "questions":
      if (!allows("json") || !between(1, 2) || rest[1] === "") return wrong();
      return withProject((project) => ({ name: "questions", url, json, project, question: rest[1] }));
    case "tasks":
      if (!allows("json", "ready") || !between(1, 1)) return wrong();
      return withProject((project) => ({ name: "tasks", url, json, project, ready: values.ready === true }));
    case "factory": {
      const parsed = parseFactory(values, rest);
      return parsed.ok ? parsed : usage(parsed.error);
    }
    default:
      return usage("指定されたコマンドはありません");
  }
}
