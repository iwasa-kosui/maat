const LIFETIME_S = 14 * 24 * 60 * 60;

export const Session = Object.freeze({
  LIFETIME_S,

  open(hash, userId, now) {
    return Object.freeze({ hash, userId, createdAt: now, expiresAt: now + LIFETIME_S * 1000 });
  },

  live(session, now) {
    return now < session.expiresAt;
  },
});
