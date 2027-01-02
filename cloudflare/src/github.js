import { isLocal } from "./access.js";

const WEB = "https://github.com";
const API = "https://api.github.com";
const API_VERSION = "2026-03-10";
const USER_AGENT = "maat";
const TIMEOUT_MS = 10_000;
const ERROR_CODE = /^[a-z_]{1,64}$/;

export class GitHubRefused extends Error {
  constructor(step, detail) {
    super(`${step} (${detail})`);
  }
}

export const loginConfigured = (env) => Boolean(env.GITHUB_CLIENT_ID && env.MAAT_GITHUB_CLIENT_SECRET);

const apiHeaders = (authorization) => ({
  Accept: "application/vnd.github+json",
  Authorization: authorization,
  "User-Agent": USER_AGENT,
  "X-GitHub-Api-Version": API_VERSION,
});

async function ask(step, url, options) {
  try {
    return await fetch(url, { ...options, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new GitHubRefused(step, "unreachable");
  }
}

const body = (response) => response.json().catch(() => null);

export function githubFor(env, url) {
  const stand = isLocal(url) ? env.MAAT_LOCAL_GITHUB_URL : undefined;
  const web = stand || WEB;
  const api = stand || API;
  const clientId = env.GITHUB_CLIENT_ID;
  const clientSecret = env.MAAT_GITHUB_CLIENT_SECRET;

  async function exchange({ code, verifier, redirectUri }) {
    const response = await ask("exchange", `${web}/login/oauth/access_token`, {
      method: "POST",
      headers: { Accept: "application/json", "User-Agent": USER_AGENT },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri, code_verifier: verifier }),
    });
    const found = await body(response);
    if (found?.error === undefined && typeof found?.access_token === "string" && found.access_token) return found.access_token;
    throw new GitHubRefused("exchange", ERROR_CODE.test(found?.error) ? found.error : response.status);
  }

  async function profile(token) {
    const response = await ask("user", `${api}/user`, { headers: apiHeaders(`Bearer ${token}`) });
    const found = await body(response);
    if (!response.ok || !found) throw new GitHubRefused("user", response.status);
    return { id: found.id, login: found.login };
  }

  async function revoke(token) {
    try {
      const response = await ask("revoke", `${api}/applications/${encodeURIComponent(clientId)}/token`, {
        method: "DELETE",
        headers: { ...apiHeaders(`Basic ${btoa(`${clientId}:${clientSecret}`)}`), "Content-Type": "application/json" },
        body: JSON.stringify({ access_token: token }),
      });
      if (!response.ok) throw new GitHubRefused("revoke", response.status);
    } catch (error) {
      console.error(`maat: GitHub のアクセストークンを失効できません: ${error.message}`);
    }
  }

  return Object.freeze({
    authorizeUrl({ redirectUri, state, challenge }) {
      const query = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state, code_challenge: challenge, code_challenge_method: "S256" });
      return `${web}/login/oauth/authorize?${query}`;
    },

    async identify(grant) {
      const token = await exchange(grant);
      try {
        return await profile(token);
      } finally {
        await revoke(token);
      }
    },
  });
}
