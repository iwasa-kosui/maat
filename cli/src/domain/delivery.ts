import type { Reason } from "./agent-report.ts";
import type { Brand } from "./brand.ts";
import { list, optional, record } from "./catalog.ts";
import type { TaskId } from "./factory.ts";
import type { SlotId } from "./factory-config.ts";
import { Fields, Flag, Json, Natural, Text, type Malformed } from "./json.ts";
import { Result } from "./result.ts";
import { DisplayText } from "./text.ts";

export type Owner = Brand<string, "Owner">;
export type RepositoryName = Brand<string, "RepositoryName">;
export type Repository = Brand<Readonly<{ owner: Owner; name: RepositoryName }>, "Repository">;
export type RepositorySlug = Brand<`${Owner}/${RepositoryName}`, "RepositorySlug">;
export type RemoteUrl = Brand<`https://github.com/${RepositorySlug}.git`, "RemoteUrl">;
export type BranchSlug = Brand<string, "BranchSlug">;
export type FactoryBranch = Brand<`factory/${BranchSlug}`, "FactoryBranch">;
export type Refspec = Brand<`HEAD:refs/heads/${FactoryBranch}`, "Refspec">;
export type PullRequestUrl = Brand<string, "PullRequestUrl">;
export type PullNumber = Brand<number, "PullNumber">;
export type CommitSha = Brand<string, "CommitSha">;
export type RepoPath = Brand<string, "RepoPath">;
export type PullTitle = Brand<string, "PullTitle">;
export type PullBody = Brand<string, "PullBody">;
export type PullRequestText = Brand<Readonly<{ title: PullTitle; body: PullBody }>, "PullRequestText">;

export type Push = Brand<Readonly<{ remote: RemoteUrl; refspec: Refspec }>, "Push">;
export type Change = Brand<Readonly<{ path: RepoPath; link: Text | undefined; added: Text }>, "Change">;
export type PushRejection = Readonly<
  | { reason: "no-change" }
  | { reason: "forbidden-path" | "outside-link" | "secret" | "conflict-marker"; path: RepoPath }
>;

export type CheckState = Brand<"success" | "failure" | "pending", "CheckState">;
export type ChecksResult = "passed" | "failed" | "pending" | "missing";
export type PullState = Brand<"OPEN" | "CLOSED" | "MERGED", "PullState">;
export type PullRequest = Brand<
  Readonly<{
    url: Text;
    number: PullNumber;
    state: PullState;
    base: Text;
    branch: Text;
    head: CommitSha;
    fork: Flag;
    conflicting: Flag;
    checks: readonly CheckState[];
  }>,
  "PullRequest"
>;
export type Standing = "foreign" | "merged" | "closed" | "conflict" | ChecksResult;
export type Merge = Brand<Readonly<{ repository: RepositorySlug; number: PullNumber; head: CommitSha }>, "Merge">;
export type MergeRejection = Exclude<Standing, "passed"> | "head-changed" | "merged-elsewhere";

const REPOSITORY = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/;
const BRANCH = /^factory\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const BASE = "main";
const MAX_TITLE_CHARS = 200;

const FORBIDDEN_DIRECTORIES = new Set([".github", ".claude", ".git", ".factory"]);
const FORBIDDEN_FILES = new Set(["claude.md", ".mcp.json", ".gitattributes", ".gitmodules"]);
const CONFLICT_MARKER = /^(?:<{7}|>{7})(?: |$)/m;
const SECRETS = [
  /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/,
  /\bgh[pousr]_[A-Za-z0-9]{36}/,
  /\bgithub_pat_[A-Za-z0-9_]{22}/,
  /\bsk-[A-Za-z0-9_-]{32}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10}/,
  /\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\./,
];

const sameText = (left: unknown, right: unknown) => String(left).toLowerCase() === String(right).toLowerCase();

const slugOf = (repository: Repository) => `${repository.owner}/${repository.name}` as RepositorySlug;

export const Repository = {
  parse(input: unknown): Result<Repository, Malformed> {
    const found = typeof input === "string" ? REPOSITORY.exec(input) : null;
    const [, owner, name] = found ?? [];
    if (owner === undefined || name === undefined || name === "." || name === "..") return Result.err("malformed");
    return Result.ok({ owner, name } as Repository);
  },
  matches(repository: Repository, input: unknown) {
    const parsed = Repository.parse(input);
    return parsed.ok && sameText(slugOf(parsed.value), slugOf(repository));
  },
  slug: slugOf,
  remote(repository: Repository): RemoteUrl {
    return `https://github.com/${slugOf(repository)}.git` as RemoteUrl;
  },
};

export const FactoryBranch = {
  of(task: TaskId, slot: SlotId): FactoryBranch {
    return `factory/${task}-${slot}` as FactoryBranch;
  },
  parse(input: unknown): Result<FactoryBranch, Malformed> {
    return typeof input === "string" && BRANCH.test(input) ? Result.ok(input as FactoryBranch) : Result.err("malformed");
  },
};

export const PullRequestUrl = {
  within(repository: Repository, input: unknown): Result<PullRequestUrl, "foreign"> {
    const value = String(input);
    const prefix = `https://github.com/${slugOf(repository)}/pull/`;
    const inside = sameText(value.slice(0, prefix.length), prefix) && /^[0-9]+$/.test(value.slice(prefix.length));
    return inside ? Result.ok(value as PullRequestUrl) : Result.err("foreign");
  },
  listed(repository: Repository, body: unknown): Result<PullRequestUrl | undefined, Malformed> {
    const json = Json.parse(body);
    const parsed = json.ok ? Json.list(json.value, listedPull) : json;
    if (!parsed.ok) return parsed;
    for (const { url, isCrossRepository } of parsed.value) {
      const own = PullRequestUrl.within(repository, url);
      if (!isCrossRepository && own.ok) return own;
    }
    return Result.ok(undefined);
  },
};

export const PullRequestText = {
  of(task: TaskId, name: Text, summary: Reason, verification: Reason): Result<PullRequestText, "secret"> {
    const heading = DisplayText.line(name).trim().slice(0, MAX_TITLE_CHARS);
    const title = heading === "" ? String(task) : heading;
    const body = [
      "🤖 maat の Software Factory が作成した PR です。",
      "",
      `タスク: ${task}`,
      "",
      "## 概要",
      "",
      summary,
      "",
      "## 検証",
      "",
      verification,
    ].join("\n");
    if (SECRETS.some((secret) => secret.test(`${title}\n${body}`))) return Result.err("secret");
    return Result.ok({ title, body } as PullRequestText);
  },
};

export const CommitSha = {
  parse(input: unknown): Result<CommitSha, Malformed> {
    return typeof input === "string" && SHA.test(input) ? Result.ok(input as CommitSha) : Result.err("malformed");
  },
};

const checkState = (value: unknown): Result<CheckState, Malformed> => {
  const fields = Fields.parse(value);
  if (!fields.ok) return fields;
  const { status, conclusion, state } = fields.value;
  if (status !== undefined) {
    if (status !== "COMPLETED") return Result.ok("pending" as CheckState);
    return Result.ok((conclusion === "SUCCESS" ? "success" : "failure") as CheckState);
  }
  if (state === "PENDING" || state === "EXPECTED") return Result.ok("pending" as CheckState);
  return Result.ok((state === "SUCCESS" ? "success" : "failure") as CheckState);
};

const pullState = (value: unknown): Result<PullState, Malformed> =>
  value === "OPEN" || value === "CLOSED" || value === "MERGED" ? Result.ok(value as PullState) : Result.err("malformed");

type ListedShape = Readonly<{ url: Text; isCrossRepository: Flag }>;
const listedPull = record<ListedShape, ListedShape>({ url: Text.parse, isCrossRepository: Flag.parse });

type PullShape = Readonly<{
  url: Text;
  number: Natural;
  state: PullState;
  baseRefName: Text;
  headRefName: Text;
  headRefOid: CommitSha;
  isCrossRepository: Flag;
  mergeable: Text;
  statusCheckRollup: readonly CheckState[] | undefined;
}>;

const pullShape = record<PullShape, PullShape>({
  url: Text.parse,
  number: Natural.parse,
  state: pullState,
  baseRefName: Text.parse,
  headRefName: Text.parse,
  headRefOid: CommitSha.parse,
  isCrossRepository: Flag.parse,
  mergeable: Text.parse,
  statusCheckRollup: optional(list(checkState)),
});

export const PullRequest = {
  parse(body: unknown): Result<PullRequest, Malformed> {
    const json = Json.parse(body);
    if (!json.ok) return json;
    const parsed = pullShape(json.value);
    if (!parsed.ok) return parsed;
    const given = parsed.value;
    return Result.ok({
      url: given.url,
      number: given.number as unknown as PullNumber,
      state: given.state,
      base: given.baseRefName,
      branch: given.headRefName,
      head: given.headRefOid,
      fork: given.isCrossRepository,
      conflicting: (String(given.mergeable) === "CONFLICTING") as unknown as Flag,
      checks: given.statusCheckRollup ?? [],
    } as PullRequest);
  },
};

const checksOf = (checks: readonly CheckState[]): ChecksResult => {
  if (checks.length === 0) return "missing";
  if (checks.includes("failure" as CheckState)) return "failed";
  return checks.every((check) => check === "success") ? "passed" : "pending";
};

const escapes = (path: RepoPath, link: Text) => {
  if (link.startsWith("/")) return true;
  let depth = path.split("/").length - 1;
  let descended = false;
  for (const part of link.split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") {
      descended = true;
      depth += 1;
      continue;
    }
    if (descended || depth === 0) return true;
    depth -= 1;
  }
  return false;
};

const forbidden = (path: RepoPath) => {
  const parts = path.toLowerCase().split("/");
  if (parts.some((part) => part === "" || part === ".." || FORBIDDEN_DIRECTORIES.has(part))) return true;
  return FORBIDDEN_FILES.has(parts.at(-1) ?? "");
};

const objection = (change: Change): PushRejection | undefined => {
  const { path, link, added } = change;
  if (forbidden(path)) return { reason: "forbidden-path", path };
  if (link !== undefined && escapes(path, link)) return { reason: "outside-link", path };
  if (SECRETS.some((secret) => secret.test(added))) return { reason: "secret", path };
  if (CONFLICT_MARKER.test(added)) return { reason: "conflict-marker", path };
  return undefined;
};

type ChangeShape = Readonly<{ path: Text; link: Text | undefined; added: Text }>;
const changeShape = record<ChangeShape, ChangeShape>({ path: Text.parse, link: optional(Text.parse), added: Text.parse });

export const Change = {
  parse(value: unknown): Result<Change, Malformed> {
    return changeShape(value) as Result<unknown, Malformed> as Result<Change, Malformed>;
  },
};

export const Delivery = {
  push(repository: Repository, branch: FactoryBranch, changes: readonly Change[]): Result<Push, PushRejection> {
    if (changes.length === 0) return Result.err({ reason: "no-change" });
    for (const change of changes) {
      const found = objection(change);
      if (found !== undefined) return Result.err(found);
    }
    return Result.ok({
      remote: Repository.remote(repository),
      refspec: `HEAD:refs/heads/${branch}` as Refspec,
    } as Push);
  },

  standing(repository: Repository, branch: FactoryBranch, pull: PullRequest): Standing {
    const own = PullRequestUrl.within(repository, pull.url).ok;
    if (!own || pull.fork || String(pull.base) !== BASE || String(pull.branch) !== branch) return "foreign";
    if (pull.state === "MERGED") return "merged";
    if (pull.state === "CLOSED") return "closed";
    if (pull.conflicting) return "conflict";
    return checksOf(pull.checks);
  },

  merge(repository: Repository, branch: FactoryBranch, pull: PullRequest, accepted: CommitSha): Result<Merge, MergeRejection> {
    const standing = Delivery.standing(repository, branch, pull);
    if (standing === "foreign" || standing === "closed") return Result.err(standing);
    if (standing === "merged") return Result.err(pull.head === accepted ? standing : "merged-elsewhere");
    if (pull.head !== accepted) return Result.err("head-changed");
    if (standing !== "passed") return Result.err(standing);
    return Result.ok({ repository: slugOf(repository), number: pull.number, head: accepted } as Merge);
  },
};
