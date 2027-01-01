import module from "../build/maat.wasm";
import { instantiate } from "./wasm.js";

export function permits(method, target, claims) {
  let status;
  const host = { respond: (found) => { status = found; } };
  instantiate(module, host).admit(JSON.stringify({ method, target, headers: [], claims }));
  return status === 204;
}
