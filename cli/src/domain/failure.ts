import type { Brand } from "./brand.ts";

export type FailureCategory = "failed" | "usage" | "login-required" | "conflict";
export type Message = Brand<string, "Message">;
export type ExitCode = Brand<number, "ExitCode">;
export type Duration = "temporary" | "lasting";
export type Failure = Brand<Readonly<{ category: FailureCategory; message: Message; duration: Duration }>, "Failure">;

const EXIT_CODES = { failed: 1, usage: 2, "login-required": 3, conflict: 4 } as const;

export const Message = {
  of(value: unknown): Message {
    return String(value) as Message;
  },
};

export const Failure = {
  of(category: FailureCategory, message: Message, duration: Duration = "lasting"): Failure {
    return { category, message, duration } as Failure;
  },
  exitCode(failure: Failure): ExitCode {
    return EXIT_CODES[failure.category] as ExitCode;
  },
};
