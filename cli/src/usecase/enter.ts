import { readHidden, readPiped, type Terminal } from "../adapter/terminal.ts";
import { Reading, type Input } from "../domain/entry.ts";
import { Failure, Message } from "../domain/failure.ts";
import { Flag } from "../domain/json.ts";
import { Result } from "../domain/result.ts";

export type Keyboard = Terminal & Readonly<{ isTTY?: boolean }>;
export type Enter = (page: string) => Promise<Result<string | undefined, Failure>>;

const usage = (text: string) => Result.err(Failure.of("usage", Message.of(text)));

export function entryFrom(given: Input, input: Keyboard, note: (text: string) => void): Result<Enter, Failure> {
  const terminal = Flag.parse(input.isTTY === true);
  const reading = terminal.ok ? Reading.choose(given, terminal.value) : terminal;
  if (!reading.ok) {
    return usage("端末では --token-stdin を使えません。値が画面に表示されます。--token-stdin を付けずに実行するか、値をパイプで渡してください");
  }
  const chosen = reading.value;
  return Result.ok(async (page) => {
    if (chosen === "skip") return Result.ok(undefined);
    if (chosen === "pipe") {
      const text = (await readPiped(input)).trim();
      return text === "" ? usage("標準入力にアクセストークンがありません") : Result.ok(text);
    }
    note(`アクセストークンを発行する画面: ${page}\nアクセストークン（入力は表示しません。Enter で省略します）: `);
    const typed = await readHidden(input);
    note("\n");
    if (!typed.ok) return typed;
    return Result.ok(typed.value.trim() === "" ? undefined : typed.value);
  });
}
