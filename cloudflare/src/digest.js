const TOKEN_BYTES = 32;

const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

const sha256 = async (text) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

export const randomToken = () => base64url(crypto.getRandomValues(new Uint8Array(TOKEN_BYTES)));

export const challengeOf = async (verifier) => base64url(await sha256(verifier));

export const hashOf = async (value) => [...(await sha256(value))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
