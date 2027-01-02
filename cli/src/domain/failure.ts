import type { Brand } from "./brand.ts";
import type { Flag } from "./json.ts";

export type FailureCategory =
  | "failed"
  | "usage"
  | "login-required"
  | "token-rejected"
  | "token-unreadable"
  | "token-unsuitable"
  | "conflict";
export type Message = Brand<string, "Message">;
export type ExitCode = Brand<number, "ExitCode">;
export type Duration = "temporary" | "lasting";
export type Failure = Brand<Readonly<{ category: FailureCategory; message: Message; duration: Duration }>, "Failure">;

const EXIT_CODES = {
  failed: 1,
  usage: 2,
  "login-required": 3,
  "token-rejected": 3,
  "token-unreadable": 1,
  "token-unsuitable": 2,
  conflict: 4,
} as const;

const NEEDS_LOGIN = new Set<FailureCategory>(["login-required", "token-rejected", "token-unreadable", "token-unsuitable"]);

export const Message = {
  of(value: unknown): Message {
    return String(value) as Message;
  },
};

export const Failure = {
  of(category: FailureCategory, message: Message, duration: Duration = "lasting"): Failure {
    return { category, message, duration } as Failure;
  },
  needsLogin(failure: Failure): Flag {
    return NEEDS_LOGIN.has(failure.category) as unknown as Flag;
  },
  exitCode(failure: Failure): ExitCode {
    return EXIT_CODES[failure.category] as ExitCode;
  },
};
