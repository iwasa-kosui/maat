import assert from "node:assert/strict";
import { before, test } from "node:test";
import { admit } from "../src/access.js";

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
