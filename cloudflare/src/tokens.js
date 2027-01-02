import { tokenManagement } from "./account.js";
import { hashOf, randomToken } from "./digest.js";
import { loginConfigured } from "./github.js";
import { plain, SECURITY } from "./reply.js";
import { AccessToken } from "./token.js";

const MAX_BODY_BYTES = 4096;
const STATUS = Object.freeze({ invalid: 422, limit: 409, missing: 404 });
const METHODS = Object.freeze({ tokens: ["GET", "POST"], token: ["DELETE"] });
const DENIED = Object.freeze({
  401: ["sign-in-required", "ログインが必要です"],
  403: ["forbidden", "アクセストークンは、ブラウザでログインした場合にだけ管理できます"],
});

const reply = (body, status = 200) => Response.json(body, { status, headers: SECURITY });
const failed = (status, code, error) => reply({ error, code }, status);
const rejected = (done) => failed(STATUS[done.reason], done.reason, done.message);

function fromScreen(request, url) {
  const origin = request.headers.get("Origin");
  if (origin !== null) return origin === url.origin;
  return request.method === "GET" && request.headers.get("Sec-Fetch-Site") === "same-origin";
}

async function issue(request, registry, userId) {
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return failed(415, "content-type", "Content-Type は application/json にしてください");
  }
  const body = await request.arrayBuffer();
  if (body.byteLength > MAX_BODY_BYTES) return failed(413, "too-large", "入力が文字数の上限を超えています");
  let input;
  try {
    input = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return failed(400, "malformed", "要求の形式が正しくありません");
  }
  const parsed = AccessToken.parseRequest(input);
  if (!parsed.ok) return rejected(parsed);
  const value = AccessToken.value(randomToken());
  const done = await registry.issueToken({
    id: crypto.randomUUID().replaceAll("-", ""),
    hash: await hashOf(value),
    userId,
    request: parsed.request,
    now: Date.now(),
  });
  return done.ok ? reply({ value, token: done.token }, 201) : rejected(done);
}

async function revoke(route, registry, userId) {
  const done = await registry.revokeToken({ id: AccessToken.parseId(route.id), userId, now: Date.now() });
  return done.ok ? new Response(null, { status: 204, headers: SECURITY }) : rejected(done);
}

export async function tokensApi(request, env, route, registry, identity) {
  const url = new URL(request.url);
  if (!METHODS[route.kind].includes(request.method)) return failed(405, "method", "この方法では要求できません");
  if (!fromScreen(request, url)) return plain("この要求は受け付けられません", 403);
  if (!loginConfigured(env)) return failed(503, "not-configured", "GitHub でのログインは設定されていません");
  const account = await identity.account();
  const status = tokenManagement(account);
  if (status !== 204) return failed(status, ...DENIED[status]);
  const userId = account.user.id;
  if (request.method === "POST") return issue(request, registry, userId);
  if (request.method === "DELETE") return revoke(route, registry, userId);
  const found = await registry.tokens(userId, Date.now());
  return reply({ ...found, limit: AccessToken.LIMIT, defaultDays: AccessToken.DEFAULT_DAYS, maxDays: AccessToken.MAX_DAYS });
}
