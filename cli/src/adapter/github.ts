import { PullRequest, PullRequestUrl, Repository, type Merge, type RepositorySlug } from "../domain/delivery.ts";
import { Text, type Malformed } from "../domain/json.ts";
import { Result } from "../domain/result.ts";
import type { GitHub, Trouble } from "../usecase/supervise.ts";
import { inherited } from "./child.ts";
import { execute, firstLines } from "./process.ts";

export type GitHubOptions = Readonly<{
  command?: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
}>;

const VIEW_FIELDS = "url,number,state,baseRefName,headRefName,headRefOid,isCrossRepository,mergeable,statusCheckRollup";

const unreachable = (detail: string) => Result.err<Trouble>({ cause: "unreachable", detail });

export function createGitHub(options: GitHubOptions): GitHub {
  const { command = "gh", cwd, signal } = options;
  const env = inherited(options.env, () => false);
  env["GH_PROMPT_DISABLED"] = "1";
  env["GH_NO_UPDATE_NOTIFIER"] = "1";

  async function gh(args: readonly string[]): Promise<Result<string, Trouble>> {
    const done = await execute(command, args, { cwd, env, signal });
    return done.code === 0 ? Result.ok(done.stdout) : unreachable(firstLines(done.stderr));
  }

  async function read<T>(args: readonly string[], parse: (body: string) => Result<T, Malformed>) {
    const replied = await gh(args);
    if (!replied.ok) return replied;
    const parsed = parse(replied.value);
    return parsed.ok ? parsed : unreachable("gh の出力が想定外の形式です");
  }

  const within = (slug: RepositorySlug) => ["--repo", slug];

  return {
    open(repository, branch) {
      const args = ["pr", "list", ...within(Repository.slug(repository)), "--head", branch, "--base", "main"];
      args.push("--state", "open", "--limit", "20", "--json", "url,isCrossRepository");
      return read(args, (body) => PullRequestUrl.listed(repository, body));
    },
    create(repository, branch, { title, body }) {
      const args = ["pr", "create", ...within(Repository.slug(repository)), "--base", "main", "--head", branch];
      args.push("--title", title, "--body", body);
      return read(args, (output) => Text.parse(output.trim().split("\n").at(-1)));
    },
    view: (repository, pull) =>
      read(["pr", "view", String(pull), ...within(Repository.slug(repository)), "--json", VIEW_FIELDS], PullRequest.parse),
    async merge(merge: Merge) {
      const args = ["pr", "merge", String(merge.number), ...within(merge.repository), "--squash"];
      const merged = await gh([...args, "--match-head-commit", merge.head]);
      return merged.ok ? Result.ok(undefined) : merged;
    },
  };
}
