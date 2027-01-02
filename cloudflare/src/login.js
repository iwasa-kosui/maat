import { routeOf } from "./routes.js";

const LIFETIME_S = 600;
const HOME = "/";
const BASE = "https://maat.invalid";
const MAX_RETURN_CHARS = 1024;
const RETURNABLE = new Set(["home", "projects", "named", "bare", "project"]);
const UNSAFE = /[\\\p{Cc}]/u;
const STORED = /^([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9+/]*={0,2})$/;

function returnTarget(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || UNSAFE.test(value)) return HOME;
  const url = new URL(value, BASE);
  if (url.origin !== BASE || !RETURNABLE.has(routeOf(url.pathname).kind)) return HOME;
  const target = url.pathname + url.search + url.hash;
  return target.length <= MAX_RETURN_CHARS ? target : HOME;
}

const attempt = (state, verifier, returnTo) => Object.freeze({ state, verifier, returnTo: returnTarget(returnTo) });

function sameText(expected, given) {
  if (typeof given !== "string" || given.length !== expected.length) return false;
  let difference = 0;
  for (let at = 0; at < expected.length; at++) difference |= expected.charCodeAt(at) ^ given.charCodeAt(at);
  return difference === 0;
}

export const LoginAttempt = Object.freeze({
  LIFETIME_S,
  returnTarget,

  start: attempt,

  encode({ state, verifier, returnTo }) {
    return `${state}.${verifier}.${btoa(returnTo)}`;
  },

  restore(stored) {
    const found = STORED.exec(stored ?? "");
    if (!found) return null;
    try {
      return attempt(found[1], found[2], atob(found[3]));
    } catch {
      return null;
    }
  },

  answeredBy(given, state) {
    return sameText(given.state, state);
  },
});
