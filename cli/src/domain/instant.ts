import type { Brand } from "./brand.ts";
import { Natural, type Malformed } from "./json.ts";
import type { Result } from "./result.ts";

export type Instant = Brand<number, "Instant">;
export type Span = Brand<number, "Span">;

const MINUTE = 60_000;

export const Span = {
  minutes(value: unknown): Span {
    return (Number(value) * MINUTE) as Span;
  },
};

export const Instant = {
  parse(value: unknown): Result<Instant, Malformed> {
    return Natural.parse(value) as Result<unknown, Malformed> as Result<Instant, Malformed>;
  },
  after(at: Instant, span: Span): Instant {
    return (at + span) as Instant;
  },
  reached(now: Instant, due: Instant) {
    return now >= due;
  },
};
