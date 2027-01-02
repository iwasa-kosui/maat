import type { Brand } from "./brand.ts";
import { Fields, Flag, Json, type Malformed } from "./json.ts";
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
export type Demand = Brand<"required" | "open", "Demand">;
export type Evidence = Brand<
  Readonly<
    | { kind: "open" }
    | { kind: "unreadable" }
    | { kind: "absent" }
    | { kind: "rejected" }
    | { kind: "accepted"; holder: Holder }
  >,
  "Evidence"
>;
export type Sending = "saved" | "nothing";
export type Usability = Brand<
  Readonly<
    | { kind: "usable"; sends: Sending }
    | { kind: "unusable"; reason: "unsaved" | "unreadable" | "rejected" | "person" }
    | { kind: "unusable"; reason: "other-project"; project: ProjectId }
  >,
  "Usability"
>;
export type Stored = Brand<
  Readonly<{ kind: "token"; token: MaatToken } | { kind: "absent" } | { kind: "unreadable" }>,
  "Stored"
>;
export type Trust = Brand<
  Readonly<{ kind: "unjudged" } | { kind: "judged"; stored: Stored; sends: Sending }>,
  "Trust"
>;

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

  fromEnvironment(
    value: unknown,
    purpose: Purpose,
    target: Origin,
    named: Origin | undefined,
  ): Result<MaatToken | undefined, Malformed> {
    if (purpose === "supervisor" || value === undefined || value === "" || named !== target) return Result.ok(undefined);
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

export const Demand = {
  required(): Demand {
    return "required" as Demand;
  },

  announced(body: unknown): Result<Demand, Malformed> {
    const json = Json.parse(body);
    const fields = json.ok ? Fields.parse(json.value) : json;
    if (!fields.ok || fields.value.status !== "signed_out") return malformed;
    const configured = Flag.parse(fields.value.configured);
    return configured.ok ? Result.ok((configured.value ? "required" : "open") as Demand) : configured;
  },
};

export const Evidence = {
  open(): Evidence {
    return { kind: "open" } as Evidence;
  },
  unreadable(): Evidence {
    return { kind: "unreadable" } as Evidence;
  },
  absent(): Evidence {
    return { kind: "absent" } as Evidence;
  },
  rejected(): Evidence {
    return { kind: "rejected" } as Evidence;
  },
  accepted(holder: Holder): Evidence {
    return { kind: "accepted", holder } as Evidence;
  },
};

const usable = (sends: Sending) => ({ kind: "usable", sends }) as Usability;
const unusable = (reason: "unsaved" | "unreadable" | "rejected" | "person") => ({ kind: "unusable", reason }) as Usability;

export const Usability = {
  judge(evidence: Evidence, project: ProjectId): Usability {
    switch (evidence.kind) {
      case "open":
        return usable("nothing");
      case "unreadable":
        return unusable("unreadable");
      case "absent":
        return unusable("unsaved");
      case "rejected":
        return unusable("rejected");
      case "accepted": {
        const { holder } = evidence;
        if (holder.kind === "person") return unusable("person");
        if (holder.project === project) return usable("saved");
        return { kind: "unusable", reason: "other-project", project: holder.project } as Usability;
      }
    }
  },
};

export const Stored = {
  of(token: MaatToken | undefined): Stored {
    return (token === undefined ? { kind: "absent" } : { kind: "token", token }) as Stored;
  },
  unreadable(): Stored {
    return { kind: "unreadable" } as Stored;
  },
};

const sameStored = (one: Stored, other: Stored) =>
  one.kind === "token" ? other.kind === "token" && one.token === other.token : one.kind === other.kind;

export const Trust = {
  none(): Trust {
    return { kind: "unjudged" } as Trust;
  },
  judged(stored: Stored, sends: Sending): Trust {
    return { kind: "judged", stored, sends } as Trust;
  },
  recall(trust: Trust, stored: Stored): Sending | undefined {
    return trust.kind === "judged" && sameStored(trust.stored, stored) ? trust.sends : undefined;
  },
};
