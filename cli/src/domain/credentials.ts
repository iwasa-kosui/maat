import type { Brand } from "./brand.ts";
import { Fields, Json, type Malformed } from "./json.ts";
import { ProjectId } from "./project-id.ts";
import { Result } from "./result.ts";
import { Target, type Origin } from "./target.ts";

export type MaatToken = Brand<string, "MaatToken">;
export type Purpose = "user" | "supervisor";
export type TokenSource = "environment" | "saved";
export type Bearer = Brand<Readonly<{ token: MaatToken; source: TokenSource; purpose: Purpose }>, "Bearer">;
export type Held = Readonly<Partial<Record<Purpose, MaatToken>>>;
export type Credentials = Brand<Readonly<{ tokens: ReadonlyMap<Origin, Held> }>, "Credentials">;
export type CredentialsRecord = Brand<
  Readonly<{ version: 1; tokens: Readonly<Partial<Record<Origin, Held>>> }>,
  "CredentialsRecord"
>;
export type Holder = Brand<
  Readonly<{ kind: "person" }> | Readonly<{ kind: "agent"; project: ProjectId }>,
  "Holder"
>;
export type Fit = "fits" | "limited" | "unfit";

const VALUE = /^maat_pat_[A-Za-z0-9_-]{43}$/;
const VERSION = 1;
const PURPOSES: readonly Purpose[] = ["user", "supervisor"];
const malformed = Result.err<Malformed>("malformed");

const of = (tokens: ReadonlyMap<Origin, Held>) => ({ tokens }) as Credentials;

export const MaatToken = {
  parse(input: unknown): Result<MaatToken, Malformed> {
    const value = String(input).trim();
    return VALUE.test(value) ? Result.ok(value as MaatToken) : malformed;
  },

  fromEnvironment(value: unknown, target: Origin, named: Origin | undefined): Result<MaatToken | undefined, Malformed> {
    if (value === undefined || value === "" || named !== target) return Result.ok(undefined);
    return MaatToken.parse(value);
  },
};

export const Bearer = {
  of(token: MaatToken, source: TokenSource, purpose: Purpose): Bearer {
    return { token, source, purpose } as Bearer;
  },
};

function parseHeld(input: unknown): Result<Held, Malformed> {
  const fields = Fields.parse(input);
  if (!fields.ok) return fields;
  const entries = Object.entries(fields.value);
  const held: [Purpose, MaatToken][] = [];
  for (const [name, value] of entries) {
    const purpose = PURPOSES.find((known) => known === name);
    const token = MaatToken.parse(value);
    if (purpose === undefined || !token.ok) return malformed;
    held.push([purpose, token.value]);
  }
  return held.length === 0 ? malformed : Result.ok(Object.fromEntries(held) as Held);
}

function parseTokens(input: unknown): Result<Credentials, Malformed> {
  const fields = Fields.parse(input);
  if (!fields.ok) return fields;
  const tokens = new Map<Origin, Held>();
  for (const [origin, value] of Object.entries(fields.value)) {
    const target = Target.parse(origin);
    const held = parseHeld(value);
    if (!target.ok || target.value.origin !== origin || !held.ok) return malformed;
    tokens.set(target.value.origin, held.value);
  }
  return Result.ok(of(tokens));
}

export const Credentials = {
  empty(): Credentials {
    return of(new Map());
  },

  parse(body: unknown): Result<Credentials, Malformed> {
    const json = Json.parse(body);
    const fields = json.ok ? Fields.parse(json.value) : json;
    if (!fields.ok || fields.value.version !== VERSION) return malformed;
    return parseTokens(fields.value.tokens);
  },

  tokenFor(credentials: Credentials, origin: Origin, purpose: Purpose): MaatToken | undefined {
    return credentials.tokens.get(origin)?.[purpose];
  },

  remember(credentials: Credentials, origin: Origin, purpose: Purpose, token: MaatToken): Credentials {
    const held = { ...credentials.tokens.get(origin), [purpose]: token } as Held;
    return of(new Map([...credentials.tokens, [origin, held]]));
  },

  forget(credentials: Credentials, origin: Origin, purpose: Purpose): Credentials {
    const kept = Object.entries(credentials.tokens.get(origin) ?? {}).filter(([name]) => name !== purpose);
    const others = [...credentials.tokens].filter(([held]) => held !== origin);
    if (kept.length === 0) return of(new Map(others));
    return of(new Map([...others, [origin, Object.fromEntries(kept) as Held]]));
  },

  toRecord(credentials: Credentials): CredentialsRecord {
    return { version: VERSION, tokens: Object.fromEntries(credentials.tokens) } as CredentialsRecord;
  },
};

export const Holder = {
  confirmed(body: unknown): Result<Holder, Malformed> {
    const json = Json.parse(body);
    const fields = json.ok ? Fields.parse(json.value) : json;
    if (!fields.ok || fields.value.status !== "signed_in") return malformed;
    const credential = Fields.parse(fields.value.credential);
    if (!credential.ok) return credential;
    if (credential.value.kind === "person") return Result.ok({ kind: "person" } as Holder);
    const project = ProjectId.parse(credential.value.project);
    return credential.value.kind === "agent" && project.ok
      ? Result.ok({ kind: "agent", project: project.value } as Holder)
      : malformed;
  },

  admits(holder: Holder, purpose: Purpose): Fit {
    if (purpose === "supervisor") return holder.kind === "agent" ? "fits" : "unfit";
    return holder.kind === "person" ? "fits" : "limited";
  },
};
