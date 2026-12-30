// packages/worker/view.blood の Outcome.code と同じ順に並べる
const OUTCOMES = ["drawing", "listing", "empty", "bad-request", "bad-source"];
const FIRST_CAPACITY = 256 * 1024;
const ALIGN = 16;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function createMaat(module, { capacity: firstCapacity = FIRST_CAPACITY } = {}) {
  let exports = null;

  const start = () => {
    const instance = new WebAssembly.Instance(module, {});
    instance.exports.__wasm_call_ctors();
    return instance.exports;
  };

  const call = (inputs, capacity) => {
    const taken = [];
    const reserve = (size) => {
      const at = exports.blood_alloc(size, ALIGN) >>> 0;
      if (at === 0) throw new Error("maat: wasm のメモリを確保できません");
      taken.push([at, size]);
      return at;
    };
    const args = inputs.flatMap((bytes) => {
      if (bytes.length === 0) return [0, 0];
      const at = reserve(bytes.length);
      new Uint8Array(exports.memory.buffer).set(bytes, at);
      return [at, bytes.length];
    });
    const out = reserve(capacity);
    const outcome = reserve(4);
    new DataView(exports.memory.buffer).setUint32(outcome, 0, true);
    const length = exports.maat_view(...args, out, capacity, outcome) >>> 0;
    // 呼び出しの間にメモリが伸びると以前の view は無効になるので、取り直す
    const code = new DataView(exports.memory.buffer).getUint32(outcome, true);
    const body = length <= capacity ? decoder.decode(new Uint8Array(exports.memory.buffer, out, length)) : null;
    for (const [at, size] of taken) exports.blood_free(at, size);
    return { outcome: OUTCOMES[code], body, length };
  };

  return {
    view({ sources, kind, id = "", today }) {
      const inputs = [sources.decisions, sources.rdra, sources.plan, sources.figures, kind, id, today]
        .map((text) => encoder.encode(text));
      try {
        exports ??= start();
        const first = call(inputs, firstCapacity);
        const { outcome, body } = first.body === null ? call(inputs, first.length) : first;
        return { outcome, body };
      } catch (error) {
        // trap の後の内部状態は信用できないので、次の要求では作り直す
        exports = null;
        throw error;
      }
    },
  };
}
