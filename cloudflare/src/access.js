const CERTS_TTL_MS = 60 * 60 * 1000;
const CERTS_RETRY_MS = 60 * 1000;
const CERTS_KEPT_MS = 24 * 60 * 60 * 1000;
const LEEWAY_S = 60;
const LOCAL = new Set(["localhost", "127.0.0.1"]);
const LOCAL_PERSON = { email: "local@localhost", sub: "local" };
const LOCAL_SERVICE = { common_name: "local" };

export const CLAIMS_HEADER = "X-Maat-Claims";
export const isLocal = (url) => LOCAL.has(url.hostname);

const Certs = {
  none: () => ({ at: -Infinity, keys: new Map(), failedAt: -Infinity }),
  fetched: (keys, now) => ({ at: now, keys: new Map(keys.map((key) => [key.kid, key])), failedAt: -Infinity }),
  failed: (certs, now) => ({ ...certs, failedAt: now }),
  due: (certs, kid, now) =>
    now - certs.failedAt >= CERTS_RETRY_MS
    && (now - certs.at > CERTS_TTL_MS || (!certs.keys.has(kid) && now - certs.at > CERTS_RETRY_MS)),
  key: (certs, kid, now) => (now - certs.at <= CERTS_KEPT_MS ? certs.keys.get(kid) ?? null : null),
};

const certs = new Map();

const decode = (part) => Uint8Array.from(atob(part.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const parse = (part) => JSON.parse(new TextDecoder().decode(decode(part)));

async function fetchKeys(team) {
  const response = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!response.ok) throw new Error(`Access の鍵を取得できません (${response.status})`);
  const { keys } = await response.json();
  return keys;
}

async function keyOf(team, kid, now) {
  const known = certs.get(team) ?? Certs.none();
  // 鍵は入れ替わるので、知らない番号なら取得し直す。ただし1分に1回までにする
  if (Certs.due(known, kid, now)) {
    if (known.failedAt > -Infinity) certs.set(team, Certs.failed(known, now));
    try {
      certs.set(team, Certs.fetched(await fetchKeys(team), now));
    } catch (error) {
      console.error("maat: Access の鍵の取得に失敗しました", error);
      certs.set(team, Certs.failed(certs.get(team) ?? known, now));
    }
  }
  return Certs.key(certs.get(team) ?? known, kid, now);
}

async function verified(token, team, audience, now) {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [head, claims] = [parse(parts[0]), parse(parts[1])];
  if (head.alg !== "RS256") return null;
  const jwk = await keyOf(team, head.kid, now);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, decode(parts[2]), signed))) return null;
  const seconds = now / 1000;
  const valid = claims.iss === `https://${team}`
    && [claims.aud].flat().includes(audience)
    && typeof claims.exp === "number" && claims.exp > seconds - LEEWAY_S
    && (claims.nbf === undefined || claims.nbf < seconds + LEEWAY_S);
  return valid ? claims : null;
}

/** 通してよければ claims、だめなら refused に理由と状態を返す。設定がなければ誰も通さない */
export async function admit(request, env, now = Date.now()) {
  if (env.MAAT_LOCAL_WITHOUT_ACCESS === "1" && isLocal(new URL(request.url))) {
    return { claims: env.MAAT_LOCAL_AS_SERVICE === "1" ? LOCAL_SERVICE : LOCAL_PERSON };
  }
  const refused = (status, message) => ({ refused: { status, message } });
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) {
    return refused(503, "Cloudflare Access の設定がないため、maat を公開していません");
  }
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return refused(401, "Cloudflare Access でのログインが必要です");
  try {
    const claims = await verified(token, env.ACCESS_TEAM_DOMAIN, env.ACCESS_AUD, now);
    if (claims) return { claims };
  } catch (error) {
    console.error("maat: Access の検証に失敗しました", error);
  }
  return refused(403, "Cloudflare Access のログインを確認できません");
}
