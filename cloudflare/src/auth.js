import { cookiesFor, LOGIN_COOKIE, SESSION_COOKIE } from "./cookies.js";
import { challengeOf, hashOf, randomToken } from "./digest.js";
import { githubFor, loginConfigured } from "./github.js";
import { signInAgainReply } from "./home.js";
import { LoginAttempt } from "./login.js";
import { plain, SECURITY } from "./reply.js";
import { Session } from "./session.js";
import { bearerOf } from "./token.js";
import { User } from "./user.js";

const NOT_CONFIGURED = "GitHub でのログインは設定されていません";
const FAILED = "ログインできませんでした。時間をおいて、もう一度ログインしてください。";
const CANCELLED = "ログインをキャンセルしました。";
const METHODS = Object.freeze({ start: "GET", callback: "GET", logout: "POST" });
const VISITOR = Object.freeze({ kind: "visitor" });
const BROWSER = Object.freeze({ kind: "browser" });

const redirect = (status, location, cookies) => {
  const headers = new Headers({ ...SECURITY, Location: location });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(null, { status, headers });
};

const callbackUrl = (url) => `${url.origin}/auth/github/callback`;

async function sessionHash(request) {
  const value = cookiesFor(new URL(request.url)).read(request, SESSION_COOKIE);
  return value === null ? null : hashOf(value);
}

export async function signedInUser(request, env, registry) {
  if (!loginConfigured(env)) return null;
  const hash = await sessionHash(request);
  return hash === null ? null : registry.signedIn(hash, Date.now());
}

async function sessionAccount(request, env, registry) {
  const user = await signedInUser(request, env, registry);
  return user ? Object.freeze({ kind: "user", user, credential: BROWSER }) : VISITOR;
}

function browserIdentity(request, env, registry) {
  let found;
  return Object.freeze({ token: false, account: () => (found ??= sessionAccount(request, env, registry)) });
}

export async function authenticate(request, env, registry) {
  const bearer = bearerOf(request.headers.get("Authorization"));
  if (bearer.kind === "other") return browserIdentity(request, env, registry);
  if (bearer.kind !== "maat" || !loginConfigured(env)) return null;
  const account = await registry.authenticate(await hashOf(bearer.value), Date.now());
  return account && Object.freeze({ token: true, account: async () => account });
}

async function start(url, env) {
  const attempt = LoginAttempt.start(randomToken(), randomToken(), url.searchParams.get("return_to"));
  const location = githubFor(env, url).authorizeUrl({
    redirectUri: callbackUrl(url),
    state: attempt.state,
    challenge: await challengeOf(attempt.verifier),
  });
  return redirect(302, location, [cookiesFor(url).set(LOGIN_COOKIE, LoginAttempt.encode(attempt), LoginAttempt.LIFETIME_S)]);
}

async function callback(request, url, env, registry) {
  const cookies = cookiesFor(url);
  const attempt = LoginAttempt.restore(cookies.read(request, LOGIN_COOKIE));
  if (!attempt || !LoginAttempt.answeredBy(attempt, url.searchParams.get("state"))) {
    return signInAgainReply({ message: FAILED, returnTo: "/", status: 400 });
  }
  const spent = cookies.clear(LOGIN_COOKIE);
  const again = (message, status) => signInAgainReply({ message, returnTo: attempt.returnTo, status, cookie: spent });
  const refusal = url.searchParams.get("error");
  if (refusal === "access_denied") return again(CANCELLED, 200);
  const code = url.searchParams.get("code");
  if (refusal !== null || !code) return again(FAILED, 400);

  try {
    const profile = await githubFor(env, url).identify({ code, verifier: attempt.verifier, redirectUri: callbackUrl(url) });
    const value = await openSession(request, env, registry, profile);
    return redirect(303, attempt.returnTo, [cookies.set(SESSION_COOKIE, value, Session.LIFETIME_S), spent]);
  } catch (error) {
    console.error(`maat: GitHub でのログインに失敗しました: ${error.message}`);
    return again(FAILED, 502);
  }
}

async function openSession(request, env, registry, profile) {
  const now = Date.now();
  const user = User.identified(profile, now);
  if (!user) throw new Error("利用者の情報の形式が正しくありません");
  const value = randomToken();
  await registry.signIn({
    user,
    session: Session.open(await hashOf(value), user.id, now),
    replaced: await sessionHash(request),
    owner: User.parseId(env.MAAT_OWNER_GITHUB_ID),
  });
  return value;
}

async function logout(request, url, registry) {
  if (request.headers.get("Origin") !== url.origin) return plain("この要求は受け付けられません", 403);
  const hash = await sessionHash(request);
  if (hash !== null) await registry.signOut(hash);
  return new Response(null, { status: 204, headers: { ...SECURITY, "Set-Cookie": cookiesFor(url).clear(SESSION_COOKIE) } });
}

export async function authReply(request, env, action, registry) {
  if (!loginConfigured(env)) return plain(NOT_CONFIGURED, 503);
  if (request.method !== METHODS[action]) return plain("この方法では要求できません", 405);
  const url = new URL(request.url);
  if (action === "start") return start(url, env);
  if (action === "callback") return callback(request, url, env, registry);
  return logout(request, url, registry);
}

export async function sessionReply(request, env, registry, identity = browserIdentity(request, env, registry)) {
  if (request.method !== "GET") return plain("この方法では要求できません", 405);
  const account = await identity.account();
  const configured = loginConfigured(env);
  if (account.kind !== "user") return Response.json({ configured, status: "signed_out" }, { headers: SECURITY });
  const { user, credential } = account;
  const found = { configured, status: "signed_in", user: { id: user.id, login: user.login } };
  return Response.json(identity.token ? { ...found, credential } : found, { headers: SECURITY });
}
