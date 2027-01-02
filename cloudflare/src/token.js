import { Project } from "./project.js";

const PREFIX = "maat_pat_";
const VALUE = /^maat_pat_[A-Za-z0-9_-]{43}$/;
const AUTHORIZATION = /^bearer +(\S+)$/i;
const ID = /^[0-9a-f]{32}$/;
const UNPRINTABLE = /[\p{Cc}\p{Cs}]/u;
const FIELDS = new Set(["label", "kind", "project", "days"]);
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_DAYS = 90;
const MAX_DAYS = 365;
const LIMIT = 20;
const MAX_LABEL_CHARS = 80;

const refused = (reason, message) => Object.freeze({ ok: false, reason, message });
const accepted = (key, value) => Object.freeze({ ok: true, [key]: Object.freeze(value) });

const badShape = refused("invalid", "要求の形式が正しくありません");
const badLabel = refused("invalid", "名称は1〜80文字で入力してください。改行などの制御文字は使用できません");
const badKind = refused("invalid", "種類は本人用かエージェント用を指定してください");
const badProject = refused("invalid", "エージェント用のトークンには対象のプロジェクトを指定してください。本人用のトークンには指定できません");
const badDays = refused("invalid", `期限は1〜${MAX_DAYS}の日数で指定してください`);
const badTarget = refused("invalid", "対象には、所属しているプロジェクトを指定してください");
const full = refused("limit", `有効なトークンは${LIMIT}個までです。使わないトークンを失効させてください`);
const missing = refused("missing", "指定されたアクセストークンが見つかりません");

export const AGENT_CLAIMS = Object.freeze({ common_name: "maat-agent-token" });

export function bearerOf(header) {
  if (header === null || !header.includes(PREFIX)) return Object.freeze({ kind: "other" });
  const value = AUTHORIZATION.exec(header)?.[1];
  return Object.freeze(value !== undefined && VALUE.test(value) ? { kind: "maat", value } : { kind: "malformed" });
}

function parseLabel(value) {
  if (typeof value !== "string") return null;
  const label = value.trim();
  const length = [...label].length;
  return length >= 1 && length <= MAX_LABEL_CHARS && !UNPRINTABLE.test(label) ? label : null;
}

const credentialOf = ({ kind, project }) => Object.freeze(kind === "agent" ? { kind, project } : { kind });

export const AccessToken = Object.freeze({
  DEFAULT_DAYS,
  MAX_DAYS,
  LIMIT,

  value: (random) => PREFIX + random,

  parseId: (value) => (typeof value === "string" && ID.test(value) ? value : null),

  parseRequest(input) {
    if (typeof input !== "object" || input === null || Array.isArray(input)) return badShape;
    if (Object.keys(input).some((name) => !FIELDS.has(name))) return badShape;
    const { kind, days = DEFAULT_DAYS, project = null } = input;
    const label = parseLabel(input.label);
    if (label === null) return badLabel;
    if (kind !== "person" && kind !== "agent") return badKind;
    if (kind === "agent" ? Project.parseId(project) === null : project !== null) return badProject;
    if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) return badDays;
    return accepted("request", { label, kind, project, days });
  },

  issue({ id, hash, userId, request, held, member, now }) {
    if (request.kind === "agent" && !member) return badTarget;
    if (held >= LIMIT) return full;
    const { label, kind, project, days } = request;
    return accepted("token", {
      id, hash, userId, kind, project, label,
      createdAt: now, expiresAt: now + days * DAY_MS, revokedAt: null, usedOn: null,
    });
  },

  live: (token, now) => token.revokedAt === null && now < token.expiresAt,

  revoke(token, userId, now) {
    if (!token || token.userId !== userId || !AccessToken.live(token, now)) return missing;
    return accepted("token", { ...token, revokedAt: now });
  },

  used: (token, today) => (token.usedOn === today ? null : Object.freeze({ ...token, usedOn: today })),

  account: (token, user) => Object.freeze({ kind: "user", user: Object.freeze(user), credential: credentialOf(token) }),

  summary({ id, label, kind, project, createdAt, expiresAt, usedOn }) {
    return Object.freeze({ id, label, kind, project, createdAt, expiresAt, usedOn });
  },
});

export const Reach = Object.freeze({
  of(credential, route) {
    if (route.kind === "auth") return "beyond";
    if (credential.kind !== "agent") return "within";
    if (route.kind === "project" || route.kind === "bare") return route.id === credential.project ? "within" : "hidden";
    return ["session", "tokens", "token"].includes(route.kind) ? "within" : "beyond";
  },
});
