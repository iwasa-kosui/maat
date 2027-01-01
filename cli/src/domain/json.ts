import type { Brand } from "./brand.ts";
import { Result } from "./result.ts";

export type Malformed = "malformed";
export type Fields = Brand<Readonly<Record<PropertyKey, unknown>>, "Fields">;
export type Text = Brand<string, "Text">;
export type Natural = Brand<number, "Natural">;
export type Flag = Brand<boolean, "Flag">;
export type Parser<T> = (value: unknown) => Result<T, Malformed>;
export type Parsers<S> = Readonly<{ [K in keyof S]: Parser<S[K]> }>;

const malformed = Result.err<Malformed>("malformed");

export const Fields = {
  parse(value: unknown): Result<Fields, Malformed> {
    return typeof value === "object" && value !== null && !Array.isArray(value) ? Result.ok(value as Fields) : malformed;
  },
};

export const Text = {
  parse(value: unknown): Result<Text, Malformed> {
    return typeof value === "string" ? Result.ok(value as Text) : malformed;
  },
};

export const Natural = {
  parse(value: unknown): Result<Natural, Malformed> {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? Result.ok(value as Natural) : malformed;
  },
};

export const Flag = {
  parse(value: unknown): Result<Flag, Malformed> {
    return typeof value === "boolean" ? Result.ok(value as Flag) : malformed;
  },
};

export const Json = {
  parse(body: unknown): Result<unknown, Malformed> {
    try {
      return Result.ok(JSON.parse(String(body)) as unknown);
    } catch {
      return malformed;
    }
  },

  list<T>(value: unknown, item: Parser<T>): Result<readonly T[], Malformed> {
    if (!Array.isArray(value)) return malformed;
    const parsed: T[] = [];
    for (const entry of value) {
      const one = item(entry);
      if (!one.ok) return one;
      parsed.push(one.value);
    }
    return Result.ok(parsed);
  },

  record<S>(value: unknown, parsers: Parsers<S>): Result<S, Malformed> {
    const fields = Fields.parse(value);
    if (!fields.ok) return fields;
    const parsed: [keyof S, unknown][] = [];
    for (const key of Reflect.ownKeys(parsers) as (keyof S)[]) {
      const one = parsers[key](fields.value[key]);
      if (!one.ok) return one;
      parsed.push([key, one.value]);
    }
    return Result.ok(Object.fromEntries(parsed) as S);
  },
};
