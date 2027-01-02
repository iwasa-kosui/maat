import module from "../build/maat.wasm";
import { instantiate } from "./wasm.js";

function wire(account) {
  if (account.kind !== "user") return { user: null, credential: "", project: null };
  const { kind, project = null } = account.credential;
  return { user: account.user.id, credential: kind, project };
}

export function tokenManagement(account) {
  let status;
  instantiate(module, { respond: (found) => { status = found; } }).tokenManagement(JSON.stringify(wire(account)));
  if (status === undefined) throw new Error("wasm が応答を返しませんでした");
  return status;
}
