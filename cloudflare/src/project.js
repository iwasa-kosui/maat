export const PROJECT_HEADER = "X-Maat-Project";

const ID = /^[a-z][a-z0-9-]{0,39}$/;
const MAX_NAME_CHARS = 80;
const UNPRINTABLE = /[\p{Cc}\p{Cs}]/u;

const refused = (reason, message) => Object.freeze({ ok: false, reason, message });
const accepted = (project) => Object.freeze({ ok: true, project: Object.freeze(project) });

const badId = refused("invalid", "IDは英小文字・数字・ハイフンの1〜40文字で、先頭を英字にしてください");
const badName = refused("invalid", "名称は1〜80文字で入力してください。改行などの制御文字は使用できません");

const parseId = (value) => (typeof value === "string" && ID.test(value) ? value : null);

function parseName(value) {
  if (typeof value !== "string") return null;
  const name = value.trim();
  const length = [...name].length;
  return length >= 1 && length <= MAX_NAME_CHARS && !UNPRINTABLE.test(name) ? name : null;
}

export const Project = Object.freeze({
  parseId,

  create(existing, input, now) {
    const id = parseId(input?.id);
    if (id === null) return badId;
    const name = parseName(input?.name);
    if (name === null) return badName;
    if (existing) return refused("duplicate", "同じIDのプロジェクトがあります");
    return accepted({ id, name, createdAt: now });
  },

  rename(existing, input) {
    if (!existing) return refused("missing", "指定されたプロジェクトが見つかりません");
    const name = parseName(input?.name);
    if (name === null) return badName;
    return accepted({ ...existing, name });
  },
});
