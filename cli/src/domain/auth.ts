import type { Brand } from "./brand.ts";
import { Result } from "./result.ts";

export type AccessToken = Brand<string, "AccessToken">;
export type TokenRejection = "empty" | "malformed";
export type LoginUrl = Brand<string, "LoginUrl">;
export type Redacted = Brand<string, "Redacted">;

const COMPACT_JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const JWT_INSIDE = /eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\./;

export const AccessToken = {
  // 期限切れの cloudflared は終了コード 0 で何も出力しないため、空の出力を未ログインとして扱う
  parse(stdout: unknown): Result<AccessToken, TokenRejection> {
    const value = String(stdout).trim();
    if (value === "") return Result.err("empty");
    return COMPACT_JWT.test(value) ? Result.ok(value as AccessToken) : Result.err("malformed");
  },

  redact(token: AccessToken | undefined, text: unknown): Redacted {
    const value = String(text);
    return (token ? value.replaceAll(token, "[省略]") : value) as Redacted;
  },
};

export const LoginUrl = {
  // cloudflared の出力はトークンを含みうるので、ログイン用の URL だけの行を表示する
  parse(line: unknown): Result<LoginUrl, "hidden"> {
    const value = String(line).trim();
    return /^https:\/\/[^\s\p{Cc}]+$/u.test(value) && !JWT_INSIDE.test(value) ? Result.ok(value as LoginUrl) : Result.err("hidden");
  },
};
