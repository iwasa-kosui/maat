import { Failure, Message } from "../domain/failure.ts";
import { Result } from "../domain/result.ts";
import { Target, type ConnectionRejection } from "../domain/target.ts";

export type Locator = Readonly<{ flag: string | undefined; environment: string | undefined }>;

const REASONS: Readonly<Record<ConnectionRejection, string>> = {
  unspecified: "接続先がありません。--url か環境変数 MAAT_URL を指定してください",
  "differs-from-record": "--url の接続先がディレクトリの記録と一致しません",
  invalid: "接続先の URL を解釈できません",
  scheme: "接続先には https の URL を指定してください",
  "insecure-http": "http の接続先は localhost と 127.0.0.1 に限ります",
  userinfo: "接続先の URL にユーザー名やパスワードは指定できません",
  path: "接続先の URL にはパス・クエリ・フラグメントを指定できません",
};

export function connectionTo(locator: Locator, recorded?: Target): Result<Target, Failure> {
  const { flag, environment } = locator;
  const resolved = Target.resolve({ flag, environment, recorded });
  return resolved.ok ? resolved : Result.err(Failure.of("usage", Message.of(REASONS[resolved.error])));
}
