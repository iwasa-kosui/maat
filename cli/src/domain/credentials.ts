import type { Brand } from "./brand.ts";
import { Fields, Json, type Malformed } from "./json.ts";
import { ProjectId } from "./project-id.ts";
import { Result } from "./result.ts";
import { Target, type Origin } from "./target.ts";

export type MaatToken = Brand<string, "MaatToken">;
export type Credentials = Brand<Readonly<{ tokens: ReadonlyMap<Origin, MaatToken> }>, "Credentials">;
export type CredentialsRecord = Brand<
  Readonly<{ version: 1; tokens: Readonly<Partial<Record<Origin, MaatToken>>> }>,
  "CredentialsRecord"
>;
export type Holder = Brand<
  Readonly<{ kind: "person" }> | Readonly<{ kind: "agent"; project: ProjectId }>,
  "Holder"
>;

const VALUE = /^maat_pat_[A-Za-z0-9_-]{43}$/;
const VERSION = 1;
const malformed = Result.err<Malformed>("malformed");

const of = (tokens: ReadonlyMap<Origin, MaatToken>) => ({ tokens }) as Credentials;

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

function parseTokens(input: unknown): Result<Credentials, Malformed> {
  const fields = Fields.parse(input);
  if (!fields.ok) return fields;
  const tokens = new Map<Origin, MaatToken>();
  for (const [origin, value] of Object.entries(fields.value)) {
    const target = Target.parse(origin);
    const token = MaatToken.parse(value);
    if (!target.ok || target.value.origin !== origin || !token.ok) return malformed;
    tokens.set(target.value.origin, token.value);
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

  tokenFor(credentials: Credentials, origin: Origin): MaatToken | undefined {
    return credentials.tokens.get(origin);
  },

  remember(credentials: Credentials, origin: Origin, token: MaatToken): Credentials {
    return of(new Map([...credentials.tokens, [origin, token]]));
  },

  forget(credentials: Credentials, origin: Origin): Credentials {
    return of(new Map([...credentials.tokens].filter(([held]) => held !== origin)));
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
};
