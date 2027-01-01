import { createHash } from "node:crypto";
import { Sha256, SourceFile, type SourceName, type SourceText } from "../domain/sources.ts";

export function sourceFile(name: SourceName, text: SourceText): SourceFile {
  const digest = Sha256.parse(createHash("sha256").update(text, "utf8").digest("hex"));
  if (!digest.ok) throw new Error("sha256");
  return SourceFile.of(name, text, digest.value);
}
