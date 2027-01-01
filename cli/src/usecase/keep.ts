import type { Failure } from "../domain/failure.ts";
import type { Result } from "../domain/result.ts";

export type Keeping<T> = Readonly<{
  extend: () => Promise<Result<T, Failure>>;
  extended: (value: T) => void;
  missed: (failure: Failure) => void;
  wait: () => Promise<unknown>;
}>;

export async function keep<T>(keeping: Keeping<T>): Promise<Result<never, Failure>> {
  let missedLast = false;
  for (;;) {
    const result = await keeping.extend();
    if (result.ok) keeping.extended(result.value);
    else if (result.error.duration === "lasting" || missedLast) return result;
    else keeping.missed(result.error);
    missedLast = !result.ok;
    await keeping.wait();
  }
}
