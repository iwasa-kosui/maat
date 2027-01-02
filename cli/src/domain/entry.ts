import type { Brand } from "./brand.ts";
import type { Flag } from "./json.ts";
import { Result } from "./result.ts";

export type Input = "terminal" | "stdin";
export type Reading = Brand<"prompt" | "pipe" | "skip", "Reading">;

const reading = (value: "prompt" | "pipe" | "skip") => Result.ok(value as Reading);

export const Reading = {
  choose(input: Input, terminal: Flag): Result<Reading, "echoed"> {
    if (input === "stdin") return terminal ? Result.err("echoed") : reading("pipe");
    return reading(terminal ? "prompt" : "skip");
  },
};
