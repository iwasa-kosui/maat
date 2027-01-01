import { readDirectory, writeDirectory } from "../adapter/files.ts";
import { Failure, Message } from "../domain/failure.ts";
import { Settlement, type PushPlan } from "../domain/push.ts";
import { Result } from "../domain/result.ts";
import type { Review } from "./review.ts";

export type Sending = Extract<PushPlan, { kind: "send" }>;

const afterSending = (cause: Failure) =>
  Result.err(
    Failure.of(
      cause.category,
      Message.of(`送信は完了しましたが、手元の更新に失敗しました。maatctl diff で確認してください\n${cause.message}`),
    ),
  );

export async function send(review: Review, plan: Sending, guidance: Message): Promise<Result<Settlement, Failure>> {
  const { api, manifest, local, directory } = review;
  const sent = await api.putSources(manifest.project, plan.files, plan.expected);
  if (!sent.ok) {
    if (sent.error.category !== "conflict") return sent;
    return Result.err(Failure.of("conflict", Message.of(`サーバーの内容が更新されたため送信していません。\n${guidance}`)));
  }
  const server = await api.sources(manifest.project);
  if (!server.ok) return afterSending(server.error);
  const current = await readDirectory(directory);
  if (!current.ok) return afterSending(current.error);
  const settlement = Settlement.after({
    manifest,
    sent: local,
    current: current.value.local,
    server: server.value.sources,
    version: server.value.version,
  });
  if (settlement.kind === "update") {
    const written = await writeDirectory(directory, settlement.writes, settlement.manifest);
    if (!written.ok) return afterSending(written.error);
  }
  return Result.ok(settlement);
}
