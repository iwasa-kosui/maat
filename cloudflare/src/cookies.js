import { isLocal } from "./access.js";

export const SESSION_COOKIE = "maat-session";
export const LOGIN_COOKIE = "maat-login";

export function cookiesFor(url) {
  const local = isLocal(url);
  const named = (base) => (local ? base : `__Host-${base}`);
  const attributes = (maxAge) => [`Max-Age=${maxAge}`, "Path=/", "HttpOnly", ...(local ? [] : ["Secure"]), "SameSite=Lax"].join("; ");
  return Object.freeze({
    read(request, base) {
      const prefix = `${named(base)}=`;
      const pairs = (request.headers.get("Cookie") ?? "").split(";").map((pair) => pair.trim());
      return pairs.find((pair) => pair.startsWith(prefix))?.slice(prefix.length) || null;
    },
    set: (base, value, maxAge) => `${named(base)}=${value}; ${attributes(maxAge)}`,
    clear: (base) => `${named(base)}=; ${attributes(0)}`,
  });
}
