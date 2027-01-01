import type { Brand } from "./brand.ts";
import { Fields, type Malformed } from "./json.ts";
import { Result } from "./result.ts";

export const SOURCE_NAMES = ["decisions.maat", "rdra.maat", "plan.maat", "figures.maat"] as const;

export type SourceName = (typeof SOURCE_NAMES)[number];
export type SourceText = Brand<string, "SourceText">;
export type Sha256 = Brand<string, "Sha256">;
export type SourceFile = Brand<Readonly<{ name: SourceName; text: SourceText; digest: Sha256 }>, "SourceFile">;
export type SourceSet = Brand<Readonly<Partial<Record<SourceName, SourceFile>>>, "SourceSet">;
export type NamedText = Brand<Readonly<{ name: SourceName; text: SourceText }>, "NamedText">;
export type SourceRejection = Readonly<{ kind: Malformed }> | Readonly<{ kind: "unknown-name"; name: UnknownName }>;
export type UnknownName = Brand<string, "UnknownName">;

export const SourceName = {
  is(value: unknown): value is SourceName {
    return (SOURCE_NAMES as readonly unknown[]).includes(value);
  },
};

export const Sha256 = {
  parse(value: unknown): Result<Sha256, Malformed> {
    return typeof value === "string" && /^[0-9a-f]{64}$/.test(value) ? Result.ok(value as Sha256) : Result.err("malformed");
  },
};

export const SourceText = {
  // 対にならないサロゲートは UTF-8 で保存すると別の文字になり、ハッシュが一致しなくなる
  parse(value: unknown): Result<SourceText, Malformed> {
    return typeof value === "string" && !/\p{Cs}/u.test(value) ? Result.ok(value as SourceText) : Result.err("malformed");
  },
};

export const NamedText = {
  parseAll(input: unknown): Result<readonly NamedText[], SourceRejection> {
    const fields = Fields.parse(input);
    if (!fields.ok) return Result.err({ kind: "malformed" });
    const parsed: NamedText[] = [];
    for (const [name, value] of Object.entries(fields.value)) {
      if (!SourceName.is(name)) return Result.err({ kind: "unknown-name", name: name as UnknownName });
      const text = SourceText.parse(value);
      if (!text.ok) return Result.err({ kind: "malformed" });
      parsed.push({ name, text: text.value } as NamedText);
    }
    return Result.ok(parsed);
  },
};

export const SourceFile = {
  of(name: SourceName, text: SourceText, digest: Sha256): SourceFile {
    return { name, text, digest } as SourceFile;
  },
};

export const SourceSet = {
  of(files: readonly SourceFile[]): SourceSet {
    return Object.fromEntries(files.map((file) => [file.name, file])) as SourceSet;
  },

  files(set: SourceSet): readonly SourceFile[] {
    return SOURCE_NAMES.flatMap((name) => set[name] ?? []);
  },

  differing(left: SourceSet, right: SourceSet): readonly SourceName[] {
    return SOURCE_NAMES.filter((name) => left[name]?.digest !== right[name]?.digest);
  },
};
