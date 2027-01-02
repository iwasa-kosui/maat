const ID = /^[1-9][0-9]*$/;
const LOGIN = /^[^\p{Cc}\p{Cs}\s]{1,100}$/u;

const isId = (value) => Number.isSafeInteger(value) && value > 0;

export const User = Object.freeze({
  parseId(value) {
    const text = String(value ?? "");
    const id = ID.test(text) ? Number(text) : null;
    return isId(id) ? id : null;
  },

  identified(profile, now) {
    const { id, login } = profile ?? {};
    if (!isId(id) || typeof login !== "string" || !LOGIN.test(login)) return null;
    return Object.freeze({ id, login, updatedAt: now });
  },
});
