// packages/worker/host.blood の Host と、文字列の受け渡しの約束を合わせる
const ALIGN = 16;
const ABSENT = -1;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const TIMED_OUT = -2;
export const FAILED = -3;

/**
 * wasm のインスタンスを1つ作る。host は packages/worker/host.blood の Host の実装。
 * trap の後の内部状態は信用できないので、例外が出たインスタンスは呼び出し側が捨てる。
 */
export function instantiate(module, host) {
  let memory;
  let staged = new Uint8Array(0);

  const bytes = (at, size) => new Uint8Array(memory.buffer, at >>> 0, size >>> 0);
  const text = (at, size) => decoder.decode(bytes(at, size));
  const stage = (value) => {
    if (value === null) return ABSENT;
    staged = typeof value === "string" ? encoder.encode(value) : value;
    return staged.length;
  };
  // 数値はそのまま状態の番号として返し、内容は take で渡す
  const settle = (value) => (typeof value === "number" ? value : stage(value));

  const env = {
    maat_host_take: (at, size) => bytes(at, size).set(staged.subarray(0, size >>> 0)),
    maat_host_read: (at, size) => stage(host.read(text(at, size))),
    maat_host_write: (name, nameSize, at, size) => host.write(text(name, nameSize), text(at, size)),
    maat_host_remove: (name, nameSize) => host.remove(text(name, nameSize)),
    maat_host_append: (name, nameSize, at, size) => host.append(text(name, nameSize), text(at, size)),
    maat_host_line: (name, nameSize, number) => stage(host.line(text(name, nameSize), Number(number))),
    maat_host_stamp: (name, nameSize) => BigInt(host.stamp(text(name, nameSize))),
    maat_host_reserve: () => (host.reserve() ? 1 : 0),
    maat_host_release: () => host.release(),
    maat_host_now: () => BigInt(host.now()),
    maat_host_today: () => stage(host.today()),
    maat_host_identifier: () => stage(host.identifier()),
    maat_host_recall: () => stage(host.recall()),
    maat_host_remember: (at, size) => host.remember(text(at, size)),
    maat_host_publish: (event, eventSize, at, size) => host.publish(text(event, eventSize), text(at, size)),
    maat_host_respond: (status, headers, headersSize, at, size) =>
      host.respond(status, JSON.parse(text(headers, headersSize)), bytes(at, size).slice()),
    maat_host_open: new WebAssembly.Suspending(async (endpoint, endpointSize, at, size) =>
      host.open(text(endpoint, endpointSize), text(at, size))),
    maat_host_chunk: new WebAssembly.Suspending(async () => settle(await host.chunk())),
    maat_host_failure: () => stage(host.failure()),
  };

  const { exports } = new WebAssembly.Instance(module, { env });
  memory = exports.memory;
  exports.__wasm_call_ctors();
  const lend = (inputs) => {
    const taken = [];
    const args = inputs.flatMap((input) => {
      const value = typeof input === "string" ? encoder.encode(input) : input;
      if (value.length === 0) return [0, 0];
      const at = exports.blood_alloc(value.length, ALIGN) >>> 0;
      if (at === 0) throw new Error("maat: wasm のメモリを確保できません");
      taken.push([at, value.length]);
      bytes(at, value.length).set(value);
      return [at, value.length];
    });
    return { args, free: () => taken.forEach(([at, size]) => exports.blood_free(at, size)) };
  };

  const call = (name, ...inputs) => {
    const { args, free } = lend(inputs);
    exports[name](...args);
    free();
  };

  return {
    exchange(setting, head, body) {
      const { args, free } = lend([setting, head, body]);
      exports.maat_exchange(...args);
      free();
    },
    admit: (head) => call("maat_admit", head),
    tokenManagement: (given) => call("maat_token_management", given),
    found: (given) => call("maat_found", given),
    adopt: (given) => call("maat_adopt", given),
    version: () => call("maat_version"),
    expect: (expected) => call("maat_expect", expected),
    abandon: (reason) => call("maat_abandon", reason),
    async converse(setting) {
      const { args, free } = lend([setting]);
      await WebAssembly.promising(exports.maat_converse)(...args);
      free();
    },
  };
}
