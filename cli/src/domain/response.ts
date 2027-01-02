import type { Brand } from "./brand.ts";
import type { Bearer } from "./credentials.ts";
import { Fields, Json, Text } from "./json.ts";
import { DisplayText } from "./text.ts";
import type { Target } from "./target.ts";

export type HttpStatus = Brand<number, "HttpStatus">;
export type Verdict = Brand<
  | Readonly<{ kind: "accepted" }>
  | Readonly<{ kind: "login-required" }>
  | Readonly<{ kind: "token-rejected"; bearer: Bearer }>
  | Readonly<{ kind: "forbidden"; detail: DisplayText }>
  | Readonly<{ kind: "redirected"; status: HttpStatus }>
  | Readonly<{ kind: "conflict"; detail: DisplayText }>
  | Readonly<{ kind: "unreadable"; detail: DisplayText }>
  | Readonly<{ kind: "rejected"; status: HttpStatus; detail: DisplayText; outcome: "not-applied" | "unknown" }>,
  "Verdict"
>;

export type Answer = Readonly<{
  target: Target;
  expected: HttpStatus;
  status: HttpStatus;
  location: unknown;
  contentType: unknown;
  body: unknown;
  bearer?: Bearer | undefined;
}>;

const LOGIN_PATH = "/cdn-cgi/access/login";
const MAX_DETAIL_CHARS = 500;
const STORAGE_FULL = 507;

export const HttpStatus = {
  of(value: unknown): HttpStatus {
    return Number(value) as HttpStatus;
  },
};

function toLoginPage(location: unknown, target: Target) {
  if (typeof location !== "string") return false;
  try {
    return new URL(location, target.origin).pathname.startsWith(LOGIN_PATH);
  } catch {
    return false;
  }
}

function explanation(contentType: unknown, body: unknown) {
  const type = String(contentType ?? "").toLowerCase();
  if (type.startsWith("text/plain")) return { code: undefined, detail: DisplayText.line(String(body).slice(0, MAX_DETAIL_CHARS)) };
  const json = Json.parse(body);
  const fields = json.ok ? Fields.parse(json.value) : json;
  const error = fields.ok ? Text.parse(fields.value.error) : undefined;
  const code = fields.ok ? Text.parse(fields.value.code) : undefined;
  return {
    code: code?.ok ? code.value : undefined,
    detail: DisplayText.line(error?.ok ? error.value.slice(0, MAX_DETAIL_CHARS) : ""),
  };
}

export const Verdict = {
  of(answer: Answer): Verdict {
    const { target, expected, status, location, contentType, body, bearer } = answer;
    if (status === expected) return { kind: "accepted" } as Verdict;
    if (status === 401 && bearer !== undefined) return { kind: "token-rejected", bearer } as Verdict;
    if (status === 401 || (status === 302 && toLoginPage(location, target))) return { kind: "login-required" } as Verdict;
    if (status >= 300 && status < 400) return { kind: "redirected", status } as Verdict;
    const { code, detail } = explanation(contentType, body);
    if (status === 403) return { kind: "forbidden", detail } as Verdict;
    if (status === 409 && code === "conflict") return { kind: "conflict", detail } as Verdict;
    if (status === 422 && code === "unreadable") return { kind: "unreadable", detail } as Verdict;
    const outcome = status >= 400 && (status < 500 || status === STORAGE_FULL) ? "not-applied" : "unknown";
    return { kind: "rejected", status, detail, outcome } as Verdict;
  },
};
