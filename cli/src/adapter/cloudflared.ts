import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { AccessToken, LoginUrl } from "../domain/auth.ts";
import { Failure, Message, type FailureCategory } from "../domain/failure.ts";
import { Result } from "../domain/result.ts";
import type { Origin } from "../domain/target.ts";

const TOKEN_TIMEOUT_MS = 60_000;

const failed = (category: FailureCategory, text: string) => Result.err(Failure.of(category, Message.of(text)));
const missing = () => failed("failed", "cloudflared が見つかりません。brew install cloudflared でインストールしてください");
const loginRequired = (origin: Origin) =>
  failed("login-required", `ログインが必要です。maatctl login --url ${origin} を実行してください`);

const codeOf = (error: Error) => ("code" in error ? error.code : undefined);

// execFile のエラーは子プロセスの出力を含むので、そのまま表示も再送出もしない
export function accessToken(origin: Origin): Promise<Result<AccessToken, Failure>> {
  return new Promise((resolve) => {
    execFile("cloudflared", ["access", "token", `-app=${origin}`], { timeout: TOKEN_TIMEOUT_MS }, (error, stdout) => {
      if (error) return resolve(codeOf(error) === "ENOENT" ? missing() : loginRequired(origin));
      const token = AccessToken.parse(stdout);
      resolve(token.ok ? token : loginRequired(origin));
    });
  });
}

export function accessLogin(origin: Origin, notify: (url: LoginUrl) => void): Promise<Result<void, Failure>> {
  return new Promise((resolve) => {
    const child = spawn("cloudflared", ["access", "login", "--quiet", origin], { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.resume();
    createInterface({ input: child.stderr }).on("line", (line) => {
      const url = LoginUrl.parse(line);
      if (url.ok) notify(url.value);
    });
    child.on("error", (error) => {
      resolve(codeOf(error) === "ENOENT" ? missing() : failed("failed", "cloudflared を実行できません"));
    });
    child.on("close", (status) => {
      resolve(status === 0 ? Result.ok(undefined) : failed("failed", `cloudflared でのログインに失敗しました（終了コード ${status}）`));
    });
  });
}
