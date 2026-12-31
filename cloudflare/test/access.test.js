import assert from "node:assert/strict";
import { before, test } from "node:test";
import { admit } from "../src/access.js";

const TEAM = "team.example";
const env = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: "maat-aud" };
const NOW = Date.now();
const base64url = (value) => Buffer.from(value).toString("base64url");
const issuers = new Map();
let pair;
let jwk;

before(async () => {
  pair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true, ["sign", "verify"],
  );
  jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };
  globalThis.fetch = async (url) => {
    const team = new URL(url).hostname;
    assert.equal(url, `https://${team}/cdn-cgi/access/certs`);
    return issuers.get(team)?.() ?? Response.json({ keys: [jwk] });
  };
});

async function token(claims = {}, head = {}) {
  const body = [
    base64url(JSON.stringify({ alg: "RS256", kid: "k1", ...head })),
    base64url(JSON.stringify({ iss: `https://${TEAM}`, aud: ["maat-aud"], exp: NOW / 1000 + 600, ...claims })),
  ].join(".");
  return `${body}.${base64url(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, Buffer.from(body)))}`;
}

const asked = (value, url = "https://maat.example/") =>
  new Request(url, { headers: value ? { "Cf-Access-Jwt-Assertion": value } : {} });

const status = async (...given) => (await admit(...given)).refused.status;

test("正しいトークンは、検証済みのクレームを返す", async () => {
  for (const claims of [{ email: "a@example.com", sub: "u1" }, { common_name: "id.access", sub: "" }]) {
    const found = await admit(asked(await token(claims)), env, NOW);
    assert.equal(found.refused, undefined);
    assert.deepEqual(found.claims, { iss: `https://${TEAM}`, aud: ["maat-aud"], exp: NOW / 1000 + 600, ...claims });
  }
});

test("トークンがない要求を断る", async () => {
  assert.equal(await status(asked(null), env, NOW), 401);
});

test("別のアプリ・別のチーム・期限切れ・有効になる前のトークンを断る", async () => {
  for (const claims of [{ aud: ["other"] }, { iss: "https://evil.example" }, { exp: NOW / 1000 - 120 }, { exp: undefined }, { nbf: NOW / 1000 + 600 }]) {
    assert.equal(await status(asked(await token(claims)), env, NOW), 403, JSON.stringify(claims));
  }
});

test("署名のないトークン・書き換えたトークン・壊れたトークンを断る", async () => {
  const good = await token();
  const [head, , signature] = good.split(".");
  const forged = base64url(JSON.stringify({ iss: `https://${TEAM}`, aud: ["maat-aud"], exp: NOW / 1000 + 9999 }));
  for (const bad of [`${head}.${forged}.${signature}`, await token({}, { alg: "none" }), await token({}, { kid: "k2" }), "a.b.c", "x"]) {
    assert.equal(await status(asked(bad), env, NOW), 403);
  }
});

test("設定がなければ誰も通さない", async () => {
  assert.equal(await status(asked(await token()), {}, NOW), 503);
  assert.equal(await status(asked(await token()), { ACCESS_TEAM_DOMAIN: TEAM }, NOW), 503);
});

test("認証の省略は手元の名前でだけ効く", async () => {
  const local = { MAAT_LOCAL_WITHOUT_ACCESS: "1" };
  const person = await admit(asked(null, "http://127.0.0.1:8787/"), local, NOW);
  assert.deepEqual(person.claims, { email: "local@localhost", sub: "local" });
  assert.equal(await status(asked(null), local, NOW), 503);
});

test("サービスの指定は、認証の省略が有効な場合だけ効く", async () => {
  const local = { MAAT_LOCAL_WITHOUT_ACCESS: "1", MAAT_LOCAL_AS_SERVICE: "1" };
  const found = await admit(asked(null, "http://127.0.0.1:8787/"), local, NOW);
  assert.deepEqual(found.claims, { common_name: "local" });
  assert.equal(await status(asked(null), local, NOW), 503);
  for (const [vars, url] of [[{ MAAT_LOCAL_AS_SERVICE: "1" }, "http://127.0.0.1:8787/"], [local, "https://maat.example/"]]) {
    const signed = await admit(asked(await token({ sub: "u1" }), url), { ...env, ...vars }, NOW);
    assert.equal(signed.claims.sub, "u1");
    assert.equal(signed.claims.common_name, undefined);
  }
});

const HOUR = 60 * 60 * 1000;

function issuer(team) {
  const found = { calls: 0, answer: () => Response.json({ keys: [jwk] }) };
  issuers.set(team, () => {
    found.calls += 1;
    return found.answer();
  });
  const settings = { ACCESS_TEAM_DOMAIN: team, ACCESS_AUD: "maat-aud" };
  found.ask = async (at, head) =>
    admit(asked(await token({ iss: `https://${team}`, exp: NOW / 1000 + 7 * 24 * 3600 }, head)), settings, at);
  found.passes = async (at, head) => (await found.ask(at, head)).refused?.status ?? 200;
  return found;
}

const unavailable = () => new Response("down", { status: 500 });
const unreachable = () => { throw new TypeError("fetch failed"); };
const broken = () => new Response("<html>", { status: 200 });

test("鍵を取得できない間は、保持する鍵で検証を続け、再試行は1分に1回までにする", async () => {
  const team = issuer("kept.example");
  assert.equal(await team.passes(NOW), 200);
  for (const [turn, answer] of [unavailable, unreachable, broken].entries()) {
    team.answer = answer;
    const at = NOW + 2 * HOUR + turn * 61_000;
    assert.equal(await team.passes(at), 200);
    assert.equal(await team.passes(at + 30_000), 200);
    assert.equal(await team.passes(at + 59_000, { kid: "k2" }), 403);
    assert.equal(team.calls, 2 + turn);
  }
});

test("最後の取得成功から24時間を過ぎた鍵は使わない", async () => {
  const team = issuer("expired.example");
  assert.equal(await team.passes(NOW), 200);
  team.answer = unavailable;
  assert.equal(await team.passes(NOW + 24 * HOUR), 200);
  assert.equal(await team.passes(NOW + 24 * HOUR + 1), 403);
  assert.equal(await team.passes(NOW + 25 * HOUR), 403);
});

test("取得に成功して一覧から消えた鍵は、直ちに断り、後で取得に失敗しても使わない", async () => {
  const team = issuer("revoked.example");
  assert.equal(await team.passes(NOW), 200);
  team.answer = () => Response.json({ keys: [{ ...jwk, kid: "next" }] });
  assert.equal(await team.passes(NOW + 2 * HOUR), 403);
  team.answer = unavailable;
  assert.equal(await team.passes(NOW + 4 * HOUR), 403);
});

test("一度も取得できていなければ断り、1分後に取得し直す", async () => {
  const team = issuer("cold.example");
  team.answer = unreachable;
  assert.equal(await team.passes(NOW), 403);
  team.answer = () => Response.json({ keys: [jwk] });
  assert.equal(await team.passes(NOW + 30_000), 403);
  assert.equal(team.calls, 1);
  assert.equal(await team.passes(NOW + 60_000), 200);
  assert.equal(team.calls, 2);
});
