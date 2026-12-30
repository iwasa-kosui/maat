import assert from "node:assert/strict";
import { before, test } from "node:test";
import { refuse } from "../src/access.js";

const TEAM = "team.example";
const env = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: "maat-aud" };
const NOW = Date.now();
const base64url = (value) => Buffer.from(value).toString("base64url");
let pair;
let jwk;

before(async () => {
  pair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true, ["sign", "verify"],
  );
  jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };
  globalThis.fetch = async (url) => {
    assert.equal(url, `https://${TEAM}/cdn-cgi/access/certs`);
    return Response.json({ keys: [jwk] });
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

test("正しいトークンだけを通す", async () => {
  assert.equal(await refuse(asked(await token()), env, NOW), null);
});

test("トークンがない要求を断る", async () => {
  assert.equal((await refuse(asked(null), env, NOW)).status, 401);
});

test("別のアプリ・別のチーム・期限切れ・有効になる前のトークンを断る", async () => {
  for (const claims of [{ aud: ["other"] }, { iss: "https://evil.example" }, { exp: NOW / 1000 - 120 }, { exp: undefined }, { nbf: NOW / 1000 + 600 }]) {
    assert.equal((await refuse(asked(await token(claims)), env, NOW)).status, 403, JSON.stringify(claims));
  }
});

test("署名のないトークン・書き換えたトークン・壊れたトークンを断る", async () => {
  const good = await token();
  const [head, , signature] = good.split(".");
  const forged = base64url(JSON.stringify({ iss: `https://${TEAM}`, aud: ["maat-aud"], exp: NOW / 1000 + 9999 }));
  for (const bad of [`${head}.${forged}.${signature}`, await token({}, { alg: "none" }), await token({}, { kid: "k2" }), "a.b.c", "x"]) {
    assert.equal((await refuse(asked(bad), env, NOW)).status, 403);
  }
});

test("設定がなければ誰も通さない", async () => {
  assert.equal((await refuse(asked(await token()), {}, NOW)).status, 503);
  assert.equal((await refuse(asked(await token()), { ACCESS_TEAM_DOMAIN: TEAM }, NOW)).status, 503);
});

test("認証の省略は手元の名前でだけ効く", async () => {
  const local = { MAAT_LOCAL_WITHOUT_ACCESS: "1" };
  assert.equal(await refuse(asked(null, "http://127.0.0.1:8787/"), local, NOW), null);
  assert.equal((await refuse(asked(null), local, NOW)).status, 503);
});
