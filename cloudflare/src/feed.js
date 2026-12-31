const HEARTBEAT_MS = 15_000;
const MAX_WAITING = 1024;
const encoder = new TextEncoder();

/** 画面への通知。取りこぼした画面は、つなぎ直した時に保存済みの内容を取得し直す */
export class Feed {
  #listeners = new Set();
  #timer = null;

  subscribe() {
    let own;
    const stream = new ReadableStream(
      {
        start: (controller) => {
          own = controller;
          this.#listeners.add(controller);
          controller.enqueue(encoder.encode(": ok\n\n"));
          this.#timer ??= setInterval(() => this.#send(": \n\n"), HEARTBEAT_MS);
        },
        cancel: () => this.#drop(own),
      },
      { highWaterMark: MAX_WAITING },
    );
    return stream;
  }

  publish(event, data) {
    const lines = data.split("\n").map((line) => `data: ${line}\n`).join("");
    this.#send(`event: ${event}\n${lines}\n`);
  }

  #send(text) {
    const frame = encoder.encode(text);
    for (const listener of [...this.#listeners]) {
      if (listener.desiredSize <= 0) {
        this.#drop(listener);
        listener.close();
      } else {
        listener.enqueue(frame);
      }
    }
  }

  #drop(listener) {
    this.#listeners.delete(listener);
    if (this.#listeners.size === 0) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }
}
