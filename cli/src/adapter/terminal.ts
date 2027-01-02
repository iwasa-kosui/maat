import { Failure, Message } from "../domain/failure.ts";
import { Result } from "../domain/result.ts";

export type Terminal = NodeJS.ReadableStream & Readonly<{ setRawMode: (raw: boolean) => unknown }>;

const ENDS = new Set(["\r", "\n", "\u0004"]);
const ERASES = new Set(["\u007f", "\b"]);
const INTERRUPT = "\u0003";

export function readHidden(input: Terminal): Promise<Result<string, Failure>> {
  return new Promise((resolve) => {
    let typed = "";
    const finish = (result: Result<string, Failure>) => {
      input.removeListener("data", take);
      input.removeListener("end", end);
      input.setRawMode(false);
      input.pause();
      resolve(result);
    };
    const end = () => finish(Result.ok(typed));
    const take = (chunk: Buffer | string) => {
      for (const character of String(chunk)) {
        if (character === INTERRUPT) return finish(Result.err(Failure.of("failed", Message.of("中止しました"))));
        if (ENDS.has(character)) return end();
        typed = ERASES.has(character) ? typed.slice(0, -1) : typed + character;
      }
    };
    input.setRawMode(true);
    input.on("data", take);
    input.on("end", end);
    input.resume();
  });
}

export async function readPiped(input: NodeJS.ReadableStream): Promise<string> {
  const chunks: string[] = [];
  for await (const chunk of input) chunks.push(String(chunk));
  return chunks.join("");
}
