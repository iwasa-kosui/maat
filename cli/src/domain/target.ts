import type { Brand } from "./brand.ts";
import { Result } from "./result.ts";

export type Origin = Brand<string, "Origin">;
export type Target = Brand<
  Readonly<{ kind: "access"; origin: Origin }> | Readonly<{ kind: "local"; origin: Origin }>,
  "Target"
>;
export type TargetRejection = "invalid" | "scheme" | "insecure-http" | "userinfo" | "path";
export type ConnectionRejection = TargetRejection | "unspecified" | "differs-from-record";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

const given = (value: unknown) => value !== undefined && value !== "";

export const Target = {
  parse(input: unknown): Result<Target, TargetRejection> {
    let url: URL;
    try {
      url = new URL(String(input));
    } catch {
      return Result.err("invalid");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return Result.err("scheme");
    if (url.username !== "" || url.password !== "") return Result.err("userinfo");
    if (url.pathname !== "/" || url.search !== "" || url.hash !== "") return Result.err("path");
    const origin = url.origin as Origin;
    if (url.protocol === "https:") return Result.ok({ kind: "access", origin } as Target);
    if (!LOCAL_HOSTS.has(url.hostname)) return Result.err("insecure-http");
    return Result.ok({ kind: "local", origin } as Target);
  },

  named(sources: Readonly<{ flag?: unknown; environment?: unknown }>): Origin | undefined {
    const parsed = Target.parse(sources.flag ?? sources.environment);
    return parsed.ok ? parsed.value.origin : undefined;
  },

  resolve(sources: Readonly<{ flag?: unknown; recorded?: Target | undefined; environment?: unknown }>): Result<Target, ConnectionRejection> {
    const { flag, recorded, environment } = sources;
    if (flag !== undefined) {
      const parsed = Target.parse(flag);
      if (!parsed.ok || recorded === undefined || parsed.value.origin === recorded.origin) return parsed;
      return Result.err("differs-from-record");
    }
    if (recorded !== undefined) return Result.ok(recorded);
    return given(environment) ? Target.parse(environment) : Result.err("unspecified");
  },
};
