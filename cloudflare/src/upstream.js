import { FAILED, TIMED_OUT } from "./wasm.js";

const SILENCE_MS = 120_000;

/** LLM への1回の発言の間の接続。鍵は wasm の外で付ける */
export class Upstream {
  #key;
  #silence;
  #reader = null;
  #abort = null;
  #failure = "";

  constructor(key, silence = SILENCE_MS) {
    this.#key = key;
    this.#silence = silence;
  }

  failure() {
    return this.#failure;
  }

  async open(endpoint, body) {
    this.close();
    this.#abort = new AbortController();
    const headers = { "Content-Type": "application/json", Accept: "text/event-stream" };
    if (this.#key) headers.Authorization = `Bearer ${this.#key}`;
    // 転送先に鍵と計画の内容を送らないように、リダイレクトは追わない
    const answered = await this.#within(
      fetch(endpoint, { method: "POST", headers, body, redirect: "manual", signal: this.#abort.signal }),
    );
    if (typeof answered === "number") return answered;
    this.#reader = answered.body?.getReader() ?? null;
    return answered.status;
  }

  async chunk() {
    if (!this.#reader) return null;
    const read = await this.#within(this.#reader.read());
    if (typeof read === "number") return read;
    return read.done ? null : read.value;
  }

  close() {
    this.#abort?.abort();
    this.#abort = null;
    this.#reader = null;
  }

  async #within(work) {
    let timer;
    const silence = new Promise((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), this.#silence);
    });
    try {
      const settled = await Promise.race([work, silence]);
      if (settled === TIMED_OUT) {
        work.catch(() => {});
        this.close();
      }
      return settled;
    } catch (error) {
      this.#failure = error instanceof Error ? error.message : String(error);
      return FAILED;
    } finally {
      clearTimeout(timer);
    }
  }
}
