import module from "../build/maat.wasm";
import { instantiate } from "./wasm.js";

export function rosterRules() {
  let members;
  const decoder = new TextDecoder();
  const host = {
    respond: (status, headers, body) => { members = status === 200 ? JSON.parse(decoder.decode(body)).members : null; },
  };
  const instance = instantiate(module, host);
  const ask = (call) => {
    members = undefined;
    call();
    if (members === undefined) throw new Error("wasm が応答を返しませんでした");
    return members;
  };
  return Object.freeze({
    founded: (creator) => ask(() => instance.found(JSON.stringify({ creator }))),
    adopted: (recorded, owner) => ask(() => instance.adopt(JSON.stringify({ recorded, owner }))),
  });
}
