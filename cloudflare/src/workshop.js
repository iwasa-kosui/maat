import { DurableObject } from "cloudflare:workers";
import module from "../build/maat.wasm";
import revision from "../build/revision.js";
import { CLAIMS_HEADER } from "./access.js";
import { Feed } from "./feed.js";
import { PROJECT_HEADER } from "./project.js";
import { plain, SECURITY } from "./reply.js";
import { Shelf, SOURCES, StorageFull } from "./shelf.js";
import { Upstream } from "./upstream.js";
import { instantiate } from "./wasm.js";

const MAX_BODY_BYTES = 1024 * 1024;
const MAX_SOURCES_BYTES = 4 * MAX_BODY_BYTES;
const KEEP_ALIVE_MS = 30_000;
const FORWARDED = ["content-type", "authorization", "mcp-protocol-version"];
const DROPPED = new Set(["connection", "content-length", "date", "keep-alive", "transfer-encoding"]);
const BROKEN = "maat の内部でエラーが発生しました。再度操作してください";
const FORBIDDEN = "この要求は受け付けられません";

const scoped = (name) => (name.startsWith("unreadable/") ? `notes/${revision}/${name}` : name);

const full = (error) => Response.json({ error: error.message, code: "storage-full" }, { status: 507, headers: SECURITY });

/** 1つのプロジェクトのモデルを持つ。保存・画面・対話を1つの Durable Object にまとめ、書き込みを直列にする */
export class Workshop extends DurableObject {
  #shelf;
  #feed = new Feed();
  // 対話の途中の状態は、手元の maat と同じくプロセスの中だけに持つ
  #desk = "";
  #reserved = false;
  #answering = false;
  #desktop = null;
  #name = "";

  constructor(ctx, env) {
    super(ctx, env);
    this.#shelf = new Shelf(ctx.storage);
  }

  async fetch(request) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    if (origin !== null && origin !== url.origin) return plain(FORBIDDEN, 403);
    const claims = decodeURIComponent(request.headers.get(CLAIMS_HEADER) ?? "");
    this.#name = decodeURIComponent(request.headers.get(PROJECT_HEADER) ?? "");
    const events = url.pathname === "/api/events" && request.method === "GET";
    if ((events || url.pathname === "/api/sources") && !this.#admits(request.method, url.pathname, claims)) {
      return plain(FORBIDDEN, 403);
    }
    if (events) {
      return new Response(this.#feed.subscribe(), { headers: { ...SECURITY, "Content-Type": "text/event-stream; charset=utf-8" } });
    }
    if (url.pathname === "/api/sources") return this.#sources(request, claims);
    const body = new Uint8Array(await request.arrayBuffer());
    if (body.length > MAX_BODY_BYTES) return plain("入力の長さが上限を超えています。内容を減らして、再度実行してください", 413);
    return this.#exchange(request.method, url.pathname + url.search, this.#headers(request, origin), claims, body);
  }

  // 応答を待つ間に画面が閉じても、Durable Object が止められないようにする
  async alarm() {
    if (this.#answering) await this.ctx.storage.setAlarm(Date.now() + KEEP_ALIVE_MS);
  }

  // wasm の中の検査は手元の名前だけを許す。公開の名前との一致は fetch で確認済み
  #headers(request, origin) {
    const headers = [{ name: "host", value: "localhost" }];
    if (origin !== null) headers.push({ name: "origin", value: "http://localhost" });
    for (const name of FORWARDED) {
      const value = request.headers.get(name);
      if (value !== null) headers.push({ name, value });
    }
    return headers;
  }

  #admits(method, target, claims) {
    let status;
    const host = { publish: () => {}, respond: (found) => { status = found; } };
    try {
      this.#requests(host).admit(JSON.stringify({ method, target, headers: [], claims }));
    } catch (error) {
      this.#desktop = null;
      throw error;
    }
    return status === 204;
  }

  #exchange(method, target, headers, claims, body = new Uint8Array(0)) {
    let answered;
    try {
      answered = this.#transact((instance) =>
        instance.exchange(this.#setting(), JSON.stringify({ method, target, headers, claims }), body));
    } catch (error) {
      console.error("maat: 要求の処理に失敗しました", error);
      if (error instanceof StorageFull) return full(error);
      return Response.json({ error: BROKEN, code: "internal" }, { status: 500, headers: SECURITY });
    }
    for (const [event, data] of answered.events) this.#feed.publish(event, data);
    this.#answer();
    const reply = new Headers();
    for (const { name, value } of answered.headers) {
      if (!DROPPED.has(name.toLowerCase())) reply.append(name, value);
    }
    const empty = answered.status === 204 || answered.status === 304;
    return new Response(empty ? null : answered.body, { status: answered.status, headers: reply });
  }

  // 途中で失敗したら、保存と対話の状態を要求の前に戻す
  #transact(invoke) {
    const events = [];
    const before = { desk: this.#desk, reserved: this.#reserved };
    let answered = null;
    const host = {
      publish: (event, data) => events.push([event, data]),
      respond: (status, found, bytes) => { answered = { status, headers: found, body: bytes, events }; },
    };
    try {
      return this.ctx.storage.transactionSync(() => {
        invoke(this.#requests(host));
        if (!answered) throw new Error("wasm が応答を返しませんでした");
        return answered;
      });
    } catch (error) {
      this.#desktop = null;
      this.#shelf.discard();
      this.#desk = before.desk;
      this.#reserved = before.reserved;
      throw error;
    }
  }

  // 履歴を読めなくても書き出せるように、版を読めない場合は null を返す
  #version() {
    try {
      const { headers } = this.#transact((instance) => instance.version());
      return headers.find(({ name }) => name === "maat-version")?.value ?? null;
    } catch (error) {
      console.error("maat: 版の読み取りに失敗しました", error);
      return null;
    }
  }

  #requests(host) {
    if (!this.#desktop) {
      const port = {};
      this.#desktop = { port, instance: instantiate(module, { ...this.#ports(), publish: (...a) => port.host.publish(...a), respond: (...a) => port.host.respond(...a) }) };
    }
    this.#desktop.port.host = host;
    return this.#desktop.instance;
  }

  #ports() {
    const zone = this.env.MAAT_TIME_ZONE || "Asia/Tokyo";
    return {
      read: (name) => this.#shelf.read(scoped(name)),
      write: (name, body) => this.#shelf.write(scoped(name), body),
      remove: (name) => this.#shelf.remove(scoped(name)),
      append: (name, line) => this.#shelf.append(name, line),
      line: (name, number) => this.#shelf.line(name, number),
      stamp: (name) => this.#shelf.stamp(name),
      reserve: () => {
        if (this.#reserved) return false;
        this.#shelf.begin();
        return (this.#reserved = true);
      },
      release: () => {
        this.#reserved = false;
        this.#shelf.commit();
      },
      now: () => Date.now(),
      today: () => new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(new Date()),
      identifier: () => crypto.randomUUID().replaceAll("-", ""),
      recall: () => this.#desk,
      remember: (desk) => { this.#desk = desk; },
      publish: (event, data) => this.#feed.publish(event, data),
      respond: () => {},
      open: () => { throw new Error("対話の外では接続しません"); },
      chunk: () => null,
      failure: () => "",
    };
  }

  #setting() {
    const { MAAT_LITELLM_MODEL, MAAT_LITELLM_URL, MAAT_LITELLM_API_KEY } = this.env;
    return JSON.stringify({
      project: this.#name || "maat",
      identity: this.#shelf.identity(),
      model: MAAT_LITELLM_MODEL || "",
      url: MAAT_LITELLM_URL || "",
      key: MAAT_LITELLM_API_KEY || "",
    });
  }

  #answer() {
    if (this.#answering || !this.#desk || JSON.parse(this.#desk).pending == null) return;
    this.#answering = true;
    this.ctx.waitUntil(this.#converse().finally(() => {
      this.#answering = false;
      // 応答を締めくくる間に次の発言が届いていることがある
      this.#answer();
    }));
  }

  // 応答を待つ間も画面の要求を処理できるように、対話は別のインスタンスで動かす
  async #converse() {
    const upstream = new Upstream(this.env.MAAT_LITELLM_API_KEY);
    try {
      await this.ctx.storage.setAlarm(Date.now() + KEEP_ALIVE_MS);
      const instance = instantiate(module, {
        ...this.#ports(),
        open: (endpoint, body) => upstream.open(endpoint, body),
        chunk: () => upstream.chunk(),
        failure: () => upstream.failure(),
      });
      await instance.converse(this.#setting());
    } catch (error) {
      console.error("maat: 応答の生成に失敗しました", error);
      this.#shelf.discard();
      this.#reserved = false;
      try {
        instantiate(module, this.#ports()).abandon(error instanceof StorageFull ? error.message : BROKEN);
      } catch (failed) {
        console.error("maat: 対話の状態を復旧できません", failed);
        this.#desk = "";
      }
    } finally {
      upstream.close();
      await this.ctx.storage.deleteAlarm();
    }
  }

  async #sources(request, claims) {
    if (request.method === "GET") {
      const found = SOURCES.map((name) => [name, this.#shelf.read(name)]).filter(([, body]) => body !== null);
      const version = this.#version();
      const headers = version === null ? SECURITY : { ...SECURITY, "Maat-Version": version };
      return Response.json(Object.fromEntries(found), { headers });
    }
    if (request.method !== "PUT") return plain("この方法では要求できません", 405);
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength > MAX_SOURCES_BYTES) return plain("入力の長さが上限を超えています。内容を減らして、再度実行してください", 413);
    const text = new TextDecoder().decode(bytes);
    let given;
    try {
      given = JSON.parse(text);
    } catch {
      return plain("要求の形式が正しくありません", 400);
    }
    const names = given && typeof given === "object" ? Object.keys(given) : [];
    if (!names.length || names.some((name) => !SOURCES.includes(name) || typeof given[name] !== "string")) {
      return plain(`指定できるファイルは ${SOURCES.join("・")} です`, 400);
    }
    return this.#replaceSources(given, request.headers.get("Maat-Expected-Version"), claims);
  }

  // 手作業の編集として取り込ませ、読み取れない内容なら元に戻す
  #replaceSources(given, expected, claims) {
    let checked;
    let refused;
    let version;
    const undo = new Error("undo");
    try {
      this.ctx.storage.transactionSync(() => {
        if (expected !== null) {
          const answered = this.#transact((instance) => instance.expect(expected));
          if (answered.status !== 204) {
            const headers = { ...SECURITY, ...Object.fromEntries(answered.headers.map(({ name, value }) => [name, value])) };
            refused = new Response(answered.body, { status: answered.status, headers });
            throw undo;
          }
        }
        for (const [name, body] of Object.entries(given)) this.#shelf.write(name, body);
        checked = this.#exchange("GET", "/api/workspace", this.#headers(new Request("https://maat"), null), claims);
        if (!checked.ok) throw undo;
        version = this.#version();
      });
    } catch (error) {
      if (error instanceof StorageFull) return full(error);
      if (error !== undo) throw error;
      this.#desktop = null;
      return refused ?? new Response(checked.body, { status: checked.status === 507 ? 507 : 422, headers: checked.headers });
    }
    if (version !== null) checked.headers.set("Maat-Version", version);
    return checked;
  }
}
